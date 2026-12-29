use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::protocol::AgentRuntime;

/// External MCP server configuration (stdio or streamable HTTP) synced to Bots.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    /// "stdio" | "http"
    pub transport: String,
    /// For stdio: executable command (e.g. "npx")
    pub command: Option<String>,
    /// For stdio: command arguments (e.g. ["-y", "@modelcontextprotocol/server-filesystem", "."])
    #[serde(default)]
    pub args: Vec<String>,
    /// For http: endpoint URL (e.g. "http://127.0.0.1:17420/mcp")
    pub url: Option<String>,
    /// Optional environment variables passed to stdio server
    #[serde(default)]
    pub env: HashMap<String, String>,
    /// Optional HTTP headers sent with HTTP/SSE MCP requests (e.g. Authorization: Bearer ...)
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub enabled: bool,
    #[serde(default)]
    pub builtin: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateMcpServerRequest {
    pub name: String,
    pub transport: String,
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    pub url: Option<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateMcpServerRequest {
    pub name: Option<String>,
    pub transport: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub url: Option<String>,
    pub env: Option<HashMap<String, String>>,
    pub headers: Option<HashMap<String, String>>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolSummary {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpProbeResult {
    pub ok: bool,
    /// "connected" | "error"
    pub status: String,
    pub tool_count: usize,
    pub tools: Vec<McpToolSummary>,
    pub error: Option<String>,
}

/// Reusable Skill definition invokable via `/<name>` or native `.agents/skills` discovery.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillConfig {
    pub id: String,
    pub name: String,
    pub description: String,
    pub instructions: String,
    pub enabled: bool,
    /// "user" | "workspace" | "global" | "builtin"
    pub source: String,
    /// Canonical or discovered `SKILL.md` path on disk (when materialized/discovered).
    #[serde(default)]
    pub path: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateSkillRequest {
    pub name: String,
    pub description: String,
    pub instructions: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateSkillRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub instructions: Option<String>,
    pub enabled: Option<bool>,
}

/// Returns built-in Flock MCP server entry so users always see Flock's native MCP tools.
pub fn builtin_flock_mcp(port: u16) -> McpServerConfig {
    McpServerConfig {
        id: "builtin-flock-mcp".into(),
        name: "flock-core".into(),
        transport: "http".into(),
        command: None,
        args: vec![],
        url: Some(format!("http://127.0.0.1:{port}/mcp")),
        env: HashMap::new(),
        headers: HashMap::new(),
        enabled: true,
        builtin: true,
        created_at: Utc::now(),
    }
}

/// Starter skills seeded into a fresh SQLite DB so `/<name>` works out of the box.
pub fn default_starter_skills() -> Vec<SkillConfig> {
    let now = Utc::now();
    vec![
        SkillConfig {
            id: "skill-code-review".into(),
            name: "code-review".into(),
            description: "Audit current diff for bugs, security risks, and edge cases".into(),
            instructions: "Review the current branch changes carefully. Flag any logic bugs, race conditions, missing error handling, or security issues with exact file paths and line numbers, then propose minimal fixes.".into(),
            enabled: true,
            source: "builtin".into(),
            path: None,
            created_at: now,
        },
        SkillConfig {
            id: "skill-fix-tests".into(),
            name: "fix-tests".into(),
            description: "Run test suite, diagnose failures, and patch root causes".into(),
            instructions: "Run the project test suite and typechecker. For each failure, trace the root cause, apply a clean minimal fix without disabling tests, and re-run until all checks pass.".into(),
            enabled: true,
            source: "builtin".into(),
            path: None,
            created_at: now,
        },
        SkillConfig {
            id: "skill-ui-polish".into(),
            name: "ui-polish".into(),
            description: "Inspect live preview UI and refine spacing, contrast, and responsiveness".into(),
            instructions: "Inspect the live browser viewport, check visual hierarchy, spacing, alignment, light/dark contrast, and console errors. Apply crisp Tailwind refinements and re-verify in the live preview.".into(),
            enabled: true,
            source: "builtin".into(),
            path: None,
            created_at: now,
        },
    ]
}

const WORKSPACE_SKILL_ROOTS: &[&str] = &[
    ".agents/skills",
    ".flock/skills",
    ".claude/skills",
    ".cursor/skills",
    ".codex/skills",
    ".codebuddy/skills",
];

const GLOBAL_SKILL_PROVIDER_DIRS: &[&str] = &[
    ".claude",
    ".cursor",
    ".codex",
    ".gemini",
    ".codebuddy",
    ".flock",
];

/// Scans project-local Orca-aligned skill roots (`.agents/skills`, `.flock/skills`,
/// `.claude/skills`, `.cursor/skills`, `.codex/skills`, `.codebuddy/skills`) with
/// `canonicalize` deduplication so symlinked provider copies never duplicate.
pub fn discover_workspace_skills(repo_path: &Path) -> Vec<SkillConfig> {
    let roots: Vec<(PathBuf, &str)> = WORKSPACE_SKILL_ROOTS
        .iter()
        .map(|rel| (repo_path.join(rel), "workspace"))
        .collect();
    discover_skills_in_roots(&roots)
}

/// Scans global user skill roots (`~/.agents/skills` canonical root + all CLI provider roots)
/// with `canonicalize` deduplication.
pub fn discover_global_skills() -> Vec<SkillConfig> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    discover_global_skills_in_home(&home)
}

pub fn discover_global_skills_in_home(home: &Path) -> Vec<SkillConfig> {
    let mut roots: Vec<(PathBuf, &str)> = vec![(home.join(".agents").join("skills"), "global")];
    for provider_dir in GLOBAL_SKILL_PROVIDER_DIRS {
        roots.push((home.join(provider_dir).join("skills"), "global"));
    }
    discover_skills_in_roots(&roots)
}

fn discover_skills_in_roots(roots: &[(PathBuf, &str)]) -> Vec<SkillConfig> {
    let mut found = Vec::new();
    let mut seen_canonical: HashSet<PathBuf> = HashSet::new();
    let mut seen_names: HashSet<String> = HashSet::new();

    for (dir, source) in roots {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let skill_md = entry.path().join("SKILL.md");
            if !skill_md.is_file() {
                continue;
            }
            let canonical = std::fs::canonicalize(&skill_md).unwrap_or_else(|_| skill_md.clone());
            if !seen_canonical.insert(canonical.clone()) {
                continue;
            }
            let Ok(raw) = std::fs::read_to_string(&skill_md) else {
                continue;
            };
            let folder_name = entry.file_name().to_string_lossy().to_string();
            let (name, description, body) = parse_skill_markdown(&folder_name, &raw);
            let name_key = name.to_ascii_lowercase();
            if !seen_names.insert(name_key) {
                continue;
            }
            let id_prefix = if *source == "workspace" { "ws" } else { "global" };
            found.push(SkillConfig {
                id: format!("{id_prefix}-{name}"),
                name,
                description,
                instructions: body,
                enabled: true,
                source: (*source).into(),
                path: Some(canonical.to_string_lossy().to_string()),
                created_at: Utc::now(),
            });
        }
    }
    found
}

/// Sanitizes a skill name into a safe single-segment directory slug.
pub fn skill_slug(name: &str) -> String {
    let slug: String = name
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    slug.trim_matches('-').to_string()
}

/// Orca-aligned Canonical Skill Sync:
/// Materializes a Flock-managed skill to `~/.agents/skills/<slug>/SKILL.md` and creates
/// symlinks inside every installed CLI provider's skills folder (`~/.claude/skills`,
/// `~/.cursor/skills`, `~/.codex/skills`, `~/.gemini/skills`, `~/.codebuddy/skills`,
/// `~/.flock/skills`) without ever overwriting user-owned real directories.
pub fn sync_skill_to_canonical_and_providers(skill: &SkillConfig) -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    sync_skill_in_home(&home, skill)
}

