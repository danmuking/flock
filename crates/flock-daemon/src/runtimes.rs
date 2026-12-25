use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::protocol::AgentRuntime;

const CLI_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const RUNTIME_CACHE_TTL: Duration = Duration::from_secs(60);

type RuntimeCacheEntry = (Instant, Vec<RuntimeInfo>);

static RUNTIME_CACHE: OnceLock<Mutex<Option<RuntimeCacheEntry>>> = OnceLock::new();

/// Host-detected information for a supported Agent CLI runtime.
#[derive(Debug, Clone, Serialize)]
pub struct RuntimeInfo {
    pub id: AgentRuntime,
    pub label: String,
    pub description: String,
    pub binary: String,
    pub installed: bool,
    pub resolved_path: Option<String>,
    pub install_cmd: Option<String>,
    pub docs_url: Option<String>,
    pub models: Vec<String>,
    /// Where `models` came from: `"cli"`, `"config"`, `"fallback"`, or `"none"`.
    pub models_source: String,
}

/// Returns hydrated PATH directories combining `PATH` with common user/macOS/Linux
/// CLI locations so GUI-launched apps (e.g. macOS `.app` bundles) still detect CLIs.
pub fn hydrated_search_paths() -> Vec<PathBuf> {
    let mut dirs_list: Vec<PathBuf> = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        dirs_list.extend(std::env::split_paths(&path_var));
    }

    let mut extras: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
    ];

    if let Some(home) = dirs::home_dir() {
        extras.push(home.join(".local/bin"));
        extras.push(home.join(".npm-global/bin"));
        extras.push(home.join(".volta/bin"));
        extras.push(home.join(".cargo/bin"));
        extras.push(home.join(".bun/bin"));
        extras.push(home.join(".nvm/current/bin"));
        extras.push(home.join("bin"));
    }

    for dir in extras {
        if !dirs_list.contains(&dir) {
            dirs_list.push(dir);
        }
    }

    dirs_list
}

/// Finds an executable binary across the hydrated search paths (or absolute path).
pub fn find_binary(name: &str) -> Option<PathBuf> {
    let candidate = PathBuf::from(name);
    if candidate.is_absolute() && candidate.is_file() {
        return Some(candidate);
    }

    for dir in hydrated_search_paths() {
        let full = dir.join(name);
        if full.is_file() {
            return Some(full);
        }
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                let with_ext = dir.join(format!("{name}.{ext}"));
                if with_ext.is_file() {
                    return Some(with_ext);
                }
            }
        }
    }
    None
}

/// Strips ANSI CSI (`\x1b[...`) and OSC (`\x1b]...`) escape sequences from CLI output.
fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    for ch in chars.by_ref() {
                        if ('@'..='~').contains(&ch) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(ch) = chars.next() {
                        if ch == '\x07' {
                            break;
                        }
                        if ch == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Runs a CLI command with hydrated PATH, null stdin, no color, and a strict timeout.
fn run_cli_with_timeout(bin: &Path, args: &[&str], timeout: Duration) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1")
        .env("CLICOLOR", "0")
        .env("TERM", "dumb");

    if let Ok(joined) = std::env::join_paths(hydrated_search_paths()) {
        cmd.env("PATH", joined);
    }

    let mut child = cmd.spawn().ok()?;
    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();

    let stdout_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(mut pipe) = stdout_pipe.take() {
            let _ = pipe.read_to_string(&mut buf);
        }
        buf
    });
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(mut pipe) = stderr_pipe.take() {
            let _ = pipe.read_to_string(&mut buf);
        }
        buf
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let _stderr = stderr_handle.join().unwrap_or_default();

    let status = status?;
    if !status.success() || stdout.trim().is_empty() {
        return None;
    }
    Some(strip_ansi(&stdout))
}

fn is_valid_model_id(token: &str) -> bool {
    if token.is_empty() || token.len() > 120 {
        return false;
    }
    if token.starts_with('-') || token.starts_with('.') || token.starts_with('/') {
        return false;
    }
    let lower = token.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "available"
            | "models"
            | "model"
            | "usage:"
            | "tip:"
            | "error:"
            | "warning:"
            | "loading"
            | "none"
            | "id"
            | "name"
            | "provider"
    ) {
        return false;
    }
    token
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':'))
}

fn push_unique(out: &mut Vec<String>, seen: &mut HashSet<String>, id: &str) {
    let trimmed = id.trim();
    if is_valid_model_id(trimmed) && seen.insert(trimmed.to_string()) {
        out.push(trimmed.to_string());
    }
}

