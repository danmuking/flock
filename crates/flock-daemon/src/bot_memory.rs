//! Per-Bot Markdown Memory System (Orca-aligned `soul-memory`).
//!
//! Layout (isolated from git worktree / `repo_path`):
//!   `<bots_root>/<bot_id>/`
//!     ├── `SOUL.md`          (max 8 KiB — Bot identity, role, working style)
//!     ├── `USER.md`          (max 8 KiB — Owner notes; NOT injected into prompts)
//!     ├── `MEMORY.md`        (max 16 KiB, target 60 / hard max 200 lines — fact index)
//!     └── `memory/<topic>.md` (max 20 KiB each, max 100 files — topic notes)
//!
//! Key guarantees:
//! - Symlinks are rejected on read, write, and delete (`symlink_metadata`).
//! - All writes are atomic (same-directory temp file + rename).
//! - Secret patterns are rejected before hitting disk.
//! - Per-Bot `tokio::sync::Mutex` + disk fingerprint precondition prevents Tidy-up
//!   from clobbering concurrent user edits.
//! - Every `manual_edit`, `tidy`, and `undo` is audited in SQLite `bot_memory_history`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, UNIX_EPOCH};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;
use tracing::{info, warn};
use uuid::Uuid;

use crate::protocol::{AgentRuntime, ServerEvent};
use crate::storage::{BotMemoryHistoryEntry, Storage};

pub const SOUL_MAX_BYTES: usize = 8 * 1024;
pub const USER_MAX_BYTES: usize = 8 * 1024;
pub const MEMORY_MAX_BYTES: usize = 16 * 1024;
pub const MEMORY_MAX_LINES: usize = 200;
pub const MEMORY_TARGET_LINES: usize = 60;
pub const TOPIC_MAX_BYTES: usize = 20 * 1024;
pub const MAX_TOPIC_FILES: usize = 100;
pub const MAX_FILENAME_LEN: usize = 128;
pub const INJECTION_MAX_BYTES: usize = 12 * 1024;
pub const TOPIC_NOTICE_MAX_CHARS: usize = 3_000;

pub const TIDY_TIMEOUT_SECS: u64 = 600;
pub const TIDY_DEFAULT_INTERVAL_HOURS: u64 = 24;
pub const TIDY_MIN_INTERVAL_HOURS: u64 = 1;
pub const TIDY_MAX_INTERVAL_HOURS: u64 = 168;
pub const TIDY_MAX_NEW_FACTS: usize = 6;
pub const TIDY_MAX_ARCHIVED_LINES: usize = 20;
pub const TIDY_MAX_REMOVED_LINES: usize = 20;
pub const TIDY_MAX_CONVERSATION_TURNS: usize = 20;
pub const TIDY_MAX_CONVERSATION_CHARS: usize = 40_000;
pub const TIDY_CONFLICT_ERROR: &str = "Memory files changed while Tidy-up was running";

/// Whitelisted relative path within a Bot's memory home directory.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum MemoryPath {
    Soul,
    User,
    Memory,
    Topic(String),
}

impl MemoryPath {
    /// Parses a relative path strictly against the allowed whitelist:
    /// `SOUL.md`, `USER.md`, `MEMORY.md`, or `memory/<safe>.md`.
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("Memory path cannot be empty".into());
        }
        if trimmed.len() > MAX_FILENAME_LEN + 8
            || trimmed.contains('\0')
            || trimmed.contains('\\')
            || trimmed.starts_with('/')
            || trimmed.contains("..")
        {
            return Err(format!("Invalid memory path: {raw}"));
        }
        match trimmed {
            "SOUL.md" => Ok(Self::Soul),
            "USER.md" => Ok(Self::User),
            "MEMORY.md" => Ok(Self::Memory),
            other => {
                let Some(file) = other.strip_prefix("memory/") else {
                    return Err(format!(
                        "Unsupported memory path '{raw}'. Allowed: SOUL.md, USER.md, MEMORY.md, memory/<topic>.md"
                    ));
                };
                if !is_safe_topic_filename(file) {
                    return Err(format!(
                        "Invalid topic filename '{file}'. Must match [a-zA-Z0-9._-]+.md (max {MAX_FILENAME_LEN} chars)"
                    ));
                }
                Ok(Self::Topic(file.to_string()))
            }
        }
    }

    pub fn as_rel_string(&self) -> String {
        match self {
            Self::Soul => "SOUL.md".into(),
            Self::User => "USER.md".into(),
            Self::Memory => "MEMORY.md".into(),
            Self::Topic(name) => format!("memory/{name}"),
        }
    }

    pub fn resolve_under(&self, home: &Path) -> PathBuf {
        match self {
            Self::Soul => home.join("SOUL.md"),
            Self::User => home.join("USER.md"),
            Self::Memory => home.join("MEMORY.md"),
            Self::Topic(name) => home.join("memory").join(name),
        }
    }

    pub fn max_bytes(&self) -> usize {
        match self {
            Self::Soul => SOUL_MAX_BYTES,
            Self::User => USER_MAX_BYTES,
            Self::Memory => MEMORY_MAX_BYTES,
            Self::Topic(_) => TOPIC_MAX_BYTES,
        }
    }
}

pub fn is_safe_topic_filename(name: &str) -> bool {
    if name.len() < 4 || name.len() > MAX_FILENAME_LEN {
        return false;
    }
    if !name.ends_with(".md") || name.starts_with('.') || name.contains("..") {
        return false;
    }
    name.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
}

pub fn validate_bot_id(bot_id: &str) -> Result<(), String> {
    if bot_id.is_empty()
        || bot_id.len() > MAX_FILENAME_LEN
        || bot_id.contains("..")
        || bot_id.contains('/')
        || bot_id.contains('\\')
        || bot_id.contains('\0')
        || !bot_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
    {
        return Err(format!("Invalid bot_id for memory home: {bot_id}"));
    }
    Ok(())
}

/// Resolves the root folder holding all Bot memory homes:
/// 1. `FLOCK_BOT_HOME`
/// 2. `<FLOCK_USER_DATA_DIR>/bots`
/// 3. `~/.flock/bots`
pub fn resolve_bots_root() -> PathBuf {
    if let Ok(custom) = std::env::var("FLOCK_BOT_HOME") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(user_data) = std::env::var("FLOCK_USER_DATA_DIR") {
        let trimmed = user_data.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("bots");
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".flock")
        .join("bots")
}