pub fn sync_skill_in_home(home: &Path, skill: &SkillConfig) -> Option<PathBuf> {
    let slug = skill_slug(&skill.name);
    if slug.is_empty() {
        return None;
    }
    if !skill.enabled {
        remove_skill_in_home(home, &slug);
        return None;
    }

    let canonical_dir = home.join(".agents").join("skills").join(&slug);
    std::fs::create_dir_all(&canonical_dir).ok()?;
    let skill_md = canonical_dir.join("SKILL.md");
    let escaped_desc = skill.description.replace('"', "\\\"");
    let content = format!(
        "---\nname: {slug}\ndescription: \"{escaped_desc}\"\nmanaged_by: flock\n---\n\n{}\n",
        skill.instructions.trim()
    );
    std::fs::write(&skill_md, content).ok()?;

    // Project symlinks into each installed CLI's native skills directory (Orca provider placement)
    for provider_dir in GLOBAL_SKILL_PROVIDER_DIRS {
        let provider_root = home.join(provider_dir);
        if !provider_root.is_dir() {
            continue;
        }
        let skills_root = provider_root.join("skills");
        if std::fs::create_dir_all(&skills_root).is_err() {
            continue;
        }
        let link_path = skills_root.join(&slug);
        if let Ok(meta) = std::fs::symlink_metadata(&link_path) {
            if meta.file_type().is_symlink() {
                let _ = std::fs::remove_file(&link_path);
            } else {
                // Never overwrite a user-owned real skill directory
                continue;
            }
        }
        #[cfg(unix)]
        {
            let _ = std::os::unix::fs::symlink(&canonical_dir, &link_path);
        }
        #[cfg(windows)]
        {
            let _ = std::os::windows::fs::symlink_dir(&canonical_dir, &link_path);
        }
    }

    Some(skill_md)
}

/// Removes a Flock-managed skill's symlinks and canonical folder (only if managed by Flock).
pub fn remove_skill_from_canonical_and_providers(skill_name: &str) {
    if let Some(home) = dirs::home_dir() {
        remove_skill_in_home(&home, skill_name);
    }
}

pub fn remove_skill_in_home(home: &Path, skill_name: &str) {
    let slug = skill_slug(skill_name);
    if slug.is_empty() {
        return;
    }
    let canonical_dir = home.join(".agents").join("skills").join(&slug);

    for provider_dir in GLOBAL_SKILL_PROVIDER_DIRS {
        let link_path = home.join(provider_dir).join("skills").join(&slug);
        if let Ok(meta) = std::fs::symlink_metadata(&link_path) {
            if meta.file_type().is_symlink() {
                let _ = std::fs::remove_file(&link_path);
            }
        }
    }

    // Only delete the canonical folder if its SKILL.md was written by Flock
    let skill_md = canonical_dir.join("SKILL.md");
    if let Ok(raw) = std::fs::read_to_string(&skill_md) {
        if raw.contains("managed_by: flock") {
            let _ = std::fs::remove_dir_all(&canonical_dir);
        }
    }
}

