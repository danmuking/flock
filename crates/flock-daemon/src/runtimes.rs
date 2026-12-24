use std::path::PathBuf;

use serde::Serialize;

use crate::protocol::AgentRuntime;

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

/// Probes the host environment for all supported Flock Agent CLI runtimes.
pub fn detect_runtimes() -> Vec<RuntimeInfo> {
    let shell_bin = std::env::var("SHELL").unwrap_or_else(|_| "bash".into());

    let specs: Vec<(
        AgentRuntime,
        &str,
        &str,
        Vec<&str>,
        Option<&str>,
        Option<&str>,
        Vec<&str>,
    )> = vec![
        (
            AgentRuntime::Antigravity,
            "Antigravity",
            "Google Antigravity CLI",
            vec!["agy"],
            Some("https://antigravity.google/"),
            Some("https://antigravity.google/"),
            vec![
                "gemini-3.1-pro",
                "gemini-3-flash",
                "claude-sonnet-4-6",
                "claude-opus-4-6",
            ],
        ),
        (
            AgentRuntime::CodeBuddy,
            "CodeBuddy",
            "Tencent Cloud CodeBuddy CLI",
            vec!["codebuddy", "cbc"],
            Some("npm install -g @tencent-ai/codebuddy-code"),
            Some("https://www.codebuddy.ai/cli"),
            vec![
                "claude-sonnet-4-6",
                "deepseek-v3",
                "hunyuan-turbo",
                "gpt-5",
            ],
        ),
        (
            AgentRuntime::CursorCli,
            "Cursor CLI",
            "Cursor Agent CLI",
            vec!["cursor-agent", "agent"],
            Some("curl https://cursor.com/install -fsS | bash"),
            Some("https://cursor.com/cli"),
            vec![
                "auto",
                "claude-4.6-sonnet",
                "claude-4.6-opus",
                "gpt-5.3-codex",
                "gemini-2.5-pro",
            ],
        ),
        (
            AgentRuntime::ClaudeCode,
            "Claude Code",
            "Anthropic Claude Code CLI",
            vec!["claude"],
            Some("npm install -g @anthropic-ai/claude-code"),
            Some("https://docs.anthropic.com/en/docs/claude-code"),
            vec![
                "claude-sonnet-4-6",
                "claude-opus-4-6",
                "claude-haiku-4-5",
                "sonnet",
                "opus",
            ],
        ),
        (
            AgentRuntime::Codex,
            "Codex",
            "OpenAI Codex CLI",
            vec!["codex"],
            Some("npm install -g @openai/codex"),
            Some("https://github.com/openai/codex"),
            vec![
                "gpt-5.3-codex",
                "gpt-5.2-codex",
                "o3",
                "o4-mini",
                "gpt-4.1",
            ],
        ),
        (
            AgentRuntime::GeminiCli,
            "Gemini CLI",
            "Google Gemini CLI",
            vec!["gemini"],
            Some("npm install -g @google/gemini-cli"),
            Some("https://github.com/google-gemini/gemini-cli"),
            vec![
                "gemini-2.5-pro",
                "gemini-2.5-flash",
                "gemini-3-pro-preview",
            ],
        ),
        (
            AgentRuntime::OpenCode,
            "OpenCode",
            "OpenCode terminal coding agent",
            vec!["opencode"],
            Some("curl -fsSL https://opencode.ai/install | bash"),
            Some("https://opencode.ai"),
            vec![
                "anthropic/claude-sonnet-4-6",
                "openai/gpt-5",
                "google/gemini-2.5-pro",
            ],
        ),
        (
            AgentRuntime::Aider,
            "Aider",
            "AI pair programming in your terminal",
            vec!["aider"],
            Some("python3 -m pip install -U aider-install && aider-install"),
            Some("https://aider.chat"),
            vec![
                "sonnet",
                "opus",
                "o3-mini",
                "deepseek",
                "gemini/gemini-2.5-pro",
            ],
        ),
    ];

    let mut out: Vec<RuntimeInfo> = specs
        .into_iter()
        .map(|(id, label, desc, bins, install_cmd, docs_url, models)| {
            let mut matched_bin = bins[0].to_string();
            let mut resolved: Option<PathBuf> = None;
            for b in &bins {
                if let Some(path) = find_binary(b) {
                    matched_bin = (*b).to_string();
                    resolved = Some(path);
                    break;
                }
            }
            RuntimeInfo {
                id,
                label: label.to_string(),
                description: desc.to_string(),
                binary: matched_bin,
                installed: resolved.is_some(),
                resolved_path: resolved.map(|p| p.display().to_string()),
                install_cmd: install_cmd.map(ToString::to_string),
                docs_url: docs_url.map(ToString::to_string),
                models: models.into_iter().map(ToString::to_string).collect(),
            }
        })
        .collect();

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
    });

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_runtime_catalog_and_shell() {
        let list = detect_runtimes();
        assert_eq!(list.len(), 9);
        assert!(list.iter().any(|r| r.id == AgentRuntime::Antigravity));
        assert!(list.iter().any(|r| r.id == AgentRuntime::CodeBuddy));
        assert!(list.iter().any(|r| r.id == AgentRuntime::CursorCli));
        let shell = list.iter().find(|r| r.id == AgentRuntime::Shell).unwrap();
        assert!(shell.installed, "Expected local Shell runtime to be detected");
    }
}