pub fn tidy_interval_hours() -> u64 {
    std::env::var("FLOCK_MEMORY_TIDY_INTERVAL_HOURS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(TIDY_DEFAULT_INTERVAL_HOURS)
        .clamp(TIDY_MIN_INTERVAL_HOURS, TIDY_MAX_INTERVAL_HOURS)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryTopicFile {
    pub name: String,
    pub content: String,
    pub size: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryTidyStatus {
    pub interval_hours: u64,
    pub last_run: Option<String>,
    pub running: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BotMemorySnapshot {
    pub home: String,
    pub soul: String,
    pub user: String,
    pub memory: String,
    pub topics: Vec<MemoryTopicFile>,
    pub tidy: MemoryTidyStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TidyResponse {
    pub status: String,
    pub summary: String,
}

/// Validates memory content size, line limits, and rejects secrets/credentials.
pub fn validate_content(path: &MemoryPath, content: &str) -> Result<(), String> {
    let max_bytes = path.max_bytes();
    if content.len() > max_bytes {
        return Err(format!(
            "{} exceeds maximum size of {} bytes (got {} bytes)",
            path.as_rel_string(),
            max_bytes,
            content.len()
        ));
    }
    if *path == MemoryPath::Memory {
        let line_count = content.lines().count();
        if line_count > MEMORY_MAX_LINES {
            return Err(format!(
                "MEMORY.md exceeds maximum of {MEMORY_MAX_LINES} lines (got {line_count} lines)"
            ));
        }
    }
    if let Some(kind) = detect_secret_pattern(content) {
        return Err(format!(
            "Memory files cannot store secrets or credentials (detected {kind})"
        ));
    }
    Ok(())
}

/// Scans text for common API keys, tokens, private keys, and inline credential assignments.
pub fn detect_secret_pattern(content: &str) -> Option<&'static str> {
    let lower = content.to_ascii_lowercase();

    // Private key PEM blocks
    if lower.contains("-----begin") && lower.contains("private key-----") {
        return Some("private key block");
    }

    // GitHub tokens
    for prefix in ["ghp_", "gho_", "ghu_", "ghs_", "github_pat_"] {
        if has_token_with_prefix(&lower, prefix, 8) {
            return Some("GitHub token");
        }
    }

    // Slack tokens
    for prefix in ["xoxb-", "xoxp-", "xoxa-"] {
        if has_token_with_prefix(&lower, prefix, 8) {
            return Some("Slack token");
        }
    }

    // OpenAI / Anthropic / Stripe style `sk-` keys
    if has_token_with_prefix(&lower, "sk-", 8) {
        return Some("sk- API key");
    }

    // AWS Access Key ID (`AKIA` + 12+ uppercase alphanumeric)
    if let Some(pos) = content.find("AKIA") {
        let rest = &content[pos + 4..];
        let run_len = rest
            .bytes()
            .take_while(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
            .count();
        if run_len >= 12 {
            return Some("AWS access key");
        }
    }

    // Key=Value credential assignments (case-insensitive)
    for key in ["password=", "api_key=", "secret_key=", "access_token="] {
        let mut search_from = 0usize;
        while let Some(rel) = lower[search_from..].find(key) {
            let idx = search_from + rel;
            // Ensure key is at start of line or preceded by whitespace/punctuation
            let boundary_ok = idx == 0
                || !lower.as_bytes()[idx - 1].is_ascii_alphanumeric()
                    && lower.as_bytes()[idx - 1] != b'_';
            if boundary_ok {
                let val_start = idx + key.len();
                let val_line = lower[val_start..]
                    .split('\n')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .trim_matches(|c| c == '"' || c == '\'');
                if !val_line.is_empty()
                    && !val_line.starts_with('<')
                    && !val_line.starts_with('$')
                    && val_line != "..."
                    && val_line != "changeme"
                {
                    return Some("inline credential assignment");
                }
            }
            search_from = idx + key.len();
        }
    }

    None
}

fn has_token_with_prefix(lower: &str, prefix: &str, min_tail: usize) -> bool {
    let mut from = 0usize;
    while let Some(rel) = lower[from..].find(prefix) {
        let idx = from + rel;
        let boundary_ok = idx == 0
            || (!lower.as_bytes()[idx - 1].is_ascii_alphanumeric()
                && lower.as_bytes()[idx - 1] != b'_');
        if boundary_ok {
            let tail = &lower[idx + prefix.len()..];
            let tail_len = tail
                .bytes()
                .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
                .count();
            if tail_len >= min_tail {
                return true;
            }
        }
        from = idx + prefix.len();
    }
    false
}

/// Validates a single `- YYYY-MM-DD <fact>` line used in Tidy-up drafts.
pub fn is_valid_fact_line(line: &str) -> bool {
    let trimmed = line.trim();
    let Some(rest) = trimmed.strip_prefix("- ") else {
        return false;
    };
    let bytes = rest.as_bytes();
    if bytes.len() < 12 {
        return false;
    }
    if bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b' ' {
        return false;
    }
    let year: u32 = match rest[0..4].parse() {
        Ok(v) if (2000..=2100).contains(&v) => v,
        _ => return false,
    };
    let month: u32 = match rest[5..7].parse() {
        Ok(v) if (1..=12).contains(&v) => v,
        _ => return false,
    };
    let day: u32 = match rest[8..10].parse() {
        Ok(v) if (1..=31).contains(&v) => v,
        _ => return false,
    };
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400) {
                29
            } else {
                28
            }
        }
        _ => return false,
    };
    if day > max_day {
        return false;
    }
    !rest[11..].trim().is_empty()
}

fn reject_symlink(path: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "Symlink rejected in bot memory: {}",
                    path.display()
                ));
            }
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Failed to inspect {}: {e}", path.display())),
    }
}

fn read_safe_utf8(path: &Path) -> Option<String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                warn!("Skipping symlink in bot memory: {}", path.display());
                return None;
            }
            if !meta.is_file() {
                return None;
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            warn!("Failed to stat bot memory file {}: {e}", path.display());
            return None;
        }
    }
    match std::fs::read_to_string(path) {
        Ok(text) => Some(text),
        Err(e) => {
            warn!(
                "Skipping unreadable/non-UTF-8 bot memory file {}: {e}",
                path.display()
            );
            None
        }
    }
}

fn atomic_write(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        reject_symlink(parent)?;
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create memory directory {}: {e}", parent.display()))?;
    }
    reject_symlink(path)?;

    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid memory file path: {}", path.display()))?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("memory");
    let tmp_path = parent.join(format!(".{file_name}.{}.tmp", Uuid::new_v4()));

    std::fs::write(&tmp_path, content.as_bytes()).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("Failed to write temp memory file: {e}")
    })?;

    if let Err(e) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed to commit memory file atomically: {e}"));
    }
    Ok(())
}

fn starter_soul(bot_name: &str, bot_goal: &str) -> String {
    let goal_line = if bot_goal.trim().is_empty() {
        "Assist the owner with software engineering tasks in this workspace.".to_string()
    } else {
        bot_goal.trim().chars().take(400).collect()
    };
    format!(
        "# {bot_name}\n\n## Role\n{goal_line}\n\n## Working Style\n- Prefer concise, verifiable progress and clear diffs.\n- Keep durable project knowledge in `MEMORY.md` and `memory/<topic>.md`.\n"
    )
}

fn starter_user() -> String {
    "# User Notes\n\nPersonal preferences and reference notes (not auto-injected into prompts).\n"
        .to_string()
}

/// Ensures `<bots_root>/<bot_id>/` exists with starter `SOUL.md`, `USER.md`, `MEMORY.md`, and `memory/`.
pub fn ensure_bot_home_seeded(
    bot_id: &str,
    bot_name: &str,
    bot_goal: &str,
) -> Result<PathBuf, String> {
    validate_bot_id(bot_id)?;
    let root = resolve_bots_root();
    let home = root.join(bot_id);
    reject_symlink(&home)?;
    std::fs::create_dir_all(&home)
        .map_err(|e| format!("Failed to create bot memory home: {e}"))?;

    let topics_dir = home.join("memory");
    reject_symlink(&topics_dir)?;
    std::fs::create_dir_all(&topics_dir)
        .map_err(|e| format!("Failed to create bot memory topics dir: {e}"))?;

    let soul_path = home.join("SOUL.md");
    if std::fs::symlink_metadata(&soul_path).is_err() {
        atomic_write(&soul_path, &starter_soul(bot_name, bot_goal))?;
    }
    let user_path = home.join("USER.md");
    if std::fs::symlink_metadata(&user_path).is_err() {
        atomic_write(&user_path, &starter_user())?;
    }
    let mem_path = home.join("MEMORY.md");
    if std::fs::symlink_metadata(&mem_path).is_err() {
        atomic_write(&mem_path, "")?;
    }

    Ok(home)
}

#[derive(Debug, Clone)]
pub struct DiskMemoryFiles {
    pub home: PathBuf,
    pub soul: String,
    pub user: String,
    pub memory: String,
    pub topics: Vec<MemoryTopicFile>,
}

impl DiskMemoryFiles {
    /// Deterministic SHA-256 fingerprint across `SOUL.md`, `USER.md`, `MEMORY.md`, and `memory/*.md`.
    pub fn fingerprint(&self) -> String {
        let mut buf = String::new();
        buf.push_str("SOUL.md\0");
        buf.push_str(&self.soul);
        buf.push_str("\0USER.md\0");
        buf.push_str(&self.user);
        buf.push_str("\0MEMORY.md\0");
        buf.push_str(&self.memory);
        for topic in &self.topics {
            buf.push_str("\0memory/");
            buf.push_str(&topic.name);
            buf.push('\0');
            buf.push_str(&topic.content);
        }
        sha256_hex(buf.as_bytes())
    }
}