/// Builds a compact `<available_skills>` index injected on a Bot's first turn so even CLIs
/// without native `.agents/skills` discovery know every enabled skill and its `SKILL.md` path.
pub fn build_available_skills_index(skills: &[SkillConfig]) -> Option<String> {
    let enabled: Vec<&SkillConfig> = skills.iter().filter(|s| s.enabled).collect();
    if enabled.is_empty() {
        return None;
    }
    let mut lines = vec![
        "=== AVAILABLE SKILLS (shared via `.agents/skills`) ===".to_string(),
        "When a task matches a skill below, read its SKILL.md (or follow its guidance):".to_string(),
    ];
    for sk in enabled.iter().take(24) {
        if let Some(path) = &sk.path {
            lines.push(format!("- `{}`: {} ({})", sk.name, sk.description, path));
        } else {
            lines.push(format!("- `{}`: {}", sk.name, sk.description));
        }
    }
    Some(lines.join("\n"))
}

fn parse_skill_markdown(fallback_name: &str, raw: &str) -> (String, String, String) {
    let mut name = fallback_name.to_string();
    let mut description = String::new();
    let mut body = raw.trim().to_string();

    if let Some(rest) = raw.strip_prefix("---") {
        if let Some(end_idx) = rest.find("\n---") {
            let fm = &rest[..end_idx];
            body = rest[end_idx + 4..].trim().to_string();
            for line in fm.lines() {
                if let Some(v) = line.strip_prefix("name:") {
                    let trimmed = v.trim().trim_matches('"').trim_matches('\'');
                    if !trimmed.is_empty() {
                        name = trimmed.to_string();
                    }
                } else if let Some(v) = line.strip_prefix("description:") {
                    description = v.trim().trim_matches('"').trim_matches('\'').to_string();
                }
            }
        }
    }

    if description.is_empty() {
        description = body
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("Workspace skill")
            .trim_start_matches('#')
            .trim()
            .chars()
            .take(80)
            .collect();
    }

    (name, description, body)
}

/// Writes enabled MCP servers into `<workdir>/.flock/mcp.json` so CLI agents
/// (Claude Code, Codex, Gemini CLI, OpenCode) can load them automatically.
pub fn write_worktree_mcp_config(
    workdir: &Path,
    servers: &[McpServerConfig],
) -> Option<String> {
    let mut map = serde_json::Map::new();
    for srv in servers.iter().filter(|s| s.enabled) {
        if srv.transport == "http" {
            if let Some(url) = &srv.url {
                map.insert(
                    srv.name.clone(),
                    serde_json::json!({
                        "type": "http",
                        "url": url,
                    }),
                );
            }
        } else if let Some(cmd) = &srv.command {
            map.insert(
                srv.name.clone(),
                serde_json::json!({
                    "type": "stdio",
                    "command": cmd,
                    "args": srv.args,
                    "env": srv.env,
                }),
            );
        }
    }

    let flock_dir = workdir.join(".flock");
    let _ = std::fs::create_dir_all(&flock_dir);
    let target = flock_dir.join("mcp.json");
    let payload = serde_json::json!({ "mcpServers": map });
    if let Ok(pretty) = serde_json::to_string_pretty(&payload) {
        if std::fs::write(&target, pretty).is_ok() {
            return Some(target.to_string_lossy().to_string());
        }
    }
    None
}

/// Orca-aligned native CLI MCP config discovery (`agent-mcp-config-locations.ts`):
/// Reads the names of MCP servers already configured in the target CLI's own user/project files
/// so Flock never shadows or duplicates the user's native per-CLI MCP definitions.
pub fn discover_agent_own_mcp_names(runtime: &AgentRuntime, workdir: &Path) -> HashSet<String> {
    let Some(home) = dirs::home_dir() else {
        return HashSet::new();
    };
    discover_agent_own_mcp_names_in(runtime, &home, workdir)
}

pub fn discover_agent_own_mcp_names_in(
    runtime: &AgentRuntime,
    home: &Path,
    workdir: &Path,
) -> HashSet<String> {
    let mut names = HashSet::new();
    let collect_json_keys = |path: &Path, key_path: &[&str], out: &mut HashSet<String>| {
        let Ok(raw) = std::fs::read_to_string(path) else {
            return;
        };
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
            return;
        };
        let mut cursor = &val;
        for seg in key_path {
            let Some(next) = cursor.get(*seg) else {
                return;
            };
            cursor = next;
        }
        if let Some(obj) = cursor.as_object() {
            for k in obj.keys() {
                out.insert(k.to_ascii_lowercase());
            }
        }
    };

    match runtime {
        AgentRuntime::ClaudeCode => {
            let claude_json = home.join(".claude.json");
            collect_json_keys(&claude_json, &["mcpServers"], &mut names);
            let wd_str = workdir.to_string_lossy().to_string();
            collect_json_keys(&claude_json, &["projects", &wd_str, "mcpServers"], &mut names);
            collect_json_keys(&workdir.join(".mcp.json"), &["mcpServers"], &mut names);
        }
        AgentRuntime::Codex => {
            if let Ok(raw) = std::fs::read_to_string(home.join(".codex").join("config.toml")) {
                for line in raw.lines() {
                    let trimmed = line.trim();
                    if let Some(rest) = trimmed.strip_prefix("[mcp_servers.") {
                        if let Some(name) = rest.strip_suffix(']') {
                            let clean = name.split('.').next().unwrap_or(name).trim().trim_matches('"');
                            if !clean.is_empty() {
                                names.insert(clean.to_ascii_lowercase());
                            }
                        }
                    }
                }
            }
        }
        AgentRuntime::CursorCli => {
            collect_json_keys(&home.join(".cursor").join("mcp.json"), &["mcpServers"], &mut names);
            collect_json_keys(&workdir.join(".cursor").join("mcp.json"), &["mcpServers"], &mut names);
        }
        AgentRuntime::GeminiCli => {
            collect_json_keys(&home.join(".gemini").join("settings.json"), &["mcpServers"], &mut names);
        }
        AgentRuntime::OpenCode => {
            collect_json_keys(
                &home.join(".config").join("opencode").join("opencode.json"),
                &["mcp"],
                &mut names,
            );
            collect_json_keys(&workdir.join("opencode.json"), &["mcp"], &mut names);
        }
        AgentRuntime::Antigravity => {
            collect_json_keys(
                &home.join(".gemini").join("config").join("mcp_config.json"),
                &["mcpServers"],
                &mut names,
            );
        }
        AgentRuntime::CodeBuddy => {
            collect_json_keys(&home.join(".codebuddy").join("mcp.json"), &["mcpServers"], &mut names);
            collect_json_keys(&workdir.join(".codebuddy").join("mcp.json"), &["mcpServers"], &mut names);
        }
        AgentRuntime::Aider | AgentRuntime::Shell | AgentRuntime::Simulated => {}
    }

    names
}

