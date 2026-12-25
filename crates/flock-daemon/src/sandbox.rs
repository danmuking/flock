use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::process::Command;

use portable_pty::CommandBuilder;
use tracing::info;

use crate::protocol::SandboxMode;

/// Agent CLI state/config subdirectories under `$HOME` that CLI runtimes need write access to
/// (e.g. Cursor CLI writes `~/.cursor/projects/...`, Claude writes `~/.claude`, etc.)
/// while keeping the rest of the host filesystem strictly read-only.
const CLI_HOME_WRITE_SUBPATHS: &[&str] = &[
    ".cursor",
    ".claude",
    ".codex",
    ".gemini",
    ".codebuddy",
    ".opencode",
    ".aider",
    ".config",
    ".cache",
    ".local/share",
    ".local/state",
    "Library/Caches",
    "Library/Logs",
    "Library/Application Support/Cursor",
    "Library/Application Support/Claude",
];

const CLI_HOME_WRITE_LITERALS: &[&str] = &[".claude.json", ".aider.chat.history.md"];

/// Builds a PTY command wrapped with OS-level filesystem write confinement when `SandboxMode::Strict`
/// is enabled and supported by the host OS:
/// - macOS: uses `/usr/bin/sandbox-exec` (Seatbelt) allowing writes only inside `workdir`,
///   git worktree metadata, temp dirs, and Agent CLI state directories.
/// - Linux: uses `bwrap` (bubblewrap) if installed on PATH, mounting `/` read-only and binding
///   `workdir` and existing Agent CLI state directories writable.
/// - Fallback: standard execution scoped to `workdir` with explicit Flock environment variables.
pub fn build_sandboxed_command(
    program: &str,
    args: &[String],
    workdir: &Path,
    mode: SandboxMode,
    bot_id: &str,
    daemon_port: u16,
) -> CommandBuilder {
    let mut cmd = if mode == SandboxMode::Strict {
        try_build_strict_os_wrapper(program, args, workdir)
            .unwrap_or_else(|| build_plain_command(program, args))
    } else {
        build_plain_command(program, args)
    };

    cmd.cwd(workdir);
    if let Ok(joined) = std::env::join_paths(crate::runtimes::hydrated_search_paths()) {
        cmd.env("PATH", joined.to_string_lossy().to_string());
    }
    cmd.env("FLOCK_BOT_ID", bot_id);
    cmd.env(
        "FLOCK_API_URL",
        format!("http://127.0.0.1:{daemon_port}/api/bots/{bot_id}"),
    );
    cmd.env("FLOCK_MCP_URL", format!("http://127.0.0.1:{daemon_port}/mcp"));
    cmd.env("FLOCK_WORKDIR", workdir.to_string_lossy().to_string());
    cmd
}

/// Builds a `std::process::Command` for structured non-interactive CLI turns (`stream-json` / `--json`)
/// with hydrated PATH, Flock environment variables, and optional `Strict` OS sandbox confinement.
pub fn build_std_command(
    program: &str,
    args: &[String],
    workdir: &Path,
    mode: SandboxMode,
    bot_id: &str,
    daemon_port: u16,
) -> std::process::Command {
    let mut cmd = if mode == SandboxMode::Strict {
        try_build_strict_std_command(program, args, workdir).unwrap_or_else(|| {
            let mut c = std::process::Command::new(program);
            c.args(args);
            c
        })
    } else {
        let mut c = std::process::Command::new(program);
        c.args(args);
        c
    };

    cmd.current_dir(workdir);
    if let Ok(joined) = std::env::join_paths(crate::runtimes::hydrated_search_paths()) {
        cmd.env("PATH", joined);
    }
    cmd.env("NO_COLOR", "1");
    cmd.env("CLICOLOR", "0");
    cmd.env("FLOCK_BOT_ID", bot_id);
    cmd.env(
        "FLOCK_API_URL",
        format!("http://127.0.0.1:{daemon_port}/api/bots/{bot_id}"),
    );
    cmd.env("FLOCK_MCP_URL", format!("http://127.0.0.1:{daemon_port}/mcp"));
    cmd.env("FLOCK_WORKDIR", workdir.to_string_lossy().to_string());
    cmd
}