/// Reads all whitelisted memory files safely (rejects symlinks, warns & skips non-UTF-8, caps topic scan at 100).
pub fn read_files_sync(home: &Path) -> DiskMemoryFiles {
    let soul = read_safe_utf8(&home.join("SOUL.md")).unwrap_or_default();
    let user = read_safe_utf8(&home.join("USER.md")).unwrap_or_default();
    let memory = read_safe_utf8(&home.join("MEMORY.md")).unwrap_or_default();

    let mut topics = Vec::new();
    let topics_dir = home.join("memory");
    let topics_dir_ok = match std::fs::symlink_metadata(&topics_dir) {
        Ok(m) if !m.file_type().is_symlink() && m.is_dir() => true,
        Ok(_) => {
            warn!(
                "Skipping symlink or non-dir memory/ folder: {}",
                topics_dir.display()
            );
            false
        }
        Err(_) => false,
    };

    if topics_dir_ok {
        if let Ok(entries) = std::fs::read_dir(&topics_dir) {
            let mut names: Vec<String> = entries
                .flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|name| is_safe_topic_filename(name))
                .collect();
            names.sort();
            names.truncate(MAX_TOPIC_FILES);

            for name in names {
                let p = topics_dir.join(&name);
                if let Some(raw_content) = read_safe_utf8(&p) {
                    let content: String = raw_content.chars().take(TOPIC_MAX_BYTES).collect();
                    let size = raw_content.len();
                    let updated_at = std::fs::symlink_metadata(&p)
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .and_then(|d| DateTime::from_timestamp(d.as_secs() as i64, 0))
                        .map(|dt| dt.to_rfc3339())
                        .unwrap_or_else(|| Utc::now().to_rfc3339());
                    topics.push(MemoryTopicFile {
                        name,
                        content,
                        size,
                        updated_at,
                    });
                }
            }
        }
    }

    DiskMemoryFiles {
        home: home.to_path_buf(),
        soul,
        user,
        memory,
        topics,
    }
}

