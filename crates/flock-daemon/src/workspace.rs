use std::path::{Path, PathBuf};
use std::process::Command;
use tracing::{info, warn};

use crate::protocol::{BotDiffSummary, DiffFileStat, MergeResult};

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
    if !is_git_repo(repo_path) {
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

/// Cleans up a previously created invisible git worktree and optional temporary branch.
pub fn cleanup_workspace(repo_path: &Path, workdir: &Path, branch: Option<&str>, is_worktree: bool) {
    if !is_worktree {
        return;
    }
    let _ = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["worktree", "remove", "--force"])
        .arg(workdir)
        .output();

    if let Some(br) = branch {
        let _ = Command::new("git")
            .arg("-C")
            .arg(repo_path)
            .args(["branch", "-D", br])
            .output();
    }
}

/// Computes a compact diff summary (file stats + bounded unified diff) for a Bot's workspace,
/// including both committed changes on its branch and uncommitted/untracked files.
pub fn get_diff_summary(
    bot_id: &str,
    repo_path: &Path,
    workdir: &Path,
    branch: Option<&str>,
) -> BotDiffSummary {
    if !is_git_repo(workdir) {
        return BotDiffSummary {
            bot_id: bot_id.to_string(),
            branch: branch.map(String::from),
            files: vec![],
            unified_diff: String::new(),
            has_changes: false,
        };
    }

    let base_ref = detect_default_branch(repo_path).unwrap_or_else(|| "HEAD".to_string());
    let mut files = Vec::new();

    // 1. Committed + working tree diff against base_ref
    let numstat = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["diff", "--numstat", &base_ref])
        .output();

    if let Ok(out) = numstat {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                let parts: Vec<&str> = line.split('\t').collect();
                if parts.len() >= 3 {
                    let additions = parts[0].parse::<usize>().unwrap_or(0);
                    let deletions = parts[1].parse::<usize>().unwrap_or(0);
                    let path = parts[2].to_string();
                    files.push(DiffFileStat {
                        path,
                        status: "modified".into(),
                        additions,
                        deletions,
                    });
                }
            }
        }
    }

    // 2. Untracked new files
    let untracked = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["ls-files", "--others", "--exclude-standard"])
        .output();

    if let Ok(out) = untracked {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
                if !files.iter().any(|f| f.path == line) {
                    let line_count = std::fs::read_to_string(workdir.join(line))
                        .map(|c| c.lines().count())
                        .unwrap_or(0);
                    files.push(DiffFileStat {
                        path: line.to_string(),
                        status: "added".into(),
                        additions: line_count,
                        deletions: 0,
                    });
                }
            }
        }
    }

    // 3. Bounded unified diff (capped at 40KB for crisp UI rendering)
    let diff_out = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["diff", &base_ref])
        .output();

    let mut unified_diff = diff_out
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();

    if unified_diff.len() > 40_000 {
        unified_diff.truncate(40_000);
        unified_diff.push_str("\n... (diff truncated for preview)\n");
    }

    let has_changes = !files.is_empty() || !unified_diff.trim().is_empty();

    BotDiffSummary {
        bot_id: bot_id.to_string(),
        branch: branch.map(String::from),
        files,
        unified_diff,
        has_changes,
    }
}