fn try_build_strict_std_command(
    program: &str,
    args: &[String],
    workdir: &Path,
) -> Option<std::process::Command> {
    #[cfg(target_os = "macos")]
    {
        if Path::new("/usr/bin/sandbox-exec").exists() {
            let profile = generate_macos_seatbelt_profile(workdir);
            let mut cmd = std::process::Command::new("/usr/bin/sandbox-exec");
            cmd.arg("-p").arg(profile).arg(program).args(args);
            return Some(cmd);
        }
    }

    #[cfg(target_os = "linux")]
    {
        if binary_exists("bwrap") {
            let wd = workdir.to_string_lossy().to_string();
            let mut cmd = std::process::Command::new("bwrap");
            cmd.args([
                "--ro-bind",
                "/",
                "/",
                "--dev",
                "/dev",
                "--proc",
                "/proc",
                "--tmpfs",
                "/tmp",
                "--bind",
                &wd,
                &wd,
            ]);
            if let Some(git_common) = resolve_worktree_git_common_dir(workdir) {
                if git_common.exists() {
                    let g = git_common.to_string_lossy().to_string();
                    cmd.args(["--bind", &g, &g]);
                }
            }
            if let Some(home) = dirs::home_dir() {
                for rel in CLI_HOME_WRITE_SUBPATHS {
                    let p = home.join(rel);
                    if p.exists() {
                        let s = p.to_string_lossy().to_string();
                        cmd.args(["--bind", &s, &s]);
                    }
                }
            }
            cmd.args(["--chdir", &wd, "--die-with-parent", "--", program]);
            cmd.args(args);
            return Some(cmd);
        }
    }

    let _ = (program, args, workdir);
    None
}

fn build_plain_command(program: &str, args: &[String]) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(program);
    for arg in args {
        cmd.arg(arg);
    }
    cmd
}

/// If `workdir` is a git worktree (`.git` is a file containing `gitdir: <path>`),
/// returns the parent `.git` directory so git operations inside the sandbox can write refs/locks.
fn resolve_worktree_git_common_dir(workdir: &Path) -> Option<PathBuf> {
    let dot_git = workdir.join(".git");
    if !dot_git.is_file() {
        return None;
    }
    let content = std::fs::read_to_string(&dot_git).ok()?;
    let gitdir_str = content
        .lines()
        .find_map(|l| l.trim().strip_prefix("gitdir:"))?
        .trim();
    let gitdir = if Path::new(gitdir_str).is_absolute() {
        PathBuf::from(gitdir_str)
    } else {
        workdir.join(gitdir_str)
    };
    // Usually `<repo>/.git/worktrees/<name>` -> allow `<repo>/.git`
    let common = gitdir
        .parent()
        .and_then(|p| {
            if p.file_name().and_then(|n| n.to_str()) == Some("worktrees") {
                p.parent()
            } else {
                Some(gitdir.as_path())
            }
        })
        .unwrap_or(gitdir.as_path());
    Some(common.to_path_buf())
}

fn try_build_strict_os_wrapper(
    program: &str,
    args: &[String],
    workdir: &Path,
) -> Option<CommandBuilder> {
    #[cfg(target_os = "macos")]
    {
        if Path::new("/usr/bin/sandbox-exec").exists() {
            let profile = generate_macos_seatbelt_profile(workdir);
            let mut cmd = CommandBuilder::new("/usr/bin/sandbox-exec");
            cmd.arg("-p");
            cmd.arg(profile);
            cmd.arg(program);
            for arg in args {
                cmd.arg(arg);
            }
            info!("Wrapped `{program}` with macOS Seatbelt sandbox");
            return Some(cmd);
        }
    }

    #[cfg(target_os = "linux")]
    {
        if binary_exists("bwrap") {
            let wd = workdir.to_string_lossy().to_string();
            let mut cmd = CommandBuilder::new("bwrap");
            cmd.args([
                "--ro-bind",
                "/",
                "/",
                "--dev",
                "/dev",
                "--proc",
                "/proc",
                "--tmpfs",
                "/tmp",
                "--bind",
                &wd,
                &wd,
            ]);

            if let Some(git_common) = resolve_worktree_git_common_dir(workdir) {
                if git_common.exists() {
                    let g = git_common.to_string_lossy().to_string();
                    cmd.args(["--bind", &g, &g]);
                }
            }

            if let Some(home) = dirs::home_dir() {
                for rel in CLI_HOME_WRITE_SUBPATHS {
                    let p = home.join(rel);
                    if p.exists() {
                        let s = p.to_string_lossy().to_string();
                        cmd.args(["--bind", &s, &s]);
                    }
                }
            }

            cmd.args(["--chdir", &wd, "--die-with-parent", "--", program]);
            for arg in args {
                cmd.arg(arg);
            }
            info!("Wrapped `{program}` with Linux bubblewrap sandbox");
            return Some(cmd);
        }
    }

    None
}

