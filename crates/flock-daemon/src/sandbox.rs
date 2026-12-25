use std::path::Path;

use portable_pty::CommandBuilder;

use crate::protocol::SandboxMode;

/// Builds a PTY command scoped to the Bot's isolated Git worktree with hydrated `PATH`
/// and Flock environment variables.
///
/// Outer hard-deny OS sandboxes (`sandbox-exec` / `bwrap`) are intentionally NOT applied here
/// because they cause `EPERM` failures on CLI state/cache directories and conflict with each
/// Agent CLI's native permission/approval system. Isolation is provided by per-Bot Git worktrees,
/// per-turn Git Checkpoints (rewind), and `CommandGuard`.
pub fn build_sandboxed_command(
    program: &str,
    args: &[String],
    workdir: &Path,
    _mode: SandboxMode,
    bot_id: &str,
    daemon_port: u16,
) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(program);
    for arg in args {
        cmd.arg(arg);
    }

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
/// with hydrated `PATH` and Flock environment variables, scoped to the Bot's isolated Git worktree.
pub fn build_std_command(
    program: &str,
    args: &[String],
    workdir: &Path,
    _mode: SandboxMode,
    bot_id: &str,
    daemon_port: u16,
) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn builds_clean_worktree_command_without_outer_os_sandbox() {
        let wd = PathBuf::from("/tmp");
        let cmd = build_std_command(
            "echo",
            &["hello".to_string()],
            &wd,
            SandboxMode::Standard,
            "bot-1",
            17420,
        );
        assert_eq!(cmd.get_program(), "echo");
        assert_eq!(cmd.get_current_dir(), Some(wd.as_path()));
    }
}