/// Parses `cursor-agent models` / `cursor-agent --list-models` output.
///
/// Handles formats such as:
/// - `auto - Auto`
/// - `claude-4.6-sonnet - Claude 4.6 Sonnet  (current)`
/// - `gpt-5.3-codex - GPT-5.3 Codex  (default)`
/// - JSON arrays or plain newline-separated model IDs.
fn parse_cursor_models_output(output: &str) -> Vec<String> {
    if let Some(json_models) = try_parse_json_model_list(output) {
        return json_models;
    }

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for raw in output.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("available model")
            || lower.starts_with("tip:")
            || lower.starts_with("loading")
            || lower.starts_with("no model")
            || lower.starts_with("usage:")
            || lower.starts_with("error:")
            || line.chars().all(|c| matches!(c, '-' | '=' | '─' | '━' | ' '))
        {
            continue;
        }

        // Strip optional bullet prefix (`* `, `- `, `• `, `> `, `✓ `)
        let cleaned = line
            .trim_start_matches(['*', '-', '•', '>', '✓', '●', '○', ' '])
            .trim();

        // Format: `<model-id> - <Display Name>` or `<model-id>  <Display Name>`
        let candidate = if let Some((left, _)) = cleaned.split_once(" - ") {
            left.trim()
        } else if let Some((left, _)) = cleaned.split_once('\t') {
            left.trim()
        } else if let Some(first) = cleaned.split_whitespace().next() {
            // Only accept bare first token if the line is either a single token
            // or has parenthetical status like `auto (default)` or tabular columns
            if cleaned.split_whitespace().count() == 1
                || cleaned.contains('(')
                || cleaned.contains("  ")
            {
                first
            } else {
                continue;
            }
        } else {
            continue;
        };

        push_unique(&mut out, &mut seen, candidate);
    }

    out
}

/// Parses `opencode models` output (`provider/model` one per line).
fn parse_opencode_models_output(output: &str) -> Vec<String> {
    if let Some(json_models) = try_parse_json_model_list(output) {
        return json_models;
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in output.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let token = line.split_whitespace().next().unwrap_or("");
        if token.contains('/') {
            push_unique(&mut out, &mut seen, token);
        }
    }
    out
}

/// Parses `aider --list-models ""` output (`- model-id` lines).
fn parse_aider_models_output(output: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in output.lines() {
        let line = raw.trim();
        if let Some(rest) = line.strip_prefix("- ") {
            let token = rest.split_whitespace().next().unwrap_or("");
            push_unique(&mut out, &mut seen, token);
            if out.len() >= 80 {
                break;
            }
        }
    }
    out
}

/// Attempts to parse JSON model lists (`["m1", "m2"]`, `{"models": [{"id": "..."}]}`, etc.).
fn try_parse_json_model_list(raw: &str) -> Option<Vec<String>> {
    let trimmed = raw.trim();
    if !trimmed.starts_with('[') && !trimmed.starts_with('{') {
        return None;
    }
    let val: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    let extract_arr = |arr: &[serde_json::Value],
                       out: &mut Vec<String>,
                       seen: &mut HashSet<String>| {
        for item in arr {
            if let Some(s) = item.as_str() {
                push_unique(out, seen, s);
            } else if let Some(obj) = item.as_object() {
                for key in ["id", "slug", "model", "name"] {
                    if let Some(s) = obj.get(key).and_then(|v| v.as_str()) {
                        push_unique(out, seen, s);
                        break;
                    }
                }
            }
        }
    };

    if let Some(arr) = val.as_array() {
        extract_arr(arr, &mut out, &mut seen);
    } else if let Some(obj) = val.as_object() {
        for key in ["models", "data", "availableModels", "items"] {
            if let Some(arr) = obj.get(key).and_then(|v| v.as_array()) {
                extract_arr(arr, &mut out, &mut seen);
            }
        }
        if let Some(m) = obj.get("model").and_then(|v| v.as_str()) {
            push_unique(&mut out, &mut seen, m);
        } else if let Some(m) = obj
            .get("model")
            .and_then(|v| v.get("name"))
            .and_then(|v| v.as_str())
        {
            push_unique(&mut out, &mut seen, m);
        }
    }

    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn read_json_models_file(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| try_parse_json_model_list(&raw))
        .unwrap_or_default()
}