/// Truncates `raw` on line boundaries so the result fits within `max_bytes`,
/// appending `suffix` when truncation occurs.
pub fn cap_by_lines(raw: &str, max_bytes: usize, suffix: &str) -> String {
    if raw.len() <= max_bytes {
        return raw.to_string();
    }
    let budget = max_bytes.saturating_sub(suffix.len());
    let mut out = String::with_capacity(max_bytes);
    for line in raw.lines() {
        let needed = if out.is_empty() {
            line.len()
        } else {
            line.len() + 1
        };
        if out.len() + needed > budget {
            if out.is_empty() && budget > 0 {
                // Single very long line: take valid UTF-8 prefix
                let mut end = budget.min(line.len());
                while end > 0 && !line.is_char_boundary(end) {
                    end -= 1;
                }
                out.push_str(&line[..end]);
            }
            break;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
    }
    out.push_str(suffix);
    out
}

/// Builds the per-turn `<bot_memory>` prompt block from `SOUL.md`, `MEMORY.md`, and `memory/` topic names.
///
/// NOTE: `USER.md` is intentionally NOT injected into prompts (owner private notes only).
pub fn build_injection_from_files(files: &DiskMemoryFiles) -> Option<String> {
    let soul = files.soul.trim();
    let memory = files.memory.trim();
    if soul.is_empty() && memory.is_empty() && files.topics.is_empty() {
        return None;
    }

    let mut raw = String::new();
    raw.push_str(&format!(
        "<bot_memory home=\"{}\">\n",
        files.home.display()
    ));
    if !soul.is_empty() {
        raw.push_str("## SOUL.md\n");
        raw.push_str(soul);
        raw.push_str("\n\n");
    }
    if !memory.is_empty() {
        raw.push_str("## MEMORY.md\n");
        raw.push_str(memory);
        raw.push_str("\n\n");
    }
    if !files.topics.is_empty() {
        raw.push_str("## Topic Files (read on demand under memory/)\n");
        let mut topic_buf = String::new();
        for t in &files.topics {
            let line = format!("- memory/{} ({} bytes)\n", t.name, t.size);
            if topic_buf.chars().count() + line.chars().count() > TOPIC_NOTICE_MAX_CHARS {
                topic_buf.push_str("- ... (additional topic files omitted)\n");
                break;
            }
            topic_buf.push_str(&line);
        }
        raw.push_str(&topic_buf);
        raw.push('\n');
    }
    raw.push_str("</bot_memory>");

    let suffix = "\n[部分记忆未加载，按需读取文件]\n</bot_memory>";
    let capped = cap_by_lines(&raw, INJECTION_MAX_BYTES, suffix);
    Some(capped)
}

/// Parsed Tidy-up draft emitted by the restricted headless CLI.
#[derive(Debug, Clone, Default)]
pub struct TidyDraft {
    pub memory_md: Option<String>,
    pub topics: BTreeMap<String, String>,
    pub replaced_lines: Vec<String>,
}

/// Parses `BEGIN MEMORY.md` / `END MEMORY.md`, `BEGIN memory/<topic>.md` / `END memory/<topic>.md`,
/// and `BEGIN REPLACED` / `END REPLACED` fenced blocks from CLI text output.
pub fn parse_tidy_draft(output: &str) -> Result<TidyDraft, String> {
    let mut draft = TidyDraft::default();
    let mut current_block: Option<String> = None;
    let mut current_lines: Vec<String> = Vec::new();
    let mut found_any = false;

    for raw_line in output.lines() {
        let trimmed = raw_line.trim();
        if current_block.is_none() {
            if let Some(target) = trimmed.strip_prefix("BEGIN ") {
                let target = target.trim();
                if target == "MEMORY.md" || target == "REPLACED" || target.starts_with("memory/") {
                    current_block = Some(target.to_string());
                    current_lines.clear();
                    found_any = true;
                }
            }
            continue;
        }

        let block_name = current_block.as_ref().unwrap();
        let expected_end = format!("END {block_name}");
        if trimmed == expected_end {
            let body = current_lines.join("\n").trim().to_string();
            if block_name == "MEMORY.md" {
                draft.memory_md = Some(body);
            } else if block_name == "REPLACED" {
                draft.replaced_lines = body
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();
            } else {
                draft.topics.insert(block_name.clone(), body);
            }
            current_block = None;
            current_lines.clear();
        } else {
            current_lines.push(raw_line.to_string());
        }
    }

    if current_block.is_some() {
        return Err("Tidy-up draft has an unclosed BEGIN block".into());
    }
    if !found_any || draft.memory_md.is_none() {
        return Err("Tidy-up output did not contain a BEGIN/END MEMORY.md block".into());
    }
    Ok(draft)
}

/// Validates a parsed Tidy-up draft against host invariants before touching disk.
pub fn validate_tidy_draft(
    old_files: &DiskMemoryFiles,
    draft: &TidyDraft,
) -> Result<BTreeMap<String, String>, String> {
    let mut planned_writes: BTreeMap<String, String> = BTreeMap::new();

    let new_memory = draft
        .memory_md
        .as_deref()
        .ok_or_else(|| "Missing MEMORY.md in Tidy-up draft".to_string())?;
    validate_content(&MemoryPath::Memory, new_memory)?;

    let old_lines: Vec<&str> = old_files
        .memory
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let old_set: HashSet<&str> = old_lines.iter().copied().collect();

    let new_lines: Vec<&str> = new_memory
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();

    for line in &new_lines {
        if !is_valid_fact_line(line) {
            return Err(format!(
                "Invalid fact line in MEMORY.md draft (expected '- YYYY-MM-DD <fact>'): {line}"
            ));
        }
    }

    let new_set: HashSet<&str> = new_lines.iter().copied().collect();
    let added_count = new_lines.iter().filter(|l| !old_set.contains(*l)).count();
    if added_count > TIDY_MAX_NEW_FACTS {
        return Err(format!(
            "Tidy-up draft adds {added_count} new facts, exceeding limit of {TIDY_MAX_NEW_FACTS}"
        ));
    }

    let removed_count = old_lines.iter().filter(|l| !new_set.contains(*l)).count();
    if removed_count > TIDY_MAX_REMOVED_LINES {
        return Err(format!(
            "Tidy-up draft removes {removed_count} lines, exceeding limit of {TIDY_MAX_REMOVED_LINES}"
        ));
    }

    if draft.replaced_lines.len() > TIDY_MAX_ARCHIVED_LINES {
        return Err(format!(
            "Tidy-up draft archives {} lines, exceeding limit of {TIDY_MAX_ARCHIVED_LINES}",
            draft.replaced_lines.len()
        ));
    }
    for archived in &draft.replaced_lines {
        if !old_set.contains(archived.as_str()) {
            return Err(format!(
                "REPLACED line does not exist verbatim in current MEMORY.md: {archived}"
            ));
        }
    }

    let normalized_new_memory = if new_lines.is_empty() {
        String::new()
    } else {
        format!("{}\n", new_lines.join("\n"))
    };
    if normalized_new_memory != old_files.memory {
        planned_writes.insert("MEMORY.md".into(), normalized_new_memory);
    }

    let existing_topic_names: HashSet<&str> =
        old_files.topics.iter().map(|t| t.name.as_str()).collect();
    let mut new_topic_count = 0usize;

    for (raw_path, content) in &draft.topics {
        let parsed = MemoryPath::parse(raw_path)?;
        let MemoryPath::Topic(ref name) = parsed else {
            return Err(format!(
                "Tidy-up draft may only write memory/<topic>.md, got {raw_path}"
            ));
        };
        validate_content(&parsed, content)?;
        if !existing_topic_names.contains(name.as_str()) {
            new_topic_count += 1;
        }
        let existing_content = old_files
            .topics
            .iter()
            .find(|t| t.name == *name)
            .map(|t| t.content.as_str())
            .unwrap_or("");
        let normalized = if content.is_empty() {
            String::new()
        } else {
            format!("{}\n", content.trim_end())
        };
        if normalized != existing_content {
            planned_writes.insert(parsed.as_rel_string(), normalized);
        }
    }

    if existing_topic_names.len() + new_topic_count > MAX_TOPIC_FILES {
        return Err(format!(
            "Tidy-up draft would exceed maximum of {MAX_TOPIC_FILES} topic files"
        ));
    }

    Ok(planned_writes)
}

/// Builds a restricted, one-shot, tool-free headless CLI command for Tidy-up.
/// Never passes `--resume`, auto-approve flags, or MCP configs.
pub fn tidy_cli_invocation(
    runtime: AgentRuntime,
    model: Option<&str>,
    prompt: &str,
) -> Result<(String, Vec<String>), String> {
    match runtime {
        AgentRuntime::CodeBuddy => {
            let mut args = vec!["-p".into(), "--output-format".into(), "text".into()];
            if let Some(m) = model.filter(|m| !m.trim().is_empty()) {
                args.push("--model".into());
                args.push(m.to_string());
            }
            args.push(prompt.to_string());
            Ok(("codebuddy".into(), args))
        }
        AgentRuntime::ClaudeCode => {
            let mut args = vec!["-p".into(), "--output-format".into(), "text".into()];
            if let Some(m) = model.filter(|m| !m.trim().is_empty()) {
                args.push("--model".into());
                args.push(m.to_string());
            }
            args.push(prompt.to_string());
            Ok(("claude".into(), args))
        }
        AgentRuntime::CursorCli => {
            let mut args = vec!["-p".into(), "--output-format".into(), "text".into()];
            if let Some(m) = model.filter(|m| !m.trim().is_empty()) {
                args.push("--model".into());
                args.push(m.to_string());
            }
            args.push(prompt.to_string());
            Ok(("cursor-agent".into(), args))
        }
        AgentRuntime::Codex => {
            let mut args = vec!["exec".into()];
            if let Some(m) = model.filter(|m| !m.trim().is_empty()) {
                args.push("--model".into());
                args.push(m.to_string());
            }
            args.push(prompt.to_string());
            Ok(("codex".into(), args))
        }
        AgentRuntime::GeminiCli => {
            let mut args = vec!["-p".into(), prompt.to_string()];
            if let Some(m) = model.filter(|m| !m.trim().is_empty()) {
                args.push("-m".into());
                args.push(m.to_string());
            }
            Ok(("gemini".into(), args))
        }
        other => Err(format!(
            "Runtime '{other:?}' does not support headless tool-free Tidy-up"
        )),
    }
}

fn build_tidy_prompt(files: &DiskMemoryFiles, recent_transcript: &str) -> String {
    let today = Utc::now().format("%Y-%m-%d").to_string();
    let mut prompt = format!(
        "You are tidying a Bot's durable Markdown memory. IMPORTANT: You have NO tools. Do NOT call any tools or read external files. Reply ONLY with the requested text blocks.\n\
         Today's date is {today}.\n\n\
         Rules:\n\
         1. Output a `BEGIN MEMORY.md` ... `END MEMORY.md` block containing concise durable facts, one per line in exact format `- YYYY-MM-DD <fact>`.\n\
         2. Keep MEMORY.md concise (target <= {MEMORY_TARGET_LINES} lines, hard max {MEMORY_MAX_LINES} lines, max 16 KiB).\n\
         3. Add at most {TIDY_MAX_NEW_FACTS} new facts, remove at most {TIDY_MAX_REMOVED_LINES} lines, archive at most {TIDY_MAX_ARCHIVED_LINES} lines.\n\
         4. Never store API keys, passwords, tokens, or secrets.\n\
         5. Optionally output `BEGIN memory/<topic>.md` ... `END memory/<topic>.md` for detailed topic notes and `BEGIN REPLACED` ... `END REPLACED` listing verbatim lines moved out of MEMORY.md.\n\n\
         Current MEMORY.md:\n```\n{}\n```\n",
        files.memory
    );
    if !files.topics.is_empty() {
        prompt.push_str("\nExisting topic files:\n");
        for t in files.topics.iter().take(20) {
            prompt.push_str(&format!("- memory/{}\n", t.name));
        }
    }
    prompt.push_str("\nRecent conversation:\n");
    prompt.push_str(recent_transcript);
    prompt
}

/// Manages per-Bot Markdown memory with per-bot async locks, concurrency guards,
/// history auditing, prompt injection, and Tidy-up.
#[derive(Clone)]
pub struct BotMemoryManager {
    storage: Arc<Storage>,
    events_tx: broadcast::Sender<ServerEvent>,
    locks: Arc<StdMutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
    running_tidy: Arc<StdMutex<HashSet<String>>>,
    last_injected_fp: Arc<StdMutex<HashMap<String, String>>>,
}

impl BotMemoryManager {
    pub fn new(storage: Arc<Storage>, events_tx: broadcast::Sender<ServerEvent>) -> Self {
        Self {
            storage,
            events_tx,
            locks: Arc::new(StdMutex::new(HashMap::new())),
            running_tidy: Arc::new(StdMutex::new(HashSet::new())),
            last_injected_fp: Arc::new(StdMutex::new(HashMap::new())),
        }
    }

    fn bot_lock(&self, bot_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut map = self.locks.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(bot_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub fn is_tidy_running(&self, bot_id: &str) -> bool {
        let set = self.running_tidy.lock().unwrap_or_else(|e| e.into_inner());
        set.contains(bot_id)
    }

    pub async fn get_snapshot(
        &self,
        bot_id: &str,
        bot_name: &str,
        bot_goal: &str,
    ) -> Result<BotMemorySnapshot, String> {
        let lock = self.bot_lock(bot_id);
        let _guard = lock.lock().await;
        let home = ensure_bot_home_seeded(bot_id, bot_name, bot_goal)?;
        let files = read_files_sync(&home);
        let last_run = self.storage.last_tidy_run_at(bot_id).unwrap_or(None);
        Ok(BotMemorySnapshot {
            home: home.display().to_string(),
            soul: files.soul,
            user: files.user,
            memory: files.memory,
            topics: files.topics,
            tidy: MemoryTidyStatus {
                interval_hours: tidy_interval_hours(),
                last_run,
                running: self.is_tidy_running(bot_id),
            },
        })
    }

    /// Builds the prompt injection block for turn 1, or a compact delta notice on later turns
    /// when memory files were edited outside the active session.
    pub async fn build_prompt_injection(
        &self,
        bot_id: &str,
        bot_name: &str,
        bot_goal: &str,
        is_first_turn: bool,
    ) -> Option<String> {
        let home = match ensure_bot_home_seeded(bot_id, bot_name, bot_goal) {
            Ok(h) => h,
            Err(e) => {
                warn!("Failed to prepare bot memory home for {bot_id}: {e}");
                return None;
            }
        };
        let files = read_files_sync(&home);
        let fp = files.fingerprint();

        let prev_fp = {
            let mut map = self
                .last_injected_fp
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.insert(bot_id.to_string(), fp.clone())
        };

        if is_first_turn || prev_fp.is_none() {
            return build_injection_from_files(&files);
        }

        if prev_fp.as_deref() == Some(fp.as_str()) {
            return None;
        }

        // Memory changed outside the session — inject a compact update notice (capped at 3000 chars)
        let mut notice = format!(
            "<bot_memory_updated home=\"{}\">\nMemory files were updated outside this session. Current MEMORY.md:\n{}\n</bot_memory_updated>",
            files.home.display(),
            files.memory.trim()
        );
        if notice.chars().count() > TOPIC_NOTICE_MAX_CHARS {
            notice = notice.chars().take(TOPIC_NOTICE_MAX_CHARS).collect();
            notice.push_str("\n[部分记忆未加载，按需读取文件]\n</bot_memory_updated>");
        }
        Some(notice)
    }

    pub async fn write_file(
        &self,
        bot_id: &str,
        bot_name: &str,
        bot_goal: &str,
        raw_path: &str,
        content: &str,
    ) -> Result<BotMemorySnapshot, String> {
        let parsed = MemoryPath::parse(raw_path)?;
        validate_content(&parsed, content)?;

        let lock = self.bot_lock(bot_id);
        let _guard = lock.lock().await;

        let home = ensure_bot_home_seeded(bot_id, bot_name, bot_goal)?;
        let abs_path = parsed.resolve_under(&home);
        reject_symlink(&abs_path)?;

        // Enforce MAX_TOPIC_FILES when creating a brand-new topic file
        if let MemoryPath::Topic(ref name) = parsed {
            let files = read_files_sync(&home);
            let exists = files.topics.iter().any(|t| t.name == *name);
            if !exists && files.topics.len() >= MAX_TOPIC_FILES {
                return Err(format!(
                    "Cannot create topic '{name}': maximum of {MAX_TOPIC_FILES} topic files reached"
                ));
            }
        }

        let rel = parsed.as_rel_string();
        let before_val = match read_safe_utf8(&abs_path) {
            Some(old) => serde_json::Value::String(old),
            None => serde_json::Value::Null,
        };

        atomic_write(&abs_path, content)?;

        let mut before_map = serde_json::Map::new();
        before_map.insert(rel.clone(), before_val);
        let mut after_map = serde_json::Map::new();
        after_map.insert(rel.clone(), serde_json::Value::String(content.to_string()));

        let entry = BotMemoryHistoryEntry {
            id: Uuid::new_v4().to_string(),
            bot_id: bot_id.to_string(),
            action: "manual_edit".into(),
            summary: format!("Updated {rel}"),
            before_json: serde_json::Value::Object(before_map).to_string(),
            after_json: serde_json::Value::Object(after_map).to_string(),
            status: "applied".into(),
            undone: false,
            created_at: Utc::now().to_rfc3339(),
        };
        self.storage.insert_memory_history(&entry)?;

        let _ = self.events_tx.send(ServerEvent::MemoryUpdated {
            bot_id: bot_id.to_string(),
            path: rel,
        });

        let files = read_files_sync(&home);
        let last_run = self.storage.last_tidy_run_at(bot_id).unwrap_or(None);
        Ok(BotMemorySnapshot {
            home: home.display().to_string(),
            soul: files.soul,
            user: files.user,
            memory: files.memory,
            topics: files.topics,
            tidy: MemoryTidyStatus {
                interval_hours: tidy_interval_hours(),
                last_run,
                running: self.is_tidy_running(bot_id),
            },
        })
    }

    pub async fn delete_file(
        &self,
        bot_id: &str,
        bot_name: &str,
        bot_goal: &str,
        raw_path: &str,
    ) -> Result<BotMemorySnapshot, String> {
        let parsed = MemoryPath::parse(raw_path)?;
        if !matches!(parsed, MemoryPath::Topic(_)) {
            return Err("Only memory/<topic>.md files can be deleted".into());
        }

        let lock = self.bot_lock(bot_id);
        let _guard = lock.lock().await;

        let home = ensure_bot_home_seeded(bot_id, bot_name, bot_goal)?;
        let abs_path = parsed.resolve_under(&home);
        reject_symlink(&abs_path)?;

        let Some(old_content) = read_safe_utf8(&abs_path) else {
            return Err(format!("Topic file not found: {raw_path}"));
        };

        std::fs::remove_file(&abs_path)
            .map_err(|e| format!("Failed to delete {}: {e}", parsed.as_rel_string()))?;

        let rel = parsed.as_rel_string();
        let mut before_map = serde_json::Map::new();
        before_map.insert(rel.clone(), serde_json::Value::String(old_content));
        let mut after_map = serde_json::Map::new();
        after_map.insert(rel.clone(), serde_json::Value::Null);

        let entry = BotMemoryHistoryEntry {
            id: Uuid::new_v4().to_string(),
            bot_id: bot_id.to_string(),
            action: "manual_edit".into(),
            summary: format!("Deleted {rel}"),
            before_json: serde_json::Value::Object(before_map).to_string(),
            after_json: serde_json::Value::Object(after_map).to_string(),
            status: "applied".into(),
            undone: false,
            created_at: Utc::now().to_rfc3339(),
        };
        self.storage.insert_memory_history(&entry)?;

        let _ = self.events_tx.send(ServerEvent::MemoryUpdated {
            bot_id: bot_id.to_string(),
            path: rel,
        });

        let files = read_files_sync(&home);
        let last_run = self.storage.last_tidy_run_at(bot_id).unwrap_or(None);
        Ok(BotMemorySnapshot {
            home: home.display().to_string(),
            soul: files.soul,
            user: files.user,
            memory: files.memory,
            topics: files.topics,
            tidy: MemoryTidyStatus {
                interval_hours: tidy_interval_hours(),
                last_run,
                running: self.is_tidy_running(bot_id),
            },
        })
    }

    pub fn list_history(
        &self,
        bot_id: &str,
        limit: usize,
    ) -> Result<Vec<BotMemoryHistoryEntry>, String> {
        validate_bot_id(bot_id)?;
        self.storage.list_memory_history(bot_id, limit)
    }

    pub async fn undo(
        &self,
        bot_id: &str,
        bot_name: &str,
        bot_goal: &str,
        history_id: Option<&str>,
    ) -> Result<BotMemorySnapshot, String> {
        let lock = self.bot_lock(bot_id);
        let _guard = lock.lock().await;

        let home = ensure_bot_home_seeded(bot_id, bot_name, bot_goal)?;
        let target = self
            .storage
            .get_undoable_memory_history(bot_id, history_id)?
            .ok_or_else(|| "No undoable memory history entry found".to_string())?;

        // Atomically claim the undo transition so concurrent undo calls cannot double-apply
        let claimed = self
            .storage
            .mark_memory_history_undone(bot_id, &target.id)?;
        if !claimed {
            return Err("Memory history entry was already undone".into());
        }

        let before_obj: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(&target.before_json)
                .map_err(|e| format!("Corrupt before_json in memory history: {e}"))?;

        let mut undo_before = serde_json::Map::new();
        let mut undo_after = serde_json::Map::new();
        let mut changed_paths = Vec::new();

        for (rel, old_val) in &before_obj {
            let parsed = MemoryPath::parse(rel)?;
            let abs = parsed.resolve_under(&home);
            reject_symlink(&abs)?;

            let current_val = match read_safe_utf8(&abs) {
                Some(s) => serde_json::Value::String(s),
                None => serde_json::Value::Null,
            };
            undo_before.insert(rel.clone(), current_val);
            undo_after.insert(rel.clone(), old_val.clone());

            match old_val {
                serde_json::Value::String(content) => {
                    atomic_write(&abs, content)?;
                }
                serde_json::Value::Null if std::fs::symlink_metadata(&abs).is_ok() => {
                    let _ = std::fs::remove_file(&abs);
                }
                _ => {}
            }
            changed_paths.push(rel.clone());
        }

        let undo_entry = BotMemoryHistoryEntry {
            id: Uuid::new_v4().to_string(),
            bot_id: bot_id.to_string(),
            action: "undo".into(),
            summary: format!("Undid: {}", target.summary),
            before_json: serde_json::Value::Object(undo_before).to_string(),
            after_json: serde_json::Value::Object(undo_after).to_string(),
            status: "applied".into(),
            undone: false,
            created_at: Utc::now().to_rfc3339(),
        };
        self.storage.insert_memory_history(&undo_entry)?;

        for path in changed_paths {
            let _ = self.events_tx.send(ServerEvent::MemoryUpdated {
                bot_id: bot_id.to_string(),
                path,
            });
        }

        let files = read_files_sync(&home);
        let last_run = self.storage.last_tidy_run_at(bot_id).unwrap_or(None);
        Ok(BotMemorySnapshot {
            home: home.display().to_string(),
            soul: files.soul,
            user: files.user,
            memory: files.memory,
            topics: files.topics,
            tidy: MemoryTidyStatus {
                interval_hours: tidy_interval_hours(),
                last_run,
                running: self.is_tidy_running(bot_id),
            },
        })
    }

    /// Runs Tidy-up for a Bot using a restricted tool-free headless CLI call,
    /// with fingerprint precondition checking and timeout protection.
    pub async fn run_tidy(
        &self,
        bot_id: &str,
        bot_name: &str,
        bot_goal: &str,
        runtime: AgentRuntime,
        model: Option<&str>,
    ) -> TidyResponse {
        self.run_tidy_with_executor(
            bot_id,
            bot_name,
            bot_goal,
            Duration::from_secs(TIDY_TIMEOUT_SECS),
            |prompt| {
                let model_owned = model.map(|s| s.to_string());
                async move {
                    let (bin, args) =
                        tidy_cli_invocation(runtime, model_owned.as_deref(), &prompt)?;
                    let output = tokio::process::Command::new(&bin)
                        .args(&args)
                        .stdin(std::process::Stdio::null())
                        .output()
                        .await
                        .map_err(|e| format!("Failed to spawn Tidy-up CLI '{bin}': {e}"))?;
                    if !output.status.success() {
                        let stderr = String::from_utf8_lossy(&output.stderr);
                        let snippet: String = stderr.trim().chars().take(240).collect();
                        return Err(format!(
                            "Tidy-up CLI '{bin}' exited with {}: {snippet}",
                            output.status
                        ));
                    }
                    Ok(String::from_utf8_lossy(&output.stdout).to_string())
                }
            },
        )
        .await
    }

    /// Testable core of Tidy-up allowing an injectable async CLI executor and custom timeout.
    pub async fn run_tidy_with_executor<F, Fut>(
        &self,
        bot_id: &str,
        bot_name: &str,
        bot_goal: &str,
        timeout: Duration,
        executor: F,
    ) -> TidyResponse
    where
        F: FnOnce(String) -> Fut,
        Fut: std::future::Future<Output = Result<String, String>>,
    {
        if let Err(e) = validate_bot_id(bot_id) {
            return TidyResponse {
                status: "failed".into(),
                summary: e,
            };
        }

        // Prevent concurrent Tidy-up runs for the same Bot
        {
            let mut running = self.running_tidy.lock().unwrap_or_else(|e| e.into_inner());
            if !running.insert(bot_id.to_string()) {
                return TidyResponse {
                    status: "running".into(),
                    summary: "Tidy-up is already running for this Bot".into(),
                };
            }
        }

        struct TidyGuard {
            bot_id: String,
            set: Arc<StdMutex<HashSet<String>>>,
        }
        impl Drop for TidyGuard {
            fn drop(&mut self) {
                let mut set = self.set.lock().unwrap_or_else(|e| e.into_inner());
                set.remove(&self.bot_id);
            }
        }
        let _guard = TidyGuard {
            bot_id: bot_id.to_string(),
            set: self.running_tidy.clone(),
        };

        // Snapshot pre-tidy files + fingerprint under per-bot lock
        let (home, pre_files, pre_fp) = {
            let lock = self.bot_lock(bot_id);
            let _l = lock.lock().await;
            let home = match ensure_bot_home_seeded(bot_id, bot_name, bot_goal) {
                Ok(h) => h,
                Err(e) => {
                    self.record_failed_tidy(bot_id, &e);
                    return TidyResponse {
                        status: "failed".into(),
                        summary: e,
                    };
                }
            };
            let files = read_files_sync(&home);
            let fp = files.fingerprint();
            (home, files, fp)
        };

        // Build recent conversation transcript (up to 20 turns / 40,000 chars)
        let steps = self
            .storage
            .list_recent_conversation_steps(bot_id, TIDY_MAX_CONVERSATION_TURNS * 2)
            .unwrap_or_default();
        let mut transcript = String::new();
        for step in steps {
            let prefix = if step.kind == "user" {
                "User: "
            } else {
                "Assistant: "
            };
            let snippet: String = step.text.chars().take(4_000).collect();
            let entry = format!("{prefix}{snippet}\n\n");
            if transcript.chars().count() + entry.chars().count() > TIDY_MAX_CONVERSATION_CHARS {
                break;
            }
            transcript.push_str(&entry);
        }

        let prompt = build_tidy_prompt(&pre_files, &transcript);

        // Execute outside the per-bot lock so manual edits are never blocked while CLI runs
        let cli_result = match tokio::time::timeout(timeout, executor(prompt)).await {
            Ok(res) => res,
            Err(_) => Err(format!(
                "Tidy-up timed out after {} seconds",
                timeout.as_secs()
            )),
        };

        let raw_output = match cli_result {
            Ok(out) => out,
            Err(e) => {
                warn!("Tidy-up failed for bot {bot_id}: {e}");
                self.record_failed_tidy(bot_id, &e);
                return TidyResponse {
                    status: "failed".into(),
                    summary: e,
                };
            }
        };

        let draft = match parse_tidy_draft(&raw_output) {
            Ok(d) => d,
            Err(e) => {
                warn!("Tidy-up draft parse failed for bot {bot_id}: {e}");
                self.record_failed_tidy(bot_id, &e);
                return TidyResponse {
                    status: "failed".into(),
                    summary: e,
                };
            }
        };

        let planned = match validate_tidy_draft(&pre_files, &draft) {
            Ok(p) => p,
            Err(e) => {
                warn!("Tidy-up draft validation rejected for bot {bot_id}: {e}");
                self.record_failed_tidy(bot_id, &e);
                return TidyResponse {
                    status: "failed".into(),
                    summary: e,
                };
            }
        };

        // Re-acquire lock and apply with fingerprint precondition
        self.apply_tidy(bot_id, &home, &pre_fp, planned).await
    }

    async fn apply_tidy(
        &self,
        bot_id: &str,
        home: &Path,
        expected_fp: &str,
        planned_writes: BTreeMap<String, String>,
    ) -> TidyResponse {
        let lock = self.bot_lock(bot_id);
        let _l = lock.lock().await;

        let current_files = read_files_sync(home);
        let current_fp = current_files.fingerprint();
        if current_fp != expected_fp {
            warn!("Tidy-up aborted for bot {bot_id}: {TIDY_CONFLICT_ERROR}");
            self.record_failed_tidy(bot_id, TIDY_CONFLICT_ERROR);
            return TidyResponse {
                status: "failed".into(),
                summary: TIDY_CONFLICT_ERROR.into(),
            };
        }

        if planned_writes.is_empty() {
            return TidyResponse {
                status: "no_changes".into(),
                summary: "Memory is already up to date".into(),
            };
        }

        let mut before_map = serde_json::Map::new();
        let mut after_map = serde_json::Map::new();
        let mut changed_paths = Vec::new();

        for (rel, new_content) in &planned_writes {
            let parsed = match MemoryPath::parse(rel) {
                Ok(p) => p,
                Err(e) => {
                    self.record_failed_tidy(bot_id, &e);
                    return TidyResponse {
                        status: "failed".into(),
                        summary: e,
                    };
                }
            };
            let abs = parsed.resolve_under(home);
            let old_val = match read_safe_utf8(&abs) {
                Some(s) => serde_json::Value::String(s),
                None => serde_json::Value::Null,
            };
            if let Err(e) = atomic_write(&abs, new_content) {
                self.record_failed_tidy(bot_id, &e);
                return TidyResponse {
                    status: "failed".into(),
                    summary: e,
                };
            }
            before_map.insert(rel.clone(), old_val);
            after_map.insert(rel.clone(), serde_json::Value::String(new_content.clone()));
            changed_paths.push(rel.clone());
        }

        let summary = format!("Tidied {} file(s): {}", changed_paths.len(), changed_paths.join(", "));
        let entry = BotMemoryHistoryEntry {
            id: Uuid::new_v4().to_string(),
            bot_id: bot_id.to_string(),
            action: "tidy".into(),
            summary: summary.clone(),
            before_json: serde_json::Value::Object(before_map).to_string(),
            after_json: serde_json::Value::Object(after_map).to_string(),
            status: "applied".into(),
            undone: false,
            created_at: Utc::now().to_rfc3339(),
        };
        if let Err(e) = self.storage.insert_memory_history(&entry) {
            warn!("Failed to record tidy history for {bot_id}: {e}");
        }

        for path in changed_paths {
            let _ = self.events_tx.send(ServerEvent::MemoryUpdated {
                bot_id: bot_id.to_string(),
                path,
            });
        }

        info!("Tidy-up applied for bot {bot_id}: {summary}");
        TidyResponse {
            status: "applied".into(),
            summary,
        }
    }

    fn record_failed_tidy(&self, bot_id: &str, reason: &str) {
        let sanitized: String = reason.chars().take(300).collect();
        let entry = BotMemoryHistoryEntry {
            id: Uuid::new_v4().to_string(),
            bot_id: bot_id.to_string(),
            action: "tidy".into(),
            summary: sanitized,
            before_json: "{}".into(),
            after_json: "{}".into(),
            status: "failed".into(),
            undone: false,
            created_at: Utc::now().to_rfc3339(),
        };
        let _ = self.storage.insert_memory_history(&entry);
    }

    /// Evaluates whether a Bot is due for scheduled nightly Tidy-up.
    pub fn is_due_for_nightly_tidy(&self, bot_id: &str, now: DateTime<Utc>) -> bool {
        let last_run = self.storage.last_tidy_run_at(bot_id).unwrap_or(None);
        let has_new_steps = self
            .storage
            .has_steps_since(bot_id, last_run.as_deref())
            .unwrap_or(false);
        if !has_new_steps {
            return false;
        }
        let interval = chrono::Duration::hours(tidy_interval_hours() as i64);
        match last_run.and_then(|s| DateTime::parse_from_rfc3339(&s).ok()) {
            Some(dt) => now.signed_duration_since(dt.with_timezone(&Utc)) >= interval,
            None => true,
        }
    }
}

/// Pure-Rust SHA-256 hex digest (zero external crate dependencies).
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut hex = String::with_capacity(64);
    for word in h {
        hex.push_str(&format!("{word:08x}"));
    }
    hex
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::BotTimelineStep;
    use tokio::sync::{broadcast, Notify};

    static ENV_LOCK: StdMutex<()> = StdMutex::new(());

    struct TempBotHomeGuard {
        dir: PathBuf,
        prev_home: Option<String>,
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    impl TempBotHomeGuard {
        fn new(label: &str) -> Self {
            let lock = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let dir = std::env::temp_dir().join(format!(
                "flock-memory-test-{label}-{}",
                Uuid::new_v4()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            let prev_home = std::env::var("FLOCK_BOT_HOME").ok();
            std::env::set_var("FLOCK_BOT_HOME", &dir);
            Self {
                dir,
                prev_home,
                _lock: lock,
            }
        }
    }

    impl Drop for TempBotHomeGuard {
        fn drop(&mut self) {
            if let Some(ref prev) = self.prev_home {
                std::env::set_var("FLOCK_BOT_HOME", prev);
            } else {
                std::env::remove_var("FLOCK_BOT_HOME");
            }
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn make_manager() -> (BotMemoryManager, Arc<Storage>, broadcast::Receiver<ServerEvent>) {
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let (tx, rx) = broadcast::channel(64);
        let mgr = BotMemoryManager::new(storage.clone(), tx);
        (mgr, storage, rx)
    }

    #[test]
    fn path_whitelist_blocks_traversal_and_illegal_names() {
        assert_eq!(MemoryPath::parse("SOUL.md").unwrap(), MemoryPath::Soul);
        assert_eq!(MemoryPath::parse("USER.md").unwrap(), MemoryPath::User);
        assert_eq!(MemoryPath::parse("MEMORY.md").unwrap(), MemoryPath::Memory);
        assert_eq!(
            MemoryPath::parse("memory/arch_v1.2-notes.md").unwrap(),
            MemoryPath::Topic("arch_v1.2-notes.md".into())
        );

        for bad in [
            "",
            "memory/../SOUL.md",
            "../SOUL.md",
            "/etc/passwd",
            "memory/sub/file.md",
            "memory/.hidden.md",
            "memory/bad\\slash.md",
            "memory/null\0.md",
            "memory/no_ext.txt",
            "OTHER.md",
        ] {
            assert!(MemoryPath::parse(bad).is_err(), "should reject {bad}");
        }

        let too_long = format!("memory/{}.md", "a".repeat(MAX_FILENAME_LEN));
        assert!(MemoryPath::parse(&too_long).is_err());

        assert!(validate_bot_id("bot-123_abc").is_ok());
        assert!(validate_bot_id("../escape").is_err());
        assert!(validate_bot_id("a/b").is_err());
    }

    #[test]
    fn secret_patterns_size_limits_and_fact_lines() {
        assert!(validate_content(&MemoryPath::Soul, &"x".repeat(SOUL_MAX_BYTES + 1)).is_err());
        let too_many_lines = (0..201)
            .map(|i| format!("- 2026-12-29 Fact {i}"))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(validate_content(&MemoryPath::Memory, &too_many_lines).is_err());

        for secret in [
            "key is sk-1234567890abcdef",
            "token ghp_1234567890abcdef",
            "slack xoxb-1234567890-abc",
            "aws AKIAIOSFODNN7EXAMPLE",
            "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
            "password=my_real_password",
            "api_key=abcdef123456",
        ] {
            assert!(
                validate_content(&MemoryPath::Memory, secret).is_err(),
                "should reject secret: {secret}"
            );
        }

        assert!(is_valid_fact_line("- 2026-12-29 Prefer pnpm over npm."));
        assert!(!is_valid_fact_line("- 2026-13-01 Invalid month"));
        assert!(!is_valid_fact_line("- 2026-02-30 Invalid day"));
        assert!(!is_valid_fact_line("Not a bullet line"));
    }

    #[tokio::test]
    async fn symlink_non_utf8_and_injection_cap_are_enforced() {
        let guard = TempBotHomeGuard::new("t2-2");
        let (mgr, _, _) = make_manager();
        let home = ensure_bot_home_seeded("bot-sec", "SecBot", "Security check").unwrap();

        // Write a sensitive file outside bot home and symlink memory/link.md to it
        let external_secret = guard.dir.join("outside_secret.txt");
        std::fs::write(&external_secret, "TOP_SECRET_OUTSIDE").unwrap();
        let link_path = home.join("memory").join("link.md");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&external_secret, &link_path).unwrap();

        // Reading snapshot skips symlink; write & delete reject symlink without touching target
        let snap = mgr.get_snapshot("bot-sec", "SecBot", "Security check").await.unwrap();
        assert!(snap.topics.iter().all(|t| t.name != "link.md"));

        assert!(mgr
            .write_file("bot-sec", "SecBot", "Security check", "memory/link.md", "overwrite")
            .await
            .is_err());
        assert!(mgr
            .delete_file("bot-sec", "SecBot", "Security check", "memory/link.md")
            .await
            .is_err());
        assert_eq!(
            std::fs::read_to_string(&external_secret).unwrap(),
            "TOP_SECRET_OUTSIDE"
        );

        // Non-UTF-8 MEMORY.md is gracefully skipped without panic
        std::fs::write(home.join("MEMORY.md"), [0xFFu8, 0xFE, 0x00, 0x80]).unwrap();
        let files_bad = read_files_sync(&home);
        assert!(files_bad.memory.is_empty());

        // Oversized external MEMORY.md + USER.md: injection caps at INJECTION_MAX_BYTES,
        // never includes USER.md, and does not truncate disk file.
        let user_sentinel = "PRIVATE_USER_NOTE_DO_NOT_INJECT";
        std::fs::write(home.join("USER.md"), user_sentinel).unwrap();
        let huge_memory = (0..600)
            .map(|i| format!("- 2026-12-29 Durable fact number {i:04} with extra details."))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(home.join("MEMORY.md"), &huge_memory).unwrap();

        let files = read_files_sync(&home);
        let injected = build_injection_from_files(&files).unwrap();
        assert!(injected.len() <= INJECTION_MAX_BYTES);
        assert!(injected.contains("部分记忆未加载，按需读取文件"));
        assert!(!injected.contains(user_sentinel));
        // Original file on disk remains untouched
        assert_eq!(std::fs::read_to_string(home.join("MEMORY.md")).unwrap(), huge_memory);
    }

    #[tokio::test]
    async fn manual_edit_undo_double_undo_and_ws_broadcast_roundtrip() {
        let _guard = TempBotHomeGuard::new("t2-1-undo");
        let (mgr, _, mut rx) = make_manager();

        let snap = mgr
            .write_file(
                "bot-u1",
                "UndoBot",
                "Goal",
                "MEMORY.md",
                "- 2026-12-29 Fact A\n",
            )
            .await
            .unwrap();
        assert_eq!(snap.memory, "- 2026-12-29 Fact A\n");

        // Broadcast MemoryUpdated event received
        let ev = rx.try_recv().unwrap();
        match ev {
            ServerEvent::MemoryUpdated { bot_id, path } => {
                assert_eq!(bot_id, "bot-u1");
                assert_eq!(path, "MEMORY.md");
            }
            other => panic!("Expected MemoryUpdated, got {other:?}"),
        }

        let hist = mgr.list_history("bot-u1", 50).unwrap();
        assert_eq!(hist.len(), 1);
        assert_eq!(hist[0].action, "manual_edit");
        assert_eq!(hist[0].status, "applied");
        assert!(!hist[0].undone);
        let edit_id = hist[0].id.clone();

        // Undo restores original empty MEMORY.md
        let after_undo = mgr
            .undo("bot-u1", "UndoBot", "Goal", Some(&edit_id))
            .await
            .unwrap();
        assert_eq!(after_undo.memory, "");

        // Second undo on same history_id is rejected
        assert!(mgr
            .undo("bot-u1", "UndoBot", "Goal", Some(&edit_id))
            .await
            .is_err());

        let hist2 = mgr.list_history("bot-u1", 50).unwrap();
        assert_eq!(hist2.len(), 2);
        assert_eq!(hist2[0].action, "undo");
        assert!(hist2[1].undone);
    }

    #[tokio::test]
    async fn tidy_aborts_on_concurrent_user_edit_and_blocks_parallel_tidy() {
        let _guard = TempBotHomeGuard::new("t2-1-conflict");
        let (mgr, _, _) = make_manager();

        mgr.write_file(
            "bot-c1",
            "ConcBot",
            "Goal",
            "MEMORY.md",
            "- 2026-12-29 Initial fact\n",
        )
        .await
        .unwrap();

        let started = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());

        let mgr_t1 = mgr.clone();
        let started_c = started.clone();
        let release_c = release.clone();
        let t1 = tokio::spawn(async move {
            mgr_t1
                .run_tidy_with_executor(
                    "bot-c1",
                    "ConcBot",
                    "Goal",
                    Duration::from_secs(10),
                    move |_prompt| async move {
                        started_c.notify_one();
                        release_c.notified().await;
                        Ok("BEGIN MEMORY.md\n- 2026-12-29 Initial fact\n- 2026-12-29 Tidy fact\nEND MEMORY.md\n".into())
                    },
                )
                .await
        });

        // Wait until first tidy is inside the executor
        started.notified().await;

        // Second concurrent tidy must immediately return status = "running"
        let t2 = mgr
            .run_tidy_with_executor(
                "bot-c1",
                "ConcBot",
                "Goal",
                Duration::from_secs(10),
                |_p| async move { Ok("BEGIN MEMORY.md\nEND MEMORY.md".into()) },
            )
            .await;
        assert_eq!(t2.status, "running");

        // User edits MEMORY.md while tidy is running
        mgr.write_file(
            "bot-c1",
            "ConcBot",
            "Goal",
            "MEMORY.md",
            "- 2026-12-29 User edited fact\n",
        )
        .await
        .unwrap();

        // Release tidy; fingerprint check must abort without clobbering user edit
        release.notify_one();
        let res1 = t1.await.unwrap();
        assert_eq!(res1.status, "failed");
        assert!(res1.summary.contains(TIDY_CONFLICT_ERROR));

        let snap = mgr.get_snapshot("bot-c1", "ConcBot", "Goal").await.unwrap();
        assert_eq!(snap.memory, "- 2026-12-29 User edited fact\n");
    }

    #[tokio::test]
    async fn tidy_failure_degradation_recovery_and_nightly_gating() {
        let _guard = TempBotHomeGuard::new("t2-3-degrade");
        let (mgr, storage, _) = make_manager();

        // Nightly gating: no steps -> not due
        assert!(!mgr.is_due_for_nightly_tidy("bot-d1", Utc::now()));

        // Seed initial memory
        mgr.write_file(
            "bot-d1",
            "TidyBot",
            "Goal",
            "MEMORY.md",
            "- 2026-12-28 Old fact\n",
        )
        .await
        .unwrap();

        // 1. CLI error
        let r_err = mgr
            .run_tidy_with_executor(
                "bot-d1",
                "TidyBot",
                "Goal",
                Duration::from_secs(5),
                |_| async { Err("CLI binary not found".into()) },
            )
            .await;
        assert_eq!(r_err.status, "failed");

        // 2. Timeout
        let r_to = mgr
            .run_tidy_with_executor(
                "bot-d1",
                "TidyBot",
                "Goal",
                Duration::from_millis(30),
                |_| async {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    Ok("BEGIN MEMORY.md\nEND MEMORY.md".into())
                },
            )
            .await;
        assert_eq!(r_to.status, "failed");
        assert!(r_to.summary.contains("timed out"));

        // 3. Unparseable output
        let r_parse = mgr
            .run_tidy_with_executor(
                "bot-d1",
                "TidyBot",
                "Goal",
                Duration::from_secs(5),
                |_| async { Ok("just random prose without blocks".into()) },
            )
            .await;
        assert_eq!(r_parse.status, "failed");

        // 4. Secret in draft rejected
        let r_secret = mgr
            .run_tidy_with_executor(
                "bot-d1",
                "TidyBot",
                "Goal",
                Duration::from_secs(5),
                |_| async {
                    Ok("BEGIN MEMORY.md\n- 2026-12-29 token is ghp_1234567890abcdef\nEND MEMORY.md".into())
                },
            )
            .await;
        assert_eq!(r_secret.status, "failed");

        // Original MEMORY.md untouched across all 4 failures
        let snap_before = mgr.get_snapshot("bot-d1", "TidyBot", "Goal").await.unwrap();
        assert_eq!(snap_before.memory, "- 2026-12-28 Old fact\n");

        // 5. Recovery: valid draft succeeds and writes MEMORY.md + topic
        let r_ok = mgr
            .run_tidy_with_executor(
                "bot-d1",
                "TidyBot",
                "Goal",
                Duration::from_secs(5),
                |_| async {
                    Ok(
                        "BEGIN MEMORY.md\n- 2026-12-28 Old fact\n- 2026-12-29 New verified fact\nEND MEMORY.md\n\
                         BEGIN memory/workflow.md\n# Workflow\nUse cargo test.\nEND memory/workflow.md\n"
                            .into(),
                    )
                },
            )
            .await;
        assert_eq!(r_ok.status, "applied");

        let snap_after = mgr.get_snapshot("bot-d1", "TidyBot", "Goal").await.unwrap();
        assert!(snap_after.memory.contains("New verified fact"));
        assert!(snap_after.topics.iter().any(|t| t.name == "workflow.md"));

        // Verify nightly gating with a bot that has a real step
        let now = Utc::now();
        let bot = crate::protocol::BotState {
            id: "bot-d2".into(),
            node_id: None,
            name: "NightlyBot".into(),
            goal: "G".into(),
            runtime: AgentRuntime::ClaudeCode,
            model: None,
            sandbox_mode: crate::protocol::SandboxMode::AutoApprove,
            coordinator_mode: crate::protocol::CoordinatorMode::Strict,
            status: crate::protocol::BotStatus::Done,
            summary: String::new(),
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: ".".into(),
            workdir: ".".into(),
            branch: None,
            is_worktree: false,
            preview_url: String::new(),
            cdp_connected: false,
            cdp_port: None,
            pending_approval: None,
            rate_limited: false,
            diff_files: 0,
            diff_additions: 0,
            diff_deletions: 0,
            queued_prompts: vec![],
            streaming_thought: None,
            streaming_reply: None,
            context_tokens: 0,
            context_window: crate::protocol::default_context_window(),
            context_window_override: None,
            reasoning_effort: crate::protocol::ReasoningEffort::Auto,
            model_config_values: Default::default(),
            steps: vec![],
            steps_total: 0,
            steps_has_more: false,
            hibernated: false,
            resuming: false,
            checkpoints: vec![],
            annotations: vec![],
            bot_highlights: vec![],
            created_at: now,
            updated_at: now,
        };
        storage.upsert_bot(&bot).unwrap();
        storage
            .insert_step(
                "bot-d2",
                &BotTimelineStep {
                    id: "s1".into(),
                    kind: "user".into(),
                    text: "Remember to use pnpm".into(),
                    attachments: vec![],
                    reply_to: None,
                    timestamp: now,
                },
            )
            .unwrap();
        assert!(mgr.is_due_for_nightly_tidy("bot-d2", Utc::now()));
    }
}