/// Orca-aligned anti-shadowing filter (`deliverHostMcpServers`):
/// Keeps all enabled Flock host MCP servers except non-builtin ones already defined in the
/// target CLI's own native config.
pub fn filter_host_mcp_servers(
    servers: &[McpServerConfig],
    own_names: &HashSet<String>,
) -> Vec<McpServerConfig> {
    servers
        .iter()
        .filter(|s| s.enabled)
        .filter(|s| s.builtin || !own_names.contains(&s.name.to_ascii_lowercase()))
        .cloned()
        .collect()
}

pub fn filter_host_mcp_servers_for_runtime(
    servers: &[McpServerConfig],
    runtime: &AgentRuntime,
    workdir: &Path,
) -> Vec<McpServerConfig> {
    let own = discover_agent_own_mcp_names(runtime, workdir);
    filter_host_mcp_servers(servers, &own)
}

/// Computes a deterministic digest of the effective MCP servers for a Bot session,
/// enabling Orca-style targeted hot-reconnect when host MCP config changes.
pub fn compute_mcp_digest(servers: &[McpServerConfig]) -> String {
    let mut entries: Vec<String> = servers
        .iter()
        .filter(|s| s.enabled)
        .map(|s| {
            let mut env_pairs: Vec<(&String, &String)> = s.env.iter().collect();
            env_pairs.sort_by(|a, b| a.0.cmp(b.0));
            format!(
                "{}|{}|{:?}|{:?}|{:?}|{:?}",
                s.name, s.transport, s.command, s.args, s.url, env_pairs
            )
        })
        .collect();
    entries.sort();
    entries.join(";;")
}

/// Converts Flock `McpServerConfig` entries into ACP `session/new` `mcpServers` JSON array.
pub fn build_acp_mcp_servers(servers: &[McpServerConfig]) -> Vec<serde_json::Value> {
    let mut out = Vec::new();
    for srv in servers.iter().filter(|s| s.enabled) {
        if srv.transport == "http" {
            if let Some(url) = &srv.url {
                let headers_arr: Vec<serde_json::Value> = srv
                    .headers
                    .iter()
                    .map(|(k, v)| serde_json::json!({ "name": k, "value": v }))
                    .collect();
                out.push(serde_json::json!({
                    "type": "http",
                    "name": srv.name,
                    "url": url,
                    "headers": headers_arr,
                }));
            }
        } else if let Some(cmd) = &srv.command {
            let env_arr: Vec<serde_json::Value> = srv
                .env
                .iter()
                .map(|(k, v)| serde_json::json!({ "name": k, "value": v }))
                .collect();
            out.push(serde_json::json!({
                "type": "stdio",
                "name": srv.name,
                "command": cmd,
                "args": srv.args,
                "env": env_arr,
            }));
        }
    }
    out
}

/// Converts Flock `McpServerConfig` entries into Codex `-c mcp_servers.<name>.*=...` CLI flags.
pub fn build_codex_mcp_cli_args(servers: &[McpServerConfig]) -> Vec<String> {
    let mut args = Vec::new();
    for srv in servers.iter().filter(|s| s.enabled) {
        let key: String = srv
            .name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        if key.is_empty() {
            continue;
        }
        if srv.transport == "http" {
            if let Some(url) = &srv.url {
                args.push("-c".into());
                args.push(format!(
                    "mcp_servers.{key}.url={}",
                    serde_json::to_string(url).unwrap_or_else(|_| format!("\"{url}\""))
                ));
            }
        } else if let Some(cmd) = &srv.command {
            args.push("-c".into());
            args.push(format!(
                "mcp_servers.{key}.command={}",
                serde_json::to_string(cmd).unwrap_or_else(|_| format!("\"{cmd}\""))
            ));
            if !srv.args.is_empty() {
                if let Ok(arr_lit) = serde_json::to_string(&srv.args) {
                    args.push("-c".into());
                    args.push(format!("mcp_servers.{key}.args={arr_lit}"));
                }
            }
        }
    }
    args
}

