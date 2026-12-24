use std::path::{Path, PathBuf};
use std::process::Command;
use tracing::{info, warn};

/// Result of provisioning an invisible isolated workspace for a Bot.
#[derive(Debug, Clone)]
pub struct IsolatedWorkspace {
    pub workdir: PathBuf,
    pub branch: Option<String>,
    pub is_worktree: bool,
}

/// Automatically creates a hidden `.flock/worktrees/<bot_id>` git worktree when `repo_path`
/// is a valid git repository. Falls back cleanly to `repo_path` otherwise so the user
/// never has to manually configure git worktrees.
pub fn provision_workspace(repo_path: &Path, bot_id: &str) -> IsolatedWorkspace {
    let is_git = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["rev-parse", "--is-inside-work-tree"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);

    if !is_git {
        return IsolatedWorkspace {
            workdir: repo_path.to_path_buf(),
            branch: None,
            is_worktree: false,
        };
    }

    let short_id = &bot_id[..bot_id.len().min(8)];
    let branch_name = format!("flock/bot-{short_id}");
    let worktrees_root = repo_path.join(".flock").join("worktrees");
    let worktree_dir = worktrees_root.join(format!("bot-{short_id}"));

    if let Err(err) = std::fs::create_dir_all(&worktrees_root) {
        warn!("Failed to create worktrees dir: {err}");
        return IsolatedWorkspace {
            workdir: repo_path.to_path_buf(),
            branch: None,
            is_worktree: false,
        };
    }

    let status = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["worktree", "add", "-b", &branch_name])
        .arg(&worktree_dir)
        .output();

    match status {
        Ok(out) if out.status.success() => {
            info!(
                "Provisioned invisible worktree at {} on branch {}",
                worktree_dir.display(),
                branch_name
            );
            IsolatedWorkspace {
                workdir: worktree_dir,
                branch: Some(branch_name),
                is_worktree: true,
            }
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            warn!("git worktree add failed ({stderr}); falling back to repo_path");
            IsolatedWorkspace {
                workdir: repo_path.to_path_buf(),
                branch: None,
                is_worktree: false,
            }
        }
        Err(err) => {
            warn!("Failed to spawn git worktree: {err}");
            IsolatedWorkspace {
                workdir: repo_path.to_path_buf(),
                branch: None,
                is_worktree: false,
            }
        }
    }
}

/// Cleans up a previously created invisible git worktree.
pub fn cleanup_workspace(repo_path: &Path, workdir: &Path, is_worktree: bool) {
    if !is_worktree {
        return;
    }
    let _ = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["worktree", "remove", "--force"])
        .arg(workdir)
        .output();
}
