use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::protocol::AgentRuntime;

const CLI_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const RUNTIME_CACHE_TTL: Duration = Duration::from_secs(60);

type RuntimeCacheEntry = (Instant, Vec<RuntimeInfo>);

static RUNTIME_CACHE: OnceLock<Mutex<Option<RuntimeCacheEntry>>> = OnceLock::new();

/// Host-detected information for a supported Agent CLI runtime.
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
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
    /// Where `models` came from: `"cli"`, `"config"`, `"fallback"`, `"acp"`, or `"none"`.
    pub models_source: String,
    /// Per-model dynamic parameter matrix (e.g. from Cursor `cursor/list_available_models`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub model_capabilities: Vec<crate::protocol::ModelCapability>,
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
        if let Ok(entries) = std::fs::read_dir(home.join(".nvm/versions/node")) {
            let mut nvm_bins: Vec<PathBuf> = entries
                .filter_map(Result::ok)
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            nvm_bins.sort_by(|a, b| b.cmp(a));
            extras.extend(nvm_bins);
        }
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
    if token.is_empty() || token.len() > 200 {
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
    token.chars().all(|c| {
        c.is_ascii_alphanumeric()
            || matches!(c, '-' | '_' | '.' | '/' | ':' | '[' | ']' | '=' | ',')
    })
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

/// Extracts available model IDs from an ACP JSON-RPC `session/new` (or `initialize`) response.
fn parse_acp_models_response(val: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    let Some(result) = val.get("result") else {
        return out;
    };

    let push_model_entries = |arr: &[serde_json::Value],
                              out: &mut Vec<String>,
                              seen: &mut HashSet<String>| {
        for item in arr {
            if let Some(s) = item.as_str() {
                push_unique(out, seen, s);
            } else if let Some(obj) = item.as_object() {
                for key in ["modelId", "id", "value", "slug", "model", "name"] {
                    if let Some(s) = obj.get(key).and_then(|v| v.as_str()) {
                        push_unique(out, seen, s);
                        break;
                    }
                }
            }
        }
    };

    if let Some(models_obj) = result.get("models") {
        if let Some(arr) = models_obj
            .get("availableModels")
            .and_then(|v| v.as_array())
        {
            push_model_entries(arr, &mut out, &mut seen);
        }
        if let Some(cur) = models_obj
            .get("currentModelId")
            .and_then(|v| v.as_str())
        {
            push_unique(&mut out, &mut seen, cur);
        }
    }

    if let Some(arr) = result.get("availableModels").and_then(|v| v.as_array()) {
        push_model_entries(arr, &mut out, &mut seen);
    }

    if let Some(opts) = result.get("configOptions").and_then(|v| v.as_array()) {
        for opt in opts {
            let is_model_opt = opt
                .get("category")
                .or_else(|| opt.get("id"))
                .and_then(|v| v.as_str())
                .is_some_and(|s| s.eq_ignore_ascii_case("model"));
            if is_model_opt {
                if let Some(choices) = opt.get("options").and_then(|v| v.as_array()) {
                    push_model_entries(choices, &mut out, &mut seen);
                }
            }
        }
    }

    out
}

/// Returns the ACP `initialize.params.clientCapabilities` declared for Cursor CLI
/// so `cursor-agent` exposes pure model IDs and per-model `configOptions` instead
/// of flattening variants into bracketed `[context=...,reasoning_effort=...]` IDs.
pub fn cursor_acp_client_capabilities() -> serde_json::Value {
    serde_json::json!({
        "_meta": {
            "parameterizedModelPicker": true
        }
    })
}

/// Parses a `cursor/list_available_models` JSON-RPC response into structured
/// `ModelCapability` entries matching the raw Cursor ACP schema.
pub fn parse_cursor_available_models_response(
    val: &serde_json::Value,
) -> Vec<crate::protocol::ModelCapability> {
    let Some(models_arr) = val
        .pointer("/result/models")
        .or_else(|| val.get("models"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in models_arr {
        if let Ok(cap) = serde_json::from_value::<crate::protocol::ModelCapability>(item.clone()) {
            let trimmed = cap.value.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                out.push(crate::protocol::ModelCapability {
                    value: trimmed.to_string(),
                    name: if cap.name.trim().is_empty() {
                        trimmed.to_string()
                    } else {
                        cap.name
                    },
                    config_options: cap.config_options,
                });
            }
        }
    }
    out
}

/// Extracts `ModelCapability` entries (with non-`model`/non-`mode` `configOptions` such as
/// `context`, `reasoning_effort`, `thought_level`, `effort`, `fast`) from a standard ACP
/// `session/new` response.
pub fn parse_acp_model_capabilities(
    val: &serde_json::Value,
    discovered_model_ids: &[String],
) -> Vec<crate::protocol::ModelCapability> {
    let Some(result) = val.get("result") else {
        return Vec::new();
    };

    let parse_opt_slice = |arr: &[serde_json::Value]| -> Vec<crate::protocol::ModelConfigOption> {
        let mut opts = Vec::new();
        for raw in arr {
            let Ok(opt) = serde_json::from_value::<crate::protocol::ModelConfigOption>(raw.clone())
            else {
                continue;
            };
            let id_lower = opt.id.trim().to_ascii_lowercase();
            let cat_lower = opt
                .category
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            if id_lower == "model" || id_lower == "mode" || cat_lower == "model" || cat_lower == "mode" {
                continue;
            }
            if !opt.options.is_empty() {
                opts.push(opt);
            }
        }
        opts
    };

    let session_opts = result
        .get("configOptions")
        .and_then(|v| v.as_array())
        .map(|arr| parse_opt_slice(arr))
        .unwrap_or_default();

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    if let Some(arr) = result
        .pointer("/models/availableModels")
        .or_else(|| result.get("availableModels"))
        .and_then(|v| v.as_array())
    {
        for item in arr {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let Some(id) = ["modelId", "id", "value", "slug", "model"]
                .iter()
                .find_map(|k| obj.get(*k).and_then(|v| v.as_str()).map(str::trim))
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            if !seen.insert(id.to_string()) {
                continue;
            }
            let name = obj
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(id)
                .to_string();
            let per_model_opts = obj
                .get("configOptions")
                .and_then(|v| v.as_array())
                .map(|opts| parse_opt_slice(opts))
                .filter(|opts| !opts.is_empty())
                .unwrap_or_else(|| session_opts.clone());
            if !per_model_opts.is_empty() {
                out.push(crate::protocol::ModelCapability {
                    value: id.to_string(),
                    name,
                    config_options: per_model_opts,
                });
            }
        }
    }

    if !session_opts.is_empty() {
        for mid in discovered_model_ids {
            let trimmed = mid.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                out.push(crate::protocol::ModelCapability {
                    value: trimmed.to_string(),
                    name: trimmed.to_string(),
                    config_options: session_opts.clone(),
                });
            }
        }
    }

    out
}

/// Probes an ACP-capable CLI (e.g. `codebuddy --acp`) over stdio JSON-RPC (`initialize` → `session/new`)
/// to discover live available models and per-model/session `configOptions` without consuming any LLM quota.
fn probe_acp_models(
    bin: &Path,
    acp_args: &[&str],
    timeout: Duration,
) -> (Vec<String>, Vec<crate::protocol::ModelCapability>) {
    tracing::info!(
        "Probing ACP models via {} {:?}",
        bin.display(),
        acp_args
    );
    let mut cmd = Command::new(bin);
    cmd.args(acp_args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1")
        .env("TERM", "dumb");

    if let Ok(joined) = std::env::join_paths(hydrated_search_paths()) {
        cmd.env("PATH", joined);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            tracing::warn!("Failed to spawn ACP probe {}: {err}", bin.display());
            return (Vec::new(), Vec::new());
        }
    };

    let Some(mut stdin) = child.stdin.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return (Vec::new(), Vec::new());
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return (Vec::new(), Vec::new());
    };
    let stderr_handle = child.stderr.take().map(|mut err_pipe| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = err_pipe.read_to_string(&mut buf);
            buf
        })
    });

    let cwd = std::env::temp_dir().to_string_lossy().to_string();
    let init_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": 1,
            "clientCapabilities": {},
            "clientInfo": { "name": "flock", "version": "0.2.0" }
        }
    });
    let session_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "session/new",
        "params": {
            "cwd": cwd,
            "mcpServers": []
        }
    });

    let _ = writeln!(stdin, "{init_req}");
    let _ = stdin.flush();

    let (tx, rx) = mpsc::channel::<(Vec<String>, Vec<crate::protocol::ModelCapability>)>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut collected = Vec::new();
        let mut capabilities = Vec::new();
        let mut sent_session_new = false;
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if !trimmed.starts_with('{') {
                if !trimmed.is_empty() {
                    tracing::info!("ACP stdout (non-json): {}", &trimmed[..trimmed.len().min(200)]);
                }
                continue;
            }
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                let id = val.get("id").and_then(|v| v.as_i64());
                if let Some(err_obj) = val.get("error") {
                    tracing::warn!("ACP JSON-RPC error (id={id:?}): {err_obj}");
                }
                let found = parse_acp_models_response(&val);
                if !found.is_empty() {
                    collected = found;
                }
                let caps = parse_acp_model_capabilities(&val, &collected);
                if !caps.is_empty() {
                    capabilities = caps;
                }
                if id == Some(1) && !sent_session_new {
                    sent_session_new = true;
                    let _ = writeln!(stdin, "{session_req}");
                    let _ = stdin.flush();
                } else if id == Some(2) {
                    if collected.is_empty() {
                        tracing::info!(
                            "ACP session/new returned 0 models: {}",
                            &trimmed[..trimmed.len().min(400)]
                        );
                    }
                    break;
                }
            }
        }
        drop(stdin);
        let _ = tx.send((collected, capabilities));
    });

    let (models, capabilities) = match rx.recv_timeout(timeout) {
        Ok(m) => m,
        Err(_) => {
            tracing::warn!(
                "ACP probe {} timed out after {:?}",
                bin.display(),
                timeout
            );
            (Vec::new(), Vec::new())
        }
    };
    let _ = child.kill();
    let _ = child.wait();
    if models.is_empty() {
        if let Some(handle) = stderr_handle {
            if let Ok(err_txt) = handle.join() {
                let clean = err_txt.trim();
                if !clean.is_empty() {
                    tracing::warn!(
                        "ACP probe {} stderr: {}",
                        bin.display(),
                        &clean[..clean.len().min(400)]
                    );
                }
            }
        }
    } else {
        tracing::info!(
            "ACP probe {} discovered {} model(s), {} capability entry/entries",
            bin.display(),
            models.len(),
            capabilities.len()
        );
    }
    (models, capabilities)
}

