use std::path::{Component, Path};
use std::process::Command;
use serde::Deserialize;
use tracing::{info, warn};

use crate::protocol::HookRunResult;

/// Optional project-level `.flock.json` configuration for automatic worktree setup and verification.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct FlockConfig {
    /// Relative files (e.g. `.env`, `.env.local`) to copy from the main repo into each new worktree.
    #[serde(default)]
    pub copy_files: Vec<String>,
    /// Shell commands executed in the new worktree before the Bot starts (e.g. `pnpm install`).
    #[serde(default)]
    pub setup: Vec<String>,
    /// Shell commands executed to verify changes (e.g. `cargo test`, `pnpm typecheck`).
    #[serde(default)]
    pub verify: Vec<String>,
    /// When true, automatically run `verify` when a Bot finishes and feed failures back to self-heal.
    #[serde(default)]
    pub auto_verify: bool,
}

pub fn load_flock_config(repo_path: &Path) -> Option<FlockConfig> {
    let config_path = repo_path.join(".flock.json");
    let raw = std::fs::read_to_string(&config_path).ok()?;
    match serde_json::from_str::<FlockConfig>(&raw) {
        Ok(cfg) => Some(cfg),
        Err(err) => {
            warn!("Invalid .flock.json at {}: {err}", config_path.display());
            None
        }
    }
}

/// Copies configured files (like `.env`) and runs `setup` hooks inside the Bot's isolated worktree.
pub fn run_setup_hooks(repo_path: &Path, workdir: &Path) -> HookRunResult {
    let Some(cfg) = load_flock_config(repo_path) else {
        return HookRunResult {
            ran: false,
            passed: true,
            commands: vec![],
            output: String::new(),
        };
    };

    if cfg.copy_files.is_empty() && cfg.setup.is_empty() {
        return HookRunResult {
            ran: false,
            passed: true,
            commands: vec![],
            output: String::new(),
        };
    }

    let mut logs = Vec::new();
    let mut commands = Vec::new();

    if repo_path != workdir {
        for rel in &cfg.copy_files {
            if !is_safe_relative(rel) {
                warn!("Skipping unsafe copy_files entry `{rel}`");
                continue;
            }
            let src = repo_path.join(rel);
            let dst = workdir.join(rel);
            if src.is_file() {
                if let Some(parent) = dst.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                match std::fs::copy(&src, &dst) {
                    Ok(_) => {
                        commands.push(format!("copy {rel}"));
                        logs.push(format!("Copied `{rel}` into worktree."));
                    }
                    Err(err) => {
                        logs.push(format!("Failed to copy `{rel}`: {err}"));
                    }
                }
            }
        }
    }

    let mut passed = true;
    for cmd_str in &cfg.setup {
        let trimmed = cmd_str.trim();
        if trimmed.is_empty() {
            continue;
        }
        commands.push(trimmed.to_string());
        let (ok, out) = run_shell_command(workdir, trimmed);
        logs.push(format!("$ {trimmed}\n{out}"));
        if !ok {
            passed = false;
            break;
        }
    }

    info!(
        "Setup hooks in {} finished (passed={}, steps={})",
        workdir.display(),
        passed,
        commands.len()
    );

    HookRunResult {
        ran: !commands.is_empty(),
        passed,
        commands,
        output: truncate_output(&logs.join("\n\n"), 6000),
    }
}

/// Runs configured `verify` commands inside the Bot's worktree and captures pass/fail output.
pub fn run_verify_hooks(repo_path: &Path, workdir: &Path) -> HookRunResult {
    let Some(cfg) = load_flock_config(repo_path) else {
        return HookRunResult {
            ran: false,
            passed: true,
            commands: vec![],
            output: "No `.flock.json` found in repository root.".into(),
        };
    };

    if cfg.verify.is_empty() {
        return HookRunResult {
            ran: false,
            passed: true,
            commands: vec![],
            output: "No `verify` commands configured in `.flock.json`.".into(),
        };
    }

    let mut logs = Vec::new();
    let mut commands = Vec::new();
    let mut passed = true;

    for cmd_str in &cfg.verify {
        let trimmed = cmd_str.trim();
        if trimmed.is_empty() {
            continue;
        }
        commands.push(trimmed.to_string());
        let (ok, out) = run_shell_command(workdir, trimmed);
        logs.push(format!("$ {trimmed}\n{out}"));
        if !ok {
            passed = false;
            break;
        }
    }

    HookRunResult {
        ran: !commands.is_empty(),
        passed,
        commands,
        output: truncate_output(&logs.join("\n\n"), 6000),
    }
}

fn run_shell_command(workdir: &Path, cmd_str: &str) -> (bool, String) {
    let out = Command::new("sh")
        .arg("-c")
        .arg(cmd_str)
        .current_dir(workdir)
        .output();

    match out {
        Ok(o) => {
            let stdout = String::from_utf8_lossy(&o.stdout);
            let stderr = String::from_utf8_lossy(&o.stderr);
            let combined = format!("{stdout}{stderr}").trim().to_string();
            (o.status.success(), combined)
        }
        Err(err) => (false, format!("Failed to spawn shell command: {err}")),
    }
}

fn is_safe_relative(rel: &str) -> bool {
    let path = Path::new(rel);
    if path.is_absolute() {
        return false;
    }
    path.components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

fn truncate_output(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars.saturating_sub(24)).collect();
        out.push_str("\n... (output truncated)");
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_copy_files_setup_and_verify_hooks() {
        let root = std::env::temp_dir().join(format!("flock-hooks-{}", uuid::Uuid::new_v4()));
        let workdir = root.join("wt");
        std::fs::create_dir_all(&workdir).unwrap();

        std::fs::write(root.join(".env"), "API_KEY=secret\n").unwrap();
        std::fs::write(
            root.join(".flock.json"),
            r#"{
              "copy_files": [".env", "../escape.txt"],
              "setup": ["echo setup-ok > setup.log"],
              "verify": ["test -f .env && test -f setup.log"],
              "auto_verify": true
            }"#,
        )
        .unwrap();

        let setup_res = run_setup_hooks(&root, &workdir);
        assert!(setup_res.ran);
        assert!(setup_res.passed);
        assert!(workdir.join(".env").exists());
        assert!(workdir.join("setup.log").exists());

        let verify_res = run_verify_hooks(&root, &workdir);
        assert!(verify_res.ran);
        assert!(verify_res.passed);

        // Failing verify hook
        std::fs::write(
            root.join(".flock.json"),
            r#"{ "verify": ["echo fail-reason >&2 && exit 1"] }"#,
        )
        .unwrap();
        let fail_res = run_verify_hooks(&root, &workdir);
        assert!(fail_res.ran);
        assert!(!fail_res.passed);
        assert!(fail_res.output.contains("fail-reason"));

        let _ = std::fs::remove_dir_all(&root);
    }
}