/// Commits any pending worktree edits on the Bot's branch and merges it back into the repo's
/// primary branch using `--no-ff`. Cleans up the invisible worktree on success.
pub fn merge_worktree_to_main(
    bot_id: &str,
    bot_name: &str,
    repo_path: &Path,
    workdir: &Path,
    branch: Option<&str>,
    is_worktree: bool,
) -> MergeResult {
    let target_branch = detect_default_branch(repo_path).unwrap_or_else(|| "main".to_string());

    let Some(bot_branch) = branch else {
        return MergeResult {
            bot_id: bot_id.to_string(),
            merged: false,
            target_branch,
            commit_message: None,
            message: "Bot is not running on an isolated git worktree branch.".into(),
        };
    };

    // 1. Auto-stage & commit any uncommitted changes inside the Bot's worktree
    let status_out = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["status", "--porcelain"])
        .output();

    let has_dirty = status_out
        .ok()
        .map(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty())
        .unwrap_or(false);

    let commit_msg = format!("flock({bot_name}): apply bot changes");
    if has_dirty {
        let _ = Command::new("git")
            .arg("-C")
            .arg(workdir)
            .args(["add", "-A"])
            .output();

        let commit = Command::new("git")
            .arg("-C")
            .arg(workdir)
            .args(["commit", "-m", &commit_msg])
            .output();

        match commit {
            Ok(out) if !out.status.success() => {
                let err = String::from_utf8_lossy(&out.stderr).to_string();
                return MergeResult {
                    bot_id: bot_id.to_string(),
                    merged: false,
                    target_branch,
                    commit_message: None,
                    message: format!("Failed to commit worktree changes: {err}"),
                };
            }
            Err(err) => {
                return MergeResult {
                    bot_id: bot_id.to_string(),
                    merged: false,
                    target_branch,
                    commit_message: None,
                    message: format!("Git commit error: {err}"),
                };
            }
            _ => {}
        }
    }

    // 2. Merge bot branch into the main repository
    let merge = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["merge", "--no-ff", bot_branch, "-m", &format!("Merge {bot_branch} ({bot_name})")])
        .output();

    match merge {
        Ok(out) if out.status.success() => {
            cleanup_workspace(repo_path, workdir, Some(bot_branch), is_worktree);
            MergeResult {
                bot_id: bot_id.to_string(),
                merged: true,
                target_branch: target_branch.clone(),
                commit_message: Some(commit_msg),
                message: format!("Merged `{bot_branch}` into `{target_branch}` and cleaned up workspace."),
            }
        }
        Ok(out) => {
            // Abort partial merge conflict so the main repo stays clean
            let _ = Command::new("git")
                .arg("-C")
                .arg(repo_path)
                .args(["merge", "--abort"])
                .output();
            let stderr = String::from_utf8_lossy(&out.stderr).to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).to_string();
            MergeResult {
                bot_id: bot_id.to_string(),
                merged: false,
                target_branch,
                commit_message: None,
                message: format!("Merge conflict or error (aborted cleanly): {stderr} {stdout}").trim().to_string(),
            }
        }
        Err(err) => MergeResult {
            bot_id: bot_id.to_string(),
            merged: false,
            target_branch,
            commit_message: None,
            message: format!("Failed to invoke git merge: {err}"),
        },
    }
}

/// Commits any pending worktree edits, pushes the Bot's branch to `origin`, and opens a GitHub
/// Pull Request via `gh pr create`.
#[allow(clippy::too_many_arguments)]
pub fn create_pull_request(
    bot_id: &str,
    bot_name: &str,
    goal: &str,
    repo_path: &Path,
    workdir: &Path,
    branch: Option<&str>,
    title: Option<&str>,
    body: Option<&str>,
    draft: bool,
) -> crate::protocol::PrResult {
    let Some(bot_branch) = branch else {
        return crate::protocol::PrResult {
            bot_id: bot_id.to_string(),
            created: false,
            url: None,
            branch: None,
            message: "Bot is not running on an isolated git worktree branch.".into(),
        };
    };

    // 1. Auto-stage & commit any dirty changes in the worktree
    let status_out = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["status", "--porcelain"])
        .output();

    let has_dirty = status_out
        .ok()
        .map(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty())
        .unwrap_or(false);

    if has_dirty {
        let _ = Command::new("git")
            .arg("-C")
            .arg(workdir)
            .args(["add", "-A"])
            .output();
        let commit_msg = format!("flock({bot_name}): {goal}");
        let commit = Command::new("git")
            .arg("-C")
            .arg(workdir)
            .args(["commit", "-m", &commit_msg])
            .output();
        if let Ok(out) = commit {
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr);
                return crate::protocol::PrResult {
                    bot_id: bot_id.to_string(),
                    created: false,
                    url: None,
                    branch: Some(bot_branch.to_string()),
                    message: format!("Failed to commit worktree changes: {err}").trim().into(),
                };
            }
        }
    }

    // 2. Push branch to origin
    let push = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["push", "-u", "origin", bot_branch])
        .output();

    match push {
        Ok(out) if !out.status.success() => {
            let err = String::from_utf8_lossy(&out.stderr);
            return crate::protocol::PrResult {
                bot_id: bot_id.to_string(),
                created: false,
                url: None,
                branch: Some(bot_branch.to_string()),
                message: format!("Failed to push `{bot_branch}` to origin: {err}").trim().into(),
            };
        }
        Err(err) => {
            return crate::protocol::PrResult {
                bot_id: bot_id.to_string(),
                created: false,
                url: None,
                branch: Some(bot_branch.to_string()),
                message: format!("Git push error: {err}"),
            };
        }
        _ => {}
    }

    // 3. Build PR title & body from Bot goal + diff stats
    let diff = get_diff_summary(bot_id, repo_path, workdir, Some(bot_branch));
    let pr_title = title
        .filter(|t| !t.trim().is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("[Flock] {bot_name}: {}", goal.chars().take(68).collect::<String>()));

    let pr_body = body
        .filter(|b| !b.trim().is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            let file_lines = if diff.files.is_empty() {
                "- (see branch commits)".to_string()
            } else {
                diff.files
                    .iter()
                    .take(25)
                    .map(|f| format!("- `{}` (+{} / -{})", f.path, f.additions, f.deletions))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            format!(
                "## Goal\n{goal}\n\n## Changed Files\n{file_lines}\n\n---\n*Opened automatically by Flock Bot `{bot_name}` on branch `{bot_branch}`.*"
            )
        });

    let mut gh_cmd = Command::new("gh");
    gh_cmd
        .current_dir(workdir)
        .args(["pr", "create", "--title", &pr_title, "--body", &pr_body]);
    if draft {
        gh_cmd.arg("--draft");
    }

    match gh_cmd.output() {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let url = stdout
                .lines()
                .rev()
                .find(|l| l.starts_with("http://") || l.starts_with("https://"))
                .map(String::from);
            crate::protocol::PrResult {
                bot_id: bot_id.to_string(),
                created: true,
                url: url.clone(),
                branch: Some(bot_branch.to_string()),
                message: url
                    .as_deref()
                    .map(|u| format!("Pull Request created: {u}"))
                    .unwrap_or_else(|| format!("Pull Request created for `{bot_branch}`.")),
            }
        }
        Ok(out) => {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            crate::protocol::PrResult {
                bot_id: bot_id.to_string(),
                created: false,
                url: None,
                branch: Some(bot_branch.to_string()),
                message: format!("`gh pr create` failed: {err} {stdout}").trim().into(),
            }
        }
        Err(err) => crate::protocol::PrResult {
            bot_id: bot_id.to_string(),
            created: false,
            url: None,
            branch: Some(bot_branch.to_string()),
            message: format!("Could not invoke `gh` CLI (is GitHub CLI installed?): {err}"),
        },
    }
}