/// Probes Cursor CLI over stdio JSON-RPC declaring `parameterizedModelPicker: true`,
/// calling `cursor/list_available_models` for the full per-model `configOptions` matrix
/// and falling back to `session/new` only if the extension returns no models.
fn probe_cursor_acp_models(
    bin: &Path,
    acp_args: &[&str],
    timeout: Duration,
) -> (Vec<String>, Vec<crate::protocol::ModelCapability>) {
    tracing::info!(
        "Probing Cursor ACP models via {} {:?}",
        bin.display(),
        acp_args
    );
    let mut cmd = Command::new(bin);
    cmd.args(acp_args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1")
        .env("TERM", "dumb");

    if let Ok(joined) = std::env::join_paths(hydrated_search_paths()) {
        cmd.env("PATH", joined);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            tracing::warn!("Failed to spawn Cursor ACP probe {}: {err}", bin.display());
            return (Vec::new(), Vec::new());
        }
    };

    let Some(mut stdin) = child.stdin.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return (Vec::new(), Vec::new());
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return (Vec::new(), Vec::new());
    };
    let stderr_handle = child.stderr.take().map(|mut err_pipe| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = err_pipe.read_to_string(&mut buf);
            buf
        })
    });

    let cwd = std::env::temp_dir().to_string_lossy().to_string();
    let init_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": 1,
            "clientCapabilities": cursor_acp_client_capabilities(),
            "clientInfo": { "name": "flock", "version": "0.2.0" }
        }
    });
    let list_models_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "cursor/list_available_models",
        "params": {}
    });
    let session_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "session/new",
        "params": {
            "cwd": cwd,
            "mcpServers": []
        }
    });

    let _ = writeln!(stdin, "{init_req}");
    let _ = stdin.flush();

    let (tx, rx) = mpsc::channel::<(Vec<String>, Vec<crate::protocol::ModelCapability>)>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut collected_models = Vec::new();
        let mut collected_caps = Vec::new();
        let mut sent_list = false;
        let mut sent_session_new = false;
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if !trimmed.starts_with('{') {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                let id = val.get("id").and_then(|v| v.as_i64());
                if let Some(err_obj) = val.get("error") {
                    tracing::warn!("Cursor ACP JSON-RPC error (id={id:?}): {err_obj}");
                }
                if id == Some(1) && !sent_list {
                    sent_list = true;
                    let _ = writeln!(stdin, "{list_models_req}");
                    let _ = stdin.flush();
                } else if id == Some(2) {
                    let caps = parse_cursor_available_models_response(&val);
                    if !caps.is_empty() {
                        collected_models = caps.iter().map(|c| c.value.clone()).collect();
                        collected_caps = caps;
                        break;
                    }
                    // Fallback to session/new if cursor/list_available_models is unavailable
                    if !sent_session_new {
                        sent_session_new = true;
                        let _ = writeln!(stdin, "{session_req}");
                        let _ = stdin.flush();
                    }
                } else if id == Some(3) {
                    let found = parse_acp_models_response(&val);
                    if !found.is_empty() {
                        collected_models = found;
                    }
                    break;
                }
            }
        }
        drop(stdin);
        let _ = tx.send((collected_models, collected_caps));
    });

    let result = match rx.recv_timeout(timeout) {
        Ok(res) => res,
        Err(_) => {
            tracing::warn!(
                "Cursor ACP probe {} timed out after {:?}",
                bin.display(),
                timeout
            );
            (Vec::new(), Vec::new())
        }
    };
    let _ = child.kill();
    let _ = child.wait();
    if result.0.is_empty() {
        if let Some(handle) = stderr_handle {
            if let Ok(err_txt) = handle.join() {
                let clean = err_txt.trim();
                if !clean.is_empty() {
                    tracing::warn!(
                        "Cursor ACP probe {} stderr: {}",
                        bin.display(),
                        &clean[..clean.len().min(400)]
                    );
                }
            }
        }
    } else {
        tracing::info!(
            "Cursor ACP probe {} discovered {} model(s) ({} with capability matrix)",
            bin.display(),
            result.0.len(),
            result.1.len()
        );
    }
    result
}