/// Expands `/<skill-name>` slash skills and `@file:<path>`, `@bot:<name>`, `@diff`, `@errors`
/// context mentions in a user prompt into structured blocks for the backing AI CLI.
pub fn expand_mentions(
    raw_text: &str,
    workdir: &Path,
    skills: &[SkillConfig],
    bots: &[(String, String, Option<String>)], // (name, summary, branch)
    diff_excerpt: Option<&str>,
    console_errors: &[String],
) -> String {
    let mut blocks: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for token in raw_text.split_whitespace() {
        let clean = token.trim_end_matches([',', '.', ';', ')', ']', ':']);
        if clean.len() < 2 {
            continue;
        }

        if let Some(skill_name) = clean.strip_prefix('/') {
            // Only match bare `/<skill-name>` tokens (avoid matching paths like `/usr/bin`).
            if skill_name.is_empty() || skill_name.contains('/') {
                continue;
            }
            if !seen.insert(format!("/{skill_name}")) {
                continue;
            }
            if let Some(sk) = skills
                .iter()
                .find(|s| s.enabled && s.name.eq_ignore_ascii_case(skill_name))
            {
                blocks.push(format!(
                    "[ACTIVE SKILL `{}` — {}]\n{}",
                    sk.name, sk.description, sk.instructions
                ));
            }
            continue;
        }

        if !clean.starts_with('@') || !seen.insert(clean.to_string()) {
            continue;
        }

        if let Some(rel) = clean.strip_prefix("@file:") {
            if !rel.is_empty() && !rel.contains("..") {
                let path = workdir.join(rel);
                if let Ok(content) = std::fs::read_to_string(&path) {
                    let snippet: String = content.chars().take(4000).collect();
                    blocks.push(format!("[ATTACHED FILE `{rel}`]\n```\n{snippet}\n```"));
                }
            }
        } else if let Some(bot_name) = clean.strip_prefix("@bot:") {
            if let Some((name, summary, branch)) = bots
                .iter()
                .find(|(n, _, _)| n.eq_ignore_ascii_case(bot_name))
            {
                let br = branch
                    .as_deref()
                    .map(|b| format!(" (branch `{b}`)"))
                    .unwrap_or_default();
                blocks.push(format!(
                    "[REFERENCED BOT `{name}`{br}]\nLatest status: {summary}"
                ));
            }
        } else if clean == "@diff" {
            if let Some(diff) = diff_excerpt.filter(|d| !d.trim().is_empty()) {
                let snippet: String = diff.chars().take(4000).collect();
                blocks.push(format!("[CURRENT WORKTREE DIFF]\n```diff\n{snippet}\n```"));
            }
        } else if clean == "@errors" && !console_errors.is_empty() {
            blocks.push(format!(
                "[BROWSER CONSOLE ERRORS]\n{}",
                console_errors.join("\n")
            ));
        }
    }

    if blocks.is_empty() {
        raw_text.to_string()
    } else {
        format!("{raw_text}\n\n{}", blocks.join("\n\n"))
    }
}

pub fn make_mcp_server(req: CreateMcpServerRequest) -> McpServerConfig {
    McpServerConfig {
        id: Uuid::new_v4().to_string(),
        name: req.name.trim().to_string(),
        transport: if req.transport == "http" {
            "http".into()
        } else {
            "stdio".into()
        },
        command: req.command.filter(|s| !s.trim().is_empty()),
        args: req.args,
        url: req.url.filter(|s| !s.trim().is_empty()),
        env: req.env,
        headers: req.headers,
        enabled: true,
        builtin: false,
        created_at: Utc::now(),
    }
}

pub fn make_skill(req: CreateSkillRequest) -> SkillConfig {
    let slug = req
        .name
        .trim()
        .to_lowercase()
        .replace(' ', "-");
    SkillConfig {
        id: Uuid::new_v4().to_string(),
        name: slug,
        description: req.description.trim().to_string(),
        instructions: req.instructions.trim().to_string(),
        enabled: true,
        source: "user".into(),
        path: None,
        created_at: Utc::now(),
    }
}

/// Exports user-configured MCP servers into standard Cursor / Claude Desktop `mcp.json` format.
pub fn export_mcp_json(servers: &[McpServerConfig]) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    for srv in servers.iter().filter(|s| !s.builtin) {
        let mut entry = serde_json::Map::new();
        if srv.transport == "http" {
            if let Some(url) = &srv.url {
                entry.insert("url".into(), serde_json::json!(url));
            }
            if !srv.headers.is_empty() {
                entry.insert("headers".into(), serde_json::json!(srv.headers));
            }
        } else {
            if let Some(cmd) = &srv.command {
                entry.insert("command".into(), serde_json::json!(cmd));
            }
            if !srv.args.is_empty() {
                entry.insert("args".into(), serde_json::json!(srv.args));
            }
            if !srv.env.is_empty() {
                entry.insert("env".into(), serde_json::json!(srv.env));
            }
        }
        if !srv.enabled {
            entry.insert("disabled".into(), serde_json::json!(true));
        }
        map.insert(srv.name.clone(), serde_json::Value::Object(entry));
    }
    serde_json::json!({ "mcpServers": map })
}

#[derive(Debug, Clone)]
pub struct ParsedMcpJsonEntry {
    pub name: String,
    pub transport: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub url: Option<String>,
    pub env: HashMap<String, String>,
    pub headers: HashMap<String, String>,
    pub enabled: bool,
}