fn read_codex_config_models(home: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for m in read_json_models_file(&home.join(".codex/models_cache.json")) {
        push_unique(&mut out, &mut seen, &m);
    }

    if let Ok(raw) = std::fs::read_to_string(home.join(".codex/config.toml")) {
        for line in raw.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("model") {
                let rest = rest.trim_start();
                if let Some(val) = rest.strip_prefix('=') {
                    let val = val.trim().trim_matches('"').trim_matches('\'');
                    push_unique(&mut out, &mut seen, val);
                }
            }
        }
    }

    out
}

/// Queries an installed CLI (or its local model config) for live available models.
fn discover_models_for_runtime(
    id: AgentRuntime,
    bin: &Path,
) -> Option<(Vec<String>, &'static str)> {
    match id {
        AgentRuntime::CursorCli => {
            for args in [&["models"][..], &["--list-models"][..]] {
                if let Some(out) = run_cli_with_timeout(bin, args, CLI_PROBE_TIMEOUT) {
                    let models = parse_cursor_models_output(&out);
                    if !models.is_empty() {
                        return Some((models, "cli"));
                    }
                }
            }
            None
        }
        AgentRuntime::OpenCode => {
            if let Some(out) = run_cli_with_timeout(bin, &["models"], CLI_PROBE_TIMEOUT) {
                let models = parse_opencode_models_output(&out);
                if !models.is_empty() {
                    return Some((models, "cli"));
                }
            }
            None
        }
        AgentRuntime::Aider => {
            if let Some(out) =
                run_cli_with_timeout(bin, &["--list-models", ""], CLI_PROBE_TIMEOUT)
            {
                let models = parse_aider_models_output(&out);
                if !models.is_empty() {
                    return Some((models, "cli"));
                }
            }
            None
        }
        AgentRuntime::CodeBuddy => {
            if let Some(home) = dirs::home_dir() {
                let models = read_json_models_file(&home.join(".codebuddy/models.json"));
                if !models.is_empty() {
                    return Some((models, "config"));
                }
            }
            for args in [&["models"][..], &["--list-models"][..]] {
                if let Some(out) = run_cli_with_timeout(bin, args, CLI_PROBE_TIMEOUT) {
                    let models = parse_cursor_models_output(&out);
                    if !models.is_empty() {
                        return Some((models, "cli"));
                    }
                }
            }
            None
        }
        AgentRuntime::Codex => {
            for args in [&["models", "list"][..], &["models"][..]] {
                if let Some(out) = run_cli_with_timeout(bin, args, CLI_PROBE_TIMEOUT) {
                    let models = parse_cursor_models_output(&out);
                    if !models.is_empty() {
                        return Some((models, "cli"));
                    }
                }
            }
            if let Some(home) = dirs::home_dir() {
                let models = read_codex_config_models(&home);
                if !models.is_empty() {
                    return Some((models, "config"));
                }
            }
            None
        }
        AgentRuntime::ClaudeCode => {
            if let Some(home) = dirs::home_dir() {
                let models = read_json_models_file(&home.join(".claude/settings.json"));
                if models.len() > 1 {
                    return Some((models, "config"));
                }
            }
            None
        }
        AgentRuntime::GeminiCli => {
            if let Some(out) = run_cli_with_timeout(bin, &["models"], CLI_PROBE_TIMEOUT) {
                let models = parse_cursor_models_output(&out);
                if !models.is_empty() {
                    return Some((models, "cli"));
                }
            }
            if let Some(home) = dirs::home_dir() {
                let models = read_json_models_file(&home.join(".gemini/settings.json"));
                if models.len() > 1 {
                    return Some((models, "config"));
                }
            }
            None
        }
        AgentRuntime::Antigravity => {
            for args in [&["models"][..], &["--list-models"][..]] {
                if let Some(out) = run_cli_with_timeout(bin, args, CLI_PROBE_TIMEOUT) {
                    let models = parse_cursor_models_output(&out);
                    if !models.is_empty() {
                        return Some((models, "cli"));
                    }
                }
            }
            None
        }
        AgentRuntime::Shell | AgentRuntime::Simulated => None,
    }
}

struct RuntimeSpec<'a> {
    id: AgentRuntime,
    label: &'a str,
    description: &'a str,
    bins: &'a [&'a str],
    install_cmd: Option<&'a str>,
    docs_url: Option<&'a str>,
    fallback_models: &'a [&'a str],
}