fn escape_seatbelt_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
}

/// Generates a macOS Seatbelt profile that permits reading standard system paths
/// and network access (for LLM APIs), while restricting file writes strictly to `workdir`,
/// git worktree metadata, macOS temp dirs, and Agent CLI state directories under `$HOME`.
#[allow(dead_code)]
pub fn generate_macos_seatbelt_profile(workdir: &Path) -> String {
    generate_macos_seatbelt_profile_with_home(workdir, dirs::home_dir().as_deref())
}

fn generate_macos_seatbelt_profile_with_home(workdir: &Path, home: Option<&Path>) -> String {
    let mut rules = String::from(
        "(version 1)\n\
         (allow default)\n\
         (deny file-write* (subpath \"/\"))\n",
    );

    let escaped_wd = escape_seatbelt_path(workdir);
    rules.push_str(&format!("(allow file-write* (subpath \"{escaped_wd}\"))\n"));

    if let Ok(canon) = std::fs::canonicalize(workdir) {
        if canon != workdir {
            let escaped_canon = escape_seatbelt_path(&canon);
            rules.push_str(&format!(
                "(allow file-write* (subpath \"{escaped_canon}\"))\n"
            ));
        }
    }

    if let Some(git_common) = resolve_worktree_git_common_dir(workdir) {
        let escaped_git = escape_seatbelt_path(&git_common);
        rules.push_str(&format!(
            "(allow file-write* (subpath \"{escaped_git}\"))\n"
        ));
    }

    // Standard macOS temp & PTY paths
    for sys_path in [
        "/tmp",
        "/private/tmp",
        "/var/folders",
        "/private/var/folders",
        "/dev/null",
        "/dev/tty",
        "/dev/ptmx",
        "/dev/fd",
    ] {
        rules.push_str(&format!("(allow file-write* (subpath \"{sys_path}\"))\n"));
    }

    if let Some(tmpdir) = std::env::var_os("TMPDIR") {
        let p = PathBuf::from(tmpdir);
        let escaped_tmp = escape_seatbelt_path(&p);
        rules.push_str(&format!(
            "(allow file-write* (subpath \"{escaped_tmp}\"))\n"
        ));
    }

    // Agent CLI state/session/cache directories under $HOME (e.g. ~/.cursor/projects, ~/.claude, ~/.codex)
    if let Some(home_dir) = home {
        for rel in CLI_HOME_WRITE_SUBPATHS {
            let full = home_dir.join(rel);
            let escaped = escape_seatbelt_path(&full);
            rules.push_str(&format!("(allow file-write* (subpath \"{escaped}\"))\n"));
        }
        for rel in CLI_HOME_WRITE_LITERALS {
            let full = home_dir.join(rel);
            let escaped = escape_seatbelt_path(&full);
            rules.push_str(&format!("(allow file-write* (literal \"{escaped}\"))\n"));
        }
    }

    rules
}

#[cfg(target_os = "linux")]
fn binary_exists(name: &str) -> bool {
    Command::new("which")
        .arg(name)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_seatbelt_profile_confining_writes_to_workdir_and_cli_state() {
        let profile = generate_macos_seatbelt_profile_with_home(
            &PathBuf::from("/Users/dev/project/.flock/bot-1"),
            Some(&PathBuf::from("/Users/dev")),
        );
        assert!(profile.contains("(deny file-write* (subpath \"/\"))"));
        assert!(profile.contains("(allow file-write* (subpath \"/Users/dev/project/.flock/bot-1\"))"));
        assert!(profile.contains("(allow file-write* (subpath \"/Users/dev/.cursor\"))"));
        assert!(profile.contains("(allow file-write* (subpath \"/Users/dev/.claude\"))"));
        assert!(profile.contains("(allow file-write* (subpath \"/private/var/folders\"))"));
        assert!(!profile.contains("(allow file-write* (subpath \"/Users/dev/Documents\"))"));
    }
}