/// Parses standard `{ "mcpServers": { "<name>": { ... } } }` JSON (or a direct server map).
pub fn parse_mcp_json(doc: &serde_json::Value) -> Result<Vec<ParsedMcpJsonEntry>, String> {
    let root_obj = doc
        .as_object()
        .ok_or_else(|| "mcp.json must be a JSON object".to_string())?;
    let servers_obj = if let Some(inner) = root_obj.get("mcpServers") {
        inner
            .as_object()
            .ok_or_else(|| "`mcpServers` must be a JSON object".to_string())?
    } else {
        root_obj
    };

    let mut out = Vec::new();
    for (name, val) in servers_obj {
        let trimmed_name = name.trim();
        if trimmed_name.is_empty() {
            return Err("MCP server name cannot be empty".into());
        }
        let obj = val
            .as_object()
            .ok_or_else(|| format!("Entry `{trimmed_name}` must be a JSON object"))?;

        let url = obj
            .get("url")
            .or_else(|| obj.get("serverUrl"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        let command = obj
            .get("command")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        let args = obj
            .get("args")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();

        let mut env = HashMap::new();
        if let Some(env_obj) = obj.get("env").and_then(|v| v.as_object()) {
            for (k, v) in env_obj {
                if let Some(s) = v.as_str() {
                    env.insert(k.clone(), s.to_string());
                } else {
                    env.insert(k.clone(), v.to_string());
                }
            }
        }

        let mut headers = HashMap::new();
        if let Some(hdr_obj) = obj.get("headers").and_then(|v| v.as_object()) {
            for (k, v) in hdr_obj {
                let hk = k.trim();
                if hk.is_empty() {
                    continue;
                }
                let hv = v
                    .as_str()
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| v.to_string());
                headers.insert(hk.to_string(), hv);
            }
        }

        let disabled = obj
            .get("disabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let transport = if url.is_some() && command.is_none() {
            "http".to_string()
        } else if command.is_some() {
            "stdio".to_string()
        } else {
            return Err(format!(
                "Entry `{trimmed_name}` must specify either `command` (stdio) or `url` (http)"
            ));
        };

        out.push(ParsedMcpJsonEntry {
            name: trimmed_name.to_string(),
            transport,
            command,
            args,
            url,
            env,
            headers,
            enabled: !disabled,
        });
    }
    Ok(out)
}

/// Probes an MCP server (HTTP JSON-RPC or stdio JSON-RPC) to verify connectivity and discover tools.
pub async fn probe_mcp_server(srv: &McpServerConfig) -> McpProbeResult {
    if srv.transport == "http" {
        probe_http_mcp(srv).await
    } else {
        probe_stdio_mcp(srv).await
    }
}

async fn probe_http_mcp(srv: &McpServerConfig) -> McpProbeResult {
    let Some(url) = srv.url.as_deref().filter(|s| !s.trim().is_empty()) else {
        return McpProbeResult {
            ok: false,
            status: "error".into(),
            tool_count: 0,
            tools: vec![],
            error: Some("Missing HTTP MCP URL".into()),
        };
    };

    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            return McpProbeResult {
                ok: false,
                status: "error".into(),
                tool_count: 0,
                tools: vec![],
                error: Some(err.to_string()),
            };
        }
    };

    // Send JSON-RPC `tools/list` directly (works with Flock core and Streamable HTTP MCP servers)
    let req_body = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/list",
        "params": {}
    });

    let mut req = client.post(url).json(&req_body);
    for (k, v) in &srv.headers {
        let hk = k.trim();
        if hk.is_empty() {
            continue;
        }
        req = req.header(hk, v.as_str());
    }

    match req.send().await {
        Ok(resp) => {
            if !resp.status().is_success() {
                return McpProbeResult {
                    ok: false,
                    status: "error".into(),
                    tool_count: 0,
                    tools: vec![],
                    error: Some(format!("HTTP {}", resp.status())),
                };
            }
            match resp.json::<serde_json::Value>().await {
                Ok(val) => {
                    let tools = extract_tools_from_jsonrpc(&val);
                    McpProbeResult {
                        ok: true,
                        status: "connected".into(),
                        tool_count: tools.len(),
                        tools,
                        error: None,
                    }
                }
                Err(err) => McpProbeResult {
                    ok: false,
                    status: "error".into(),
                    tool_count: 0,
                    tools: vec![],
                    error: Some(format!("Invalid JSON-RPC response: {err}")),
                },
            }
        }
        Err(err) => McpProbeResult {
            ok: false,
            status: "error".into(),
            tool_count: 0,
            tools: vec![],
            error: Some(format!("Connection failed: {err}")),
        },
    }
}

async fn probe_stdio_mcp(srv: &McpServerConfig) -> McpProbeResult {
    let Some(cmd_name) = srv.command.as_deref().filter(|s| !s.trim().is_empty()) else {
        return McpProbeResult {
            ok: false,
            status: "error".into(),
            tool_count: 0,
            tools: vec![],
            error: Some("Missing stdio command".into()),
        };
    };

    let resolved = crate::runtimes::find_binary(cmd_name);
    let Some(bin_path) = resolved else {
        return McpProbeResult {
            ok: false,
            status: "error".into(),
            tool_count: 0,
            tools: vec![],
            error: Some(format!("Executable `{cmd_name}` not found on PATH")),
        };
    };

    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let mut cmd = tokio::process::Command::new(&bin_path);
    cmd.args(&srv.args)
        .envs(&srv.env)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            return McpProbeResult {
                ok: false,
                status: "error".into(),
                tool_count: 0,
                tools: vec![],
                error: Some(format!("Failed to spawn `{cmd_name}`: {err}")),
            };
        }
    };

    let mut stdin = match child.stdin.take() {
        Some(s) => s,
        None => {
            let _ = child.kill().await;
            return McpProbeResult {
                ok: false,
                status: "error".into(),
                tool_count: 0,
                tools: vec![],
                error: Some("Failed to attach stdin".into()),
            };
        }
    };
    let stdout = match child.stdout.take() {
        Some(s) => s,
        None => {
            let _ = child.kill().await;
            return McpProbeResult {
                ok: false,
                status: "error".into(),
                tool_count: 0,
                tools: vec![],
                error: Some("Failed to attach stdout".into()),
            };
        }
    };

    let init_msg = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2024-11-05\",\"capabilities\":{},\"clientInfo\":{\"name\":\"flock\",\"version\":\"0.2.0\"}}}\n";
    let list_msg = "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\",\"params\":{}}\n";

    let probe_fut = async {
        let _ = stdin.write_all(init_msg.as_bytes()).await;
        let _ = stdin.write_all(list_msg.as_bytes()).await;
        let _ = stdin.flush().await;

        let mut reader = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = reader.next_line().await {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                if val.get("id").and_then(|v| v.as_i64()) == Some(2) {
                    return Ok(extract_tools_from_jsonrpc(&val));
                }
            }
        }
        Err("MCP server exited before returning tools/list".to_string())
    };

    let res = tokio::time::timeout(std::time::Duration::from_secs(5), probe_fut).await;
    let _ = child.kill().await;

    match res {
        Ok(Ok(tools)) => McpProbeResult {
            ok: true,
            status: "connected".into(),
            tool_count: tools.len(),
            tools,
            error: None,
        },
        Ok(Err(err)) => McpProbeResult {
            ok: false,
            status: "error".into(),
            tool_count: 0,
            tools: vec![],
            error: Some(err),
        },
        Err(_) => McpProbeResult {
            ok: false,
            status: "error".into(),
            tool_count: 0,
            tools: vec![],
            error: Some("Timed out waiting for MCP handshake (5s)".into()),
        },
    }
}