/// Probes the host environment for all supported Flock Agent CLI runtimes,
/// using a 60s cache unless `force_refresh` is true.
pub fn detect_runtimes_with_refresh(force_refresh: bool) -> Vec<RuntimeInfo> {
    let cache = RUNTIME_CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((ts, cached)) = guard.as_ref() {
                if ts.elapsed() < RUNTIME_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
    }

    let fresh = detect_runtimes_fresh();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), fresh.clone()));
    }
    fresh
}

fn detect_runtimes_fresh() -> Vec<RuntimeInfo> {
    let shell_bin = std::env::var("SHELL").unwrap_or_else(|_| "bash".into());

    let specs = [
        RuntimeSpec {
            id: AgentRuntime::Antigravity,
            label: "Antigravity",
            description: "Google Antigravity CLI",
            bins: &["agy"],
            install_cmd: Some("https://antigravity.google/"),
            docs_url: Some("https://antigravity.google/"),
            fallback_models: &[
                "gemini-3.1-pro",
                "gemini-3-flash",
                "claude-sonnet-4-6",
                "claude-opus-4-6",
            ],
        },
        RuntimeSpec {
            id: AgentRuntime::CodeBuddy,
            label: "CodeBuddy",
            description: "Tencent Cloud CodeBuddy CLI",
            bins: &["codebuddy", "cbc"],
            install_cmd: Some("npm install -g @tencent-ai/codebuddy-code"),
            docs_url: Some("https://www.codebuddy.ai/cli"),
            fallback_models: &["claude-sonnet-4-6", "deepseek-v3", "hunyuan-turbo", "gpt-5"],
        },
        RuntimeSpec {
            id: AgentRuntime::CursorCli,
            label: "Cursor CLI",
            description: "Cursor Agent CLI",
            bins: &["cursor-agent", "agent"],
            install_cmd: Some("curl https://cursor.com/install -fsS | bash"),
            docs_url: Some("https://cursor.com/cli"),
            fallback_models: &[
                "auto",
                "claude-4.6-sonnet",
                "claude-4.6-opus",
                "gpt-5.3-codex",
                "gemini-2.5-pro",
            ],
        },
        RuntimeSpec {
            id: AgentRuntime::ClaudeCode,
            label: "Claude Code",
            description: "Anthropic Claude Code CLI",
            bins: &["claude"],
            install_cmd: Some("npm install -g @anthropic-ai/claude-code"),
            docs_url: Some("https://docs.anthropic.com/en/docs/claude-code"),
            fallback_models: &[
                "claude-sonnet-4-6",
                "claude-opus-4-6",
                "claude-haiku-4-5",
                "sonnet",
                "opus",
            ],
        },
        RuntimeSpec {
            id: AgentRuntime::Codex,
            label: "Codex",
            description: "OpenAI Codex CLI",
            bins: &["codex"],
            install_cmd: Some("npm install -g @openai/codex"),
            docs_url: Some("https://github.com/openai/codex"),
            fallback_models: &["gpt-5.3-codex", "gpt-5.2-codex", "o3", "o4-mini", "gpt-4.1"],
        },
        RuntimeSpec {
            id: AgentRuntime::GeminiCli,
            label: "Gemini CLI",
            description: "Google Gemini CLI",
            bins: &["gemini"],
            install_cmd: Some("npm install -g @google/gemini-cli"),
            docs_url: Some("https://github.com/google-gemini/gemini-cli"),
            fallback_models: &["gemini-2.5-pro", "gemini-2.5-flash", "gemini-3-pro-preview"],
        },
        RuntimeSpec {
            id: AgentRuntime::OpenCode,
            label: "OpenCode",
            description: "OpenCode terminal coding agent",
            bins: &["opencode"],
            install_cmd: Some("curl -fsSL https://opencode.ai/install | bash"),
            docs_url: Some("https://opencode.ai"),
            fallback_models: &[
                "anthropic/claude-sonnet-4-6",
                "openai/gpt-5",
                "google/gemini-2.5-pro",
            ],
        },
        RuntimeSpec {
            id: AgentRuntime::Aider,
            label: "Aider",
            description: "AI pair programming in your terminal",
            bins: &["aider"],
            install_cmd: Some("python3 -m pip install -U aider-install && aider-install"),
            docs_url: Some("https://aider.chat"),
            fallback_models: &["sonnet", "opus", "o3-mini", "deepseek", "gemini/gemini-2.5-pro"],
        },
    ];

    // Probe all installed CLIs concurrently so total detection time stays bounded.
    let mut out: Vec<RuntimeInfo> = std::thread::scope(|scope| {
        let handles: Vec<_> = specs
            .into_iter()
            .map(|spec| {
                scope.spawn(move || {
                    let mut matched_bin = spec.bins[0].to_string();
                    let mut resolved: Option<PathBuf> = None;
                    for b in spec.bins {
                        if let Some(path) = find_binary(b) {
                            matched_bin = (*b).to_string();
                            resolved = Some(path);
                            break;
                        }
                    }

                    let (models, models_source) = if let Some(ref bin_path) = resolved {
                        if let Some((live_models, src)) =
                            discover_models_for_runtime(spec.id.clone(), bin_path)
                        {
                            (live_models, src.to_string())
                        } else {
                            (
                                spec.fallback_models
                                    .iter()
                                    .map(|m| (*m).to_string())
                                    .collect(),
                                "fallback".to_string(),
                            )
                        }
                    } else {
                        (
                            spec.fallback_models
                                .iter()
                                .map(|m| (*m).to_string())
                                .collect(),
                            "fallback".to_string(),
                        )
                    };

                    RuntimeInfo {
                        id: spec.id,
                        label: spec.label.to_string(),
                        description: spec.description.to_string(),
                        binary: matched_bin,
                        installed: resolved.is_some(),
                        resolved_path: resolved.map(|p| p.display().to_string()),
                        install_cmd: spec.install_cmd.map(ToString::to_string),
                        docs_url: spec.docs_url.map(ToString::to_string),
                        models,
                        models_source,
                    }
                })
            })
            .collect();

        handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .collect()
    });

    let shell_resolved = find_binary(&shell_bin).or_else(|| find_binary("bash"));
    out.push(RuntimeInfo {
        id: AgentRuntime::Shell,
        label: "Shell".to_string(),
        description: "Interactive local shell".to_string(),
        binary: shell_bin,
        installed: shell_resolved.is_some(),
        resolved_path: shell_resolved.map(|p| p.display().to_string()),
        install_cmd: None,
        docs_url: None,
        models: vec![],
        models_source: "none".to_string(),
    });

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_runtime_catalog_and_shell() {
        let list = detect_runtimes_with_refresh(false);
        assert_eq!(list.len(), 9);
        assert!(list.iter().any(|r| r.id == AgentRuntime::Antigravity));
        assert!(list.iter().any(|r| r.id == AgentRuntime::CodeBuddy));
        assert!(list.iter().any(|r| r.id == AgentRuntime::CursorCli));
        let shell = list.iter().find(|r| r.id == AgentRuntime::Shell).unwrap();
        assert!(shell.installed, "Expected local Shell runtime to be detected");
    }

    #[test]
    fn parses_cursor_models_output_with_ansi() {
        let raw = "\x1b[1mAvailable models\x1b[0m\n\n\
                   auto - Auto\n\
                   \x1b[32mclaude-4.5-sonnet\x1b[0m - Claude 4.5 Sonnet  (current)\n\
                   composer-1.5 - Composer 1.5  (default)\n\
                   gpt-5.2-codex - GPT-5.2 Codex\n\n\
                   Tip: use --model <id> to select a model.\n";
        let models = parse_cursor_models_output(&strip_ansi(raw));
        assert_eq!(
            models,
            vec![
                "auto",
                "claude-4.5-sonnet",
                "composer-1.5",
                "gpt-5.2-codex"
            ]
        );
    }

    #[test]
    fn parses_opencode_and_aider_outputs() {
        let oc = "anthropic/claude-sonnet-4-6\nopenai/gpt-5.3-codex\n";
        assert_eq!(
            parse_opencode_models_output(oc),
            vec!["anthropic/claude-sonnet-4-6", "openai/gpt-5.3-codex"]
        );

        let aider = "Models which match:\n- claude-3-7-sonnet\n- gpt-4.1\n";
        assert_eq!(
            parse_aider_models_output(aider),
            vec!["claude-3-7-sonnet", "gpt-4.1"]
        );
    }

    #[test]
    fn parses_codebuddy_models_json() {
        let json = r#"{"models":[{"id":"deepseek-v3.2","name":"DeepSeek"},{"id":"claude-sonnet-4-6"}]}"#;
        let models = try_parse_json_model_list(json).unwrap();
        assert_eq!(models, vec!["deepseek-v3.2", "claude-sonnet-4-6"]);
    }
}
