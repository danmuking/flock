use std::path::Path;
use std::process::Command;

use portable_pty::CommandBuilder;
use tracing::info;

use crate::protocol::SandboxMode;

/// Builds a PTY command wrapped with OS-level filesystem write confinement when `SandboxMode::Strict`
/// is enabled and supported by the host OS:
/// - macOS: uses `/usr/bin/sandbox-exec` (Seatbelt) allowing writes only inside `workdir` & `/tmp`.
/// - Linux: uses `bwrap` (bubblewrap) if installed on PATH, mounting `/` read-only and binding `workdir` writable.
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
    cmd.env("FLOCK_BOT_ID", bot_id);
    cmd.env(
        "FLOCK_API_URL",
        format!("http://127.0.0.1:{daemon_port}/api/bots/{bot_id}"),
    );
    cmd.env("FLOCK_MCP_URL", format!("http://127.0.0.1:{daemon_port}/mcp"));
    cmd.env("FLOCK_WORKDIR", workdir.to_string_lossy().to_string());
    cmd
}

fn build_plain_command(program: &str, args: &[String]) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(program);
    for arg in args {
        cmd.arg(arg);
    }
    cmd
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
                "--chdir",
                &wd,
                "--die-with-parent",
                "--",
                program,
            ]);
            for arg in args {
                cmd.arg(arg);
            }
            info!("Wrapped `{program}` with Linux bubblewrap sandbox");
            return Some(cmd);
        }
    }

    None
}

/// Generates a minimal macOS Seatbelt profile that permits reading standard system paths
/// and network access (for LLM APIs), while restricting file writes strictly to `workdir` and `/tmp`.
#[allow(dead_code)]
pub fn generate_macos_seatbelt_profile(workdir: &Path) -> String {
    let escaped = workdir
        .to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    format!(
        "(version 1)\n\
         (allow default)\n\
         (deny file-write* (subpath \"/\"))\n\
         (allow file-write* (subpath \"{escaped}\"))\n\
         (allow file-write* (subpath \"/tmp\"))\n\
         (allow file-write* (subpath \"/private/tmp\"))\n\
         (allow file-write* (subpath \"/dev/null\"))\n\
         (allow file-write* (subpath \"/dev/tty\"))\n"
    )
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
    use std::path::PathBuf;

    #[test]
    fn generates_seatbelt_profile_confining_writes_to_workdir() {
        let profile = generate_macos_seatbelt_profile(&PathBuf::from("/Users/dev/project/.flock/bot-1"));
        assert!(profile.contains("(deny file-write* (subpath \"/\"))"));
        assert!(profile.contains("(allow file-write* (subpath \"/Users/dev/project/.flock/bot-1\"))"));
    }
}