/// Queries an installed CLI (or its local model config) for live available models.
fn discover_models_for_runtime(
    id: AgentRuntime,
    bin: &Path,
) -> Option<(Vec<String>, &'static str, Vec<crate::protocol::ModelCapability>)> {
    match id {
        AgentRuntime::CursorCli => {
            let (acp_models, caps) = probe_cursor_acp_models(
                bin,
                &["--trust", "--disable-auto-update", "acp"],
                Duration::from_secs(28),
            );
            if !acp_models.is_empty() {
                return Some((acp_models, "acp", caps));
            }
            tracing::warn!(
                "CursorCli ACP model probe returned no models; omitting CLI model list to avoid incompatible IDs"
            );
            None
        }
        AgentRuntime::OpenCode => {
            if let Some(out) = run_cli_with_timeout(bin, &["models"], CLI_PROBE_TIMEOUT) {
                let models = parse_opencode_models_output(&out);
                if !models.is_empty() {
                    return Some((models, "cli", vec![]));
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
                    return Some((models, "cli", vec![]));
                }
            }
            None
        }
        AgentRuntime::CodeBuddy => {
            let mut out = Vec::new();
            let mut seen = HashSet::new();
            let mut from_cli = false;

            // 1. Live ACP handshake (`codebuddy --acp` initialize -> session/new) returns all
            //    built-in + custom models and configOptions available to the signed-in CodeBuddy account.
            let (acp_models, acp_capabilities) =
                probe_acp_models(bin, &["--acp"], Duration::from_secs(8));
            if !acp_models.is_empty() {
                from_cli = true;
                for m in acp_models {
                    push_unique(&mut out, &mut seen, &m);
                }
            }

            // 2. Also merge custom/configured models from `$CODEBUDDY_CONFIG_DIR` or `~/.codebuddy`.
            let config_dir = std::env::var_os("CODEBUDDY_CONFIG_DIR")
                .map(PathBuf::from)
                .or_else(|| dirs::home_dir().map(|h| h.join(".codebuddy")));
            if let Some(dir) = config_dir {
                for fname in ["models.json", "settings.json"] {
                    let fpath = dir.join(fname);
                    for m in read_json_models_file(&fpath) {
                        push_unique(&mut out, &mut seen, &m);
                    }
                    if fname == "settings.json" {
                        if let Ok(raw) = std::fs::read_to_string(&fpath) {
                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                                if let Some(env_m) = val
                                    .get("env")
                                    .and_then(|e| e.get("CODEBUDDY_MODEL"))
                                    .and_then(|v| v.as_str())
                                {
                                    push_unique(&mut out, &mut seen, env_m);
                                }
                            }
                        }
                    }
                }
            }
            if let Ok(env_model) = std::env::var("CODEBUDDY_MODEL") {
                push_unique(&mut out, &mut seen, &env_model);
            }

            if !out.is_empty() {
                return Some((out, if from_cli { "cli" } else { "config" }, acp_capabilities));
            }
            None
        }
        AgentRuntime::Codex => {
            for args in [&["models", "list"][..], &["models"][..]] {
                if let Some(out) = run_cli_with_timeout(bin, args, CLI_PROBE_TIMEOUT) {
                    let models = parse_cursor_models_output(&out);
                    if !models.is_empty() {
                        return Some((models, "cli", vec![]));
                    }
                }
            }
            if let Some(home) = dirs::home_dir() {
                let models = read_codex_config_models(&home);
                if !models.is_empty() {
                    return Some((models, "config", vec![]));
                }
            }
            None
        }
        AgentRuntime::ClaudeCode => {
            if let Some(home) = dirs::home_dir() {
                let models = read_json_models_file(&home.join(".claude/settings.json"));
                if models.len() > 1 {
                    return Some((models, "config", vec![]));
                }
            }
            None
        }
        AgentRuntime::GeminiCli => {
            if let Some(out) = run_cli_with_timeout(bin, &["models"], CLI_PROBE_TIMEOUT) {
                let models = parse_cursor_models_output(&out);
                if !models.is_empty() {
                    return Some((models, "cli", vec![]));
                }
            }
            if let Some(home) = dirs::home_dir() {
                let models = read_json_models_file(&home.join(".gemini/settings.json"));
                if models.len() > 1 {
                    return Some((models, "config", vec![]));
                }
            }
            None
        }
        AgentRuntime::Antigravity => {
            for args in [&["models"][..], &["--list-models"][..]] {
                if let Some(out) = run_cli_with_timeout(bin, args, CLI_PROBE_TIMEOUT) {
                    let models = parse_cursor_models_output(&out);
                    if !models.is_empty() {
                        return Some((models, "cli", vec![]));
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
            bins: &["codebuddy", "cbc", "codebuddy-code"],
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

                    let (models, models_source, model_capabilities) =
                        if let Some(ref bin_path) = resolved {
                            if let Some((live_models, src, caps)) =
                                discover_models_for_runtime(spec.id.clone(), bin_path)
                            {
                                (live_models, src.to_string(), caps)
                            } else {
                                (
                                    spec.fallback_models
                                        .iter()
                                        .map(|m| (*m).to_string())
                                        .collect(),
                                    "fallback".to_string(),
                                    Vec::new(),
                                )
                            }
                        } else {
                            (
                                spec.fallback_models
                                    .iter()
                                    .map(|m| (*m).to_string())
                                    .collect(),
                                "fallback".to_string(),
                                Vec::new(),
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
                        model_capabilities,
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
        model_capabilities: vec![],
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

    #[test]
    fn parses_acp_session_new_models_response() {
        let resp: serde_json::Value = serde_json::from_str(
            r#"{
                "jsonrpc": "2.0",
                "id": 2,
                "result": {
                    "sessionId": "cb-sess-1",
                    "models": {
                        "currentModelId": "deepseek-v4-pro",
                        "availableModels": [
                            { "modelId": "deepseek-v4-pro", "name": "DeepSeek V4 Pro" },
                            { "modelId": "claude-sonnet-4-6", "name": "Claude Sonnet 4.6" },
                            { "modelId": "hunyuan-turbo", "name": "Hunyuan Turbo" },
                            { "modelId": "gemini-helium[context=300k,reasoning_effort=high]", "name": "Gemini Helium 300K High" },
                            { "modelId": "gpt-6.3-astra[context=300k,reasoning_effort=xhigh,fast=true]", "name": "GPT-6.3 Astra Fast" }
                        ]
                    }
                }
            }"#,
        )
        .unwrap();
        let models = parse_acp_models_response(&resp);
        assert_eq!(
            models,
            vec![
                "deepseek-v4-pro",
                "claude-sonnet-4-6",
                "hunyuan-turbo",
                "gemini-helium[context=300k,reasoning_effort=high]",
                "gpt-6.3-astra[context=300k,reasoning_effort=xhigh,fast=true]"
            ]
        );
        // Still rejects shell/whitespace injection tokens
        assert!(!is_valid_model_id("model; rm -rf /"));
        assert!(!is_valid_model_id("model name with spaces"));
    }

    #[cfg(unix)]
    #[test]
    fn probes_real_acp_subprocess_sequential_handshake() {
        use std::os::unix::fs::PermissionsExt;

        let script_path = std::env::temp_dir().join(format!(
            "flock-mock-codebuddy-acp-{}.sh",
            std::process::id()
        ));
        let script = r#"#!/bin/sh
if [ "$1" != "--acp" ]; then
  exit 1
fi
read -r line1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentInfo":{"name":"codebuddy"}}}'
read -r line2
echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s1","models":{"currentModelId":"deepseek-v4-pro","availableModels":[{"modelId":"deepseek-v4-pro"},{"modelId":"claude-sonnet-4-6"},{"modelId":"gpt-5.3-codex"}]}}}'
"#;
        std::fs::write(&script_path, script).unwrap();
        let mut perms = std::fs::metadata(&script_path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).unwrap();

        let (models, _caps) = probe_acp_models(&script_path, &["--acp"], Duration::from_secs(3));
        let _ = std::fs::remove_file(&script_path);
        assert_eq!(
            models,
            vec!["deepseek-v4-pro", "claude-sonnet-4-6", "gpt-5.3-codex"]
        );
    }

    #[test]
    fn parses_cursor_list_available_models_matrix() {
        let caps_req = cursor_acp_client_capabilities();
        assert_eq!(
            caps_req.pointer("/_meta/parameterizedModelPicker"),
            Some(&serde_json::Value::Bool(true))
        );

        let raw = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "result": {
                "models": [
                    {
                        "value": "gemini-helium",
                        "name": "Gemini Helium",
                        "configOptions": [
                            {
                                "id": "context",
                                "name": "Context",
                                "description": "Context size the model has available.",
                                "category": "model_config",
                                "type": "select",
                                "currentValue": "300k",
                                "options": [
                                    { "value": "300k", "name": "300K" },
                                    { "value": "1m", "name": "1M" }
                                ]
                            },
                            {
                                "id": "reasoning_effort",
                                "name": "Effort",
                                "category": "thought_level",
                                "type": "select",
                                "currentValue": "high",
                                "options": [
                                    { "value": "minimal", "name": "Minimal" },
                                    { "value": "low", "name": "Low" },
                                    { "value": "medium", "name": "Medium" },
                                    { "value": "high", "name": "High" },
                                    { "value": "xhigh", "name": "Extra High" }
                                ]
                            }
                        ]
                    },
                    {
                        "value": "grok-4.7",
                        "name": "Grok 4.7",
                        "configOptions": [
                            {
                                "id": "fast",
                                "name": "Fast",
                                "category": "model_config",
                                "type": "select",
                                "currentValue": "true",
                                "options": [
                                    { "value": "false", "name": "Off" },
                                    { "value": "true", "name": "Fast" }
                                ]
                            }
                        ]
                    },
                    {
                        "value": "gpt-6.2-sol",
                        "name": "GPT-6.2 Sol",
                        "configOptions": [
                            {
                                "id": "reasoning",
                                "name": "Reasoning",
                                "category": "thought_level",
                                "type": "select",
                                "currentValue": "high",
                                "options": [
                                    { "value": "low", "name": "Low" },
                                    { "value": "max", "name": "Max" }
                                ]
                            }
                        ]
                    },
                    {
                        "value": "auto-smart",
                        "name": "Auto",
                        "configOptions": [
                            {
                                "id": "optimize_for",
                                "name": "Optimize For",
                                "category": "model_config",
                                "type": "select",
                                "currentValue": "balanced",
                                "options": [
                                    { "value": "intelligence", "name": "Intelligence" },
                                    { "value": "balanced", "name": "Balance" },
                                    { "value": "cost", "name": "Cost" }
                                ]
                            }
                        ]
                    }
                ]
            }
        });

        let parsed = parse_cursor_available_models_response(&raw);
        assert_eq!(parsed.len(), 4);
        assert_eq!(parsed[0].value, "gemini-helium");
        assert_eq!(parsed[0].config_options[0].id, "context");
        assert_eq!(parsed[0].config_options[0].options.len(), 2);
        assert_eq!(parsed[0].config_options[0].options[1].value, "1m");
        assert_eq!(parsed[1].config_options[0].id, "fast");
        assert_eq!(parsed[1].config_options[0].current_value.as_deref(), Some("true"));
        assert_eq!(parsed[2].config_options[0].id, "reasoning");
        assert_eq!(parsed[3].config_options[0].id, "optimize_for");
        assert_eq!(parsed[3].config_options[0].options.len(), 3);
    }

    #[test]
    fn parses_codebuddy_acp_config_options_capabilities() {
        let raw = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "result": {
                "sessionId": "s-cb-1",
                "models": {
                    "currentModelId": "hy4std",
                    "availableModels": [
                        {
                            "modelId": "hy4std",
                            "name": "HY 4 Std"
                        },
                        {
                            "modelId": "hy4-fast",
                            "name": "HY 4 Fast",
                            "configOptions": [
                                {
                                    "id": "context",
                                    "name": "Context",
                                    "type": "select",
                                    "currentValue": "256k",
                                    "options": [
                                        { "value": "256k", "name": "256K" },
                                        { "value": "1m", "name": "1M" }
                                    ]
                                }
                            ]
                        }
                    ]
                },
                "configOptions": [
                    {
                        "id": "mode",
                        "name": "Mode",
                        "category": "mode",
                        "type": "select",
                        "currentValue": "agent",
                        "options": [{ "value": "agent", "name": "Agent" }]
                    },
                    {
                        "id": "model",
                        "name": "Model",
                        "category": "model",
                        "type": "select",
                        "currentValue": "hy4std",
                        "options": [{ "value": "hy4std", "name": "HY 4 Std" }]
                    },
                    {
                        "id": "thought_level",
                        "name": "Effort",
                        "category": "thought_level",
                        "type": "select",
                        "currentValue": "high",
                        "options": [
                            { "value": "low", "name": "Low" },
                            { "value": "high", "name": "High" }
                        ]
                    },
                    {
                        "id": "fast",
                        "name": "Fast",
                        "category": "model_config",
                        "type": "select",
                        "currentValue": "false",
                        "options": [
                            { "value": "false", "name": "Off" },
                            { "value": "true", "name": "Fast" }
                        ]
                    }
                ]
            }
        });
        let ids = parse_acp_models_response(&raw);
        let caps = parse_acp_model_capabilities(&raw, &ids);
        assert_eq!(caps.len(), 2);
        // hy4std inherits session-level thought_level + fast (mode/model filtered out)
        assert_eq!(caps[0].value, "hy4std");
        assert_eq!(caps[0].name, "HY 4 Std");
        assert_eq!(caps[0].config_options.len(), 2);
        assert_eq!(caps[0].config_options[0].id, "thought_level");
        assert_eq!(caps[0].config_options[1].id, "fast");
        // hy4-fast keeps its per-model configOptions override
        assert_eq!(caps[1].value, "hy4-fast");
        assert_eq!(caps[1].config_options.len(), 1);
        assert_eq!(caps[1].config_options[0].id, "context");
        assert_eq!(caps[1].config_options[0].options[1].value, "1m");
    }
}