fn extract_tools_from_jsonrpc(val: &serde_json::Value) -> Vec<McpToolSummary> {
    val.get("result")
        .and_then(|r| r.get("tools"))
        .and_then(|t| t.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let name = item.get("name")?.as_str()?.to_string();
                    let description = item
                        .get("description")
                        .and_then(|d| d.as_str())
                        .unwrap_or("")
                        .to_string();
                    Some(McpToolSummary { name, description })
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_file_skill_bot_diff_and_error_mentions() {
        let dir = std::env::temp_dir().join(format!("flock-ext-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("app.ts"), "export const x = 42;\n").unwrap();

        let skills = default_starter_skills();
        let bots = vec![(
            "Bot-api".to_string(),
            "Implemented /api/checkout".to_string(),
            Some("flock/bot-api".to_string()),
        )];
        let errors = vec!["TypeError: Cannot read properties of null".to_string()];

        let expanded = expand_mentions(
            "Please check @file:app.ts using /code-review against @bot:Bot-api with @diff and @errors",
            &dir,
            &skills,
            &bots,
            Some("+export const x = 42;"),
            &errors,
        );

        assert!(expanded.contains("[ATTACHED FILE `app.ts`]"));
        assert!(expanded.contains("export const x = 42;"));
        assert!(expanded.contains("[ACTIVE SKILL `code-review`"));
        assert!(expanded.contains("[REFERENCED BOT `Bot-api` (branch `flock/bot-api`)]"));
        assert!(expanded.contains("[CURRENT WORKTREE DIFF]"));
        assert!(expanded.contains("[BROWSER CONSOLE ERRORS]"));

        let legacy = expand_mentions(
            "Please check @skill:code-review and /usr/bin/env",
            &dir,
            &skills,
            &bots,
            None,
            &[],
        );
        assert!(!legacy.contains("[ACTIVE SKILL"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn discovers_workspace_skill_markdown() {
        let dir = std::env::temp_dir().join(format!("flock-ws-skill-{}", Uuid::new_v4()));
        let skill_dir = dir.join(".flock").join("skills").join("perf-audit");
        std::fs::create_dir_all(&skill_dir).unwrap();
        std::fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: perf-audit\ndescription: Profile hot paths\n---\nRun flamegraph and optimize.",
        )
        .unwrap();

        let found = discover_workspace_skills(&dir);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "perf-audit");
        assert_eq!(found[0].description, "Profile hot paths");
        assert!(found[0].instructions.contains("Run flamegraph"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn exports_and_parses_standard_mcp_json() {
        let raw = serde_json::json!({
            "mcpServers": {
                "github": {
                    "command": "npx",
                    "args": ["-y", "@modelcontextprotocol/server-github"],
                    "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "ghp_test" }
                },
                "remote": {
                    "url": "https://mcp.example.com/mcp",
                    "disabled": true
                }
            }
        });

        let parsed = parse_mcp_json(&raw).unwrap();
        assert_eq!(parsed.len(), 2);
        let gh = parsed.iter().find(|e| e.name == "github").unwrap();
        assert_eq!(gh.transport, "stdio");
        assert_eq!(gh.command.as_deref(), Some("npx"));
        assert_eq!(gh.env.get("GITHUB_PERSONAL_ACCESS_TOKEN").map(String::as_str), Some("ghp_test"));
        assert!(gh.enabled);

        let remote = parsed.iter().find(|e| e.name == "remote").unwrap();
        assert_eq!(remote.transport, "http");
        assert!(!remote.enabled);

        // Round-trip export
        let configs: Vec<McpServerConfig> = parsed
            .into_iter()
            .map(|e| McpServerConfig {
                id: Uuid::new_v4().to_string(),
                name: e.name,
                transport: e.transport,
                command: e.command,
                args: e.args,
                url: e.url,
                env: e.env,
                headers: e.headers,
                enabled: e.enabled,
                builtin: false,
                created_at: Utc::now(),
            })
            .collect();
        let exported = export_mcp_json(&configs);
        assert_eq!(exported["mcpServers"]["github"]["command"], "npx");
        assert_eq!(exported["mcpServers"]["remote"]["disabled"], true);
    }

    #[test]
    fn orca_mcp_anti_shadowing_and_protocol_adapters() {
        let tmp = std::env::temp_dir().join(format!("flock-mcp-orca-{}", Uuid::new_v4()));
        let home = tmp.join("home");
        let workdir = tmp.join("repo");
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::create_dir_all(&workdir).unwrap();

        // Native Claude & Codex configs define `github`
        std::fs::write(
            home.join(".claude.json"),
            r#"{"mcpServers": {"github": {"command": "gh-mcp"}}}"#,
        )
        .unwrap();
        std::fs::write(
            home.join(".codex").join("config.toml"),
            "[mcp_servers.github]\ncommand = \"gh-mcp\"\n",
        )
        .unwrap();

        let claude_own = discover_agent_own_mcp_names_in(&AgentRuntime::ClaudeCode, &home, &workdir);
        assert!(claude_own.contains("github"));
        let codex_own = discover_agent_own_mcp_names_in(&AgentRuntime::Codex, &home, &workdir);
        assert!(codex_own.contains("github"));

        let host_servers = vec![
            builtin_flock_mcp(17420),
            McpServerConfig {
                id: "s1".into(),
                name: "github".into(),
                transport: "stdio".into(),
                command: Some("npx".into()),
                args: vec!["-y".into(), "gh".into()],
                url: None,
                env: HashMap::new(),
                headers: HashMap::new(),
                enabled: true,
                builtin: false,
                created_at: Utc::now(),
            },
            McpServerConfig {
                id: "s2".into(),
                name: "linear".into(),
                transport: "http".into(),
                command: None,
                args: vec![],
                url: Some("https://mcp.linear.app/mcp".into()),
                env: HashMap::new(),
                headers: HashMap::new(),
                enabled: true,
                builtin: false,
                created_at: Utc::now(),
            },
        ];

        // `github` is shadowed by native config; `flock-core` (builtin) and `linear` are delivered
        let filtered = filter_host_mcp_servers(&host_servers, &claude_own);
        let names: Vec<&str> = filtered.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["flock-core", "linear"]);

        // ACP payload contains both HTTP servers
        let acp_payload = build_acp_mcp_servers(&filtered);
        assert_eq!(acp_payload.len(), 2);
        assert_eq!(acp_payload[0]["name"], "flock-core");
        assert_eq!(acp_payload[1]["url"], "https://mcp.linear.app/mcp");

        // Codex CLI args contain -c mcp_servers.*
        let codex_args = build_codex_mcp_cli_args(&filtered);
        assert!(codex_args
            .iter()
            .any(|a| a.contains("mcp_servers.linear.url=\"https://mcp.linear.app/mcp\"")));

        // Digest changes when server list changes
        assert_ne!(compute_mcp_digest(&host_servers), compute_mcp_digest(&filtered));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn http_mcp_headers_roundtrip_json_and_acp() {
        let doc = serde_json::json!({
            "mcpServers": {
                "iwiki": {
                    "url": "https://iwiki.example.com/mcp",
                    "headers": {
                        "Authorization": "Bearer secret-test-token",
                        "X-Tenant": "acme"
                    }
                }
            }
        });
        let parsed = parse_mcp_json(&doc).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(
            parsed[0].headers.get("Authorization").map(String::as_str),
            Some("Bearer secret-test-token")
        );

        let srv = McpServerConfig {
            id: "srv-iwiki".into(),
            name: parsed[0].name.clone(),
            transport: parsed[0].transport.clone(),
            command: None,
            args: vec![],
            url: parsed[0].url.clone(),
            env: HashMap::new(),
            headers: parsed[0].headers.clone(),
            enabled: true,
            builtin: false,
            created_at: Utc::now(),
        };

        let exported = export_mcp_json(std::slice::from_ref(&srv));
        assert_eq!(
            exported["mcpServers"]["iwiki"]["headers"]["Authorization"],
            "Bearer secret-test-token"
        );

        let acp = build_acp_mcp_servers(std::slice::from_ref(&srv));
        assert_eq!(acp.len(), 1);
        let hdrs = acp[0]["headers"].as_array().unwrap();
        assert_eq!(hdrs.len(), 2);
        assert!(hdrs.iter().any(|h| h["name"] == "Authorization" && h["value"] == "Bearer secret-test-token"));
        assert!(hdrs.iter().any(|h| h["name"] == "X-Tenant" && h["value"] == "acme"));
    }

    #[test]
    fn orca_skill_canonical_sync_provider_symlinks_and_dedup() {
        let tmp = std::env::temp_dir().join(format!("flock-skill-orca-{}", Uuid::new_v4()));
        let home = tmp.join("home");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(home.join(".cursor")).unwrap();

        let sk = make_skill(CreateSkillRequest {
            name: "Deploy Check".into(),
            description: "Verify release checklist".into(),
            instructions: "Run tests and verify bundle.".into(),
        });

        let canonical_md = sync_skill_in_home(&home, &sk).expect("should write canonical SKILL.md");
        assert!(canonical_md.is_file());
        assert!(home.join(".claude/skills/deploy-check/SKILL.md").is_file());
        assert!(home.join(".cursor/skills/deploy-check/SKILL.md").is_file());

        // Multi-root discovery deduplicates canonical + provider symlinks into 1 entry
        let discovered = discover_global_skills_in_home(&home);
        let matches: Vec<&SkillConfig> = discovered
            .iter()
            .filter(|s| s.name == "deploy-check")
            .collect();
        assert_eq!(matches.len(), 1);
        assert!(matches[0].path.is_some());

        // Compact available skills index includes the skill + path
        let idx = build_available_skills_index(&discovered).expect("index expected");
        assert!(idx.contains("deploy-check"));
        assert!(idx.contains("Verify release checklist"));

        // Removal cleans symlinks and Flock-managed canonical dir
        remove_skill_in_home(&home, "deploy-check");
        assert!(!canonical_md.exists());
        assert!(!home.join(".claude/skills/deploy-check").exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