fn is_git_repo(path: &Path) -> bool {
    Command::new("git")
        .arg("-C")
        .arg(path)
        .args(["rev-parse", "--is-inside-work-tree"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn detect_default_branch(repo_path: &Path) -> Option<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .ok()?;
    if out.status.success() {
        let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !name.is_empty() && name != "HEAD" {
            return Some(name);
        }
    }
    None
}

/// Inspects a workspace path (or daemon cwd if omitted) and returns its folder name and active Git branch.
pub fn inspect_workspace_git_info(raw_path: Option<&str>) -> crate::protocol::WorkspaceGitInfo {
    let target = raw_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

    let canonical = std::fs::canonicalize(&target).unwrap_or(target);
    let folder_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .map(ToString::to_string)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| canonical.display().to_string());

    let git_repo = canonical.is_dir() && is_git_repo(&canonical);
    let branch = if git_repo {
        Command::new("git")
            .arg("-C")
            .arg(&canonical)
            .args(["rev-parse", "--abbrev-ref", "HEAD"])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
    } else {
        None
    };

    crate::protocol::WorkspaceGitInfo {
        path: canonical.display().to_string(),
        folder_name,
        is_git_repo: git_repo,
        branch,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provisions_diffs_and_merges_isolated_worktree() {
        let tmp = std::env::temp_dir().join(format!("flock-wt-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();

        // Init repo with an initial commit
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["init", "-b", "main"]).status().unwrap().success());
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["config", "user.email", "test@flock.dev"]).status().unwrap().success());
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["config", "user.name", "Flock Test"]).status().unwrap().success());
        std::fs::write(tmp.join("README.md"), "hello\n").unwrap();
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["add", "."]).status().unwrap().success());
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["commit", "-m", "init"]).status().unwrap().success());

        // Inspect workspace git info on git repo
        let info = inspect_workspace_git_info(tmp.to_str());
        assert!(info.is_git_repo);
        assert_eq!(info.branch.as_deref(), Some("main"));

        // Provision worktree for a bot
        let ws = provision_workspace(&tmp, "12345678-test");
        assert!(ws.is_worktree);
        assert!(ws.branch.is_some());

        // Bot writes a new file inside its isolated worktree
        std::fs::write(ws.workdir.join("feature.txt"), "line1\nline2\n").unwrap();

        let diff = get_diff_summary("12345678", &tmp, &ws.workdir, ws.branch.as_deref());
        assert!(diff.has_changes);
        assert!(diff.files.iter().any(|f| f.path == "feature.txt" && f.status == "added"));

        // Merge back to main
        let res = merge_worktree_to_main(
            "12345678",
            "Bot-1",
            &tmp,
            &ws.workdir,
            ws.branch.as_deref(),
            ws.is_worktree,
        );
        assert!(res.merged, "Merge failed: {}", res.message);
        assert!(tmp.join("feature.txt").exists());
        assert!(!ws.workdir.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn inspects_non_git_folder_cleanly() {
        let tmp = std::env::temp_dir().join(format!("flock-nongit-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let info = inspect_workspace_git_info(tmp.to_str());
        assert!(!info.is_git_repo);
        assert_eq!(info.branch, None);
        assert!(info.folder_name.starts_with("flock-nongit-"));
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
