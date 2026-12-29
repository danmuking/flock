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
    let date = chrono::Utc::now().format("%Y-%m-%d");
    let branch_name = format!("flock/{date}-bot-{short_id}");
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

/// Ensures `.flock/` is excluded from `git status` via the worktree/repo's local `info/exclude`
/// so uploaded image attachments never pollute the user's diff.
fn ensure_flock_git_excluded(workdir: &Path) {
    if !is_git_repo(workdir) {
        return;
    }
    let Ok(out) = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["rev-parse", "--git-path", "info/exclude"])
        .output()
    else {
        return;
    };
    if !out.status.success() {
        return;
    }
    let rel = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if rel.is_empty() {
        return;
    }
    let exclude_path = if Path::new(&rel).is_absolute() {
        PathBuf::from(rel)
    } else {
        workdir.join(rel)
    };
    if let Some(parent) = exclude_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let existing = std::fs::read_to_string(&exclude_path).unwrap_or_default();
    if !existing.lines().any(|l| l.trim() == ".flock/" || l.trim() == ".flock") {
        let mut next = existing;
        if !next.is_empty() && !next.ends_with('\n') {
            next.push('\n');
        }
        next.push_str(".flock/\n");
        let _ = std::fs::write(&exclude_path, next);
    }
}

/// Takes a non-destructive Git tree+commit snapshot of `workdir` (capturing tracked AND
/// untracked files without modifying the user's real Git index or working tree).
pub fn create_git_checkpoint(
    workdir: &Path,
    checkpoint_id: &str,
    label: &str,
) -> Result<String, String> {
    if !is_git_repo(workdir) {
        return Err("Workspace is not a Git repository".into());
    }
    ensure_flock_git_excluded(workdir);

    let tmp_index = std::env::temp_dir().join(format!(
        "flock-ckpt-idx-{}.tmp",
        uuid::Uuid::new_v4()
    ));
    let _ = std::fs::remove_file(&tmp_index);

    let add_out = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .env("GIT_INDEX_FILE", &tmp_index)
        .args(["add", "-A"])
        .output()
        .map_err(|e| format!("git add failed: {e}"))?;
    if !add_out.status.success() {
        let _ = std::fs::remove_file(&tmp_index);
        return Err(format!(
            "git add failed: {}",
            String::from_utf8_lossy(&add_out.stderr).trim()
        ));
    }

    let tree_out = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .env("GIT_INDEX_FILE", &tmp_index)
        .args(["write-tree"])
        .output()
        .map_err(|e| format!("git write-tree failed: {e}"))?;
    let _ = std::fs::remove_file(&tmp_index);
    if !tree_out.status.success() {
        return Err(format!(
            "git write-tree failed: {}",
            String::from_utf8_lossy(&tree_out.stderr).trim()
        ));
    }
    let tree_sha = String::from_utf8_lossy(&tree_out.stdout).trim().to_string();

    let head_sha = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["rev-parse", "--verify", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());

    let mut commit_cmd = Command::new("git");
    commit_cmd
        .arg("-C")
        .arg(workdir)
        .env("GIT_AUTHOR_NAME", "Flock Checkpoint")
        .env("GIT_AUTHOR_EMAIL", "checkpoint@flock.local")
        .env("GIT_COMMITTER_NAME", "Flock Checkpoint")
        .env("GIT_COMMITTER_EMAIL", "checkpoint@flock.local")
        .args(["commit-tree", &tree_sha]);
    if let Some(parent) = &head_sha {
        commit_cmd.args(["-p", parent]);
    }
    commit_cmd.args(["-m", &format!("flock checkpoint: {label}")]);

    let commit_out = commit_cmd
        .output()
        .map_err(|e| format!("git commit-tree failed: {e}"))?;
    if !commit_out.status.success() {
        return Err(format!(
            "git commit-tree failed: {}",
            String::from_utf8_lossy(&commit_out.stderr).trim()
        ));
    }
    let commit_sha = String::from_utf8_lossy(&commit_out.stdout)
        .trim()
        .to_string();

    // Pin ref so git gc does not prune the snapshot
    let safe_id: String = checkpoint_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let _ = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args([
            "update-ref",
            &format!("refs/flock/checkpoints/{safe_id}"),
            &commit_sha,
        ])
        .output();

    Ok(commit_sha)
}

/// Restores `workdir` to the exact tracked + untracked file state captured by `commit_sha`,
/// while preserving `.flock/` attachments.
pub fn restore_git_checkpoint(workdir: &Path, commit_sha: &str) -> Result<(), String> {
    if !is_git_repo(workdir) {
        return Err("Workspace is not a Git repository".into());
    }
    let rt = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["read-tree", "--reset", "-u", commit_sha])
        .output()
        .map_err(|e| format!("git read-tree failed: {e}"))?;
    if !rt.status.success() {
        return Err(format!(
            "git read-tree failed: {}",
            String::from_utf8_lossy(&rt.stderr).trim()
        ));
    }

    // Remove untracked files created after the checkpoint, keeping `.flock/` intact
    let clean = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["clean", "-fd", "-e", ".flock"])
        .output()
        .map_err(|e| format!("git clean failed: {e}"))?;
    if !clean.status.success() {
        return Err(format!(
            "git clean failed: {}",
            String::from_utf8_lossy(&clean.stderr).trim()
        ));
    }
    Ok(())
}

/// Saves an uploaded image attachment into `<workdir>/.flock/attachments/` and excludes `.flock/`
/// from `git status` so the Bot's diff remains clean.
pub fn save_bot_attachment(
    workdir: &Path,
    filename: &str,
    mime_type: &str,
    bytes: &[u8],
) -> Result<crate::protocol::UploadAttachmentResponse, String> {
    const MAX_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
    if bytes.is_empty() {
        return Err("Attachment is empty".into());
    }
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err("Attachment exceeds 10 MB limit".into());
    }

    ensure_flock_git_excluded(workdir);

    let dir = workdir.join(".flock").join("attachments");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create attachments directory: {e}"))?;

    let id = uuid::Uuid::new_v4().to_string();
    let safe_name: String = filename
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let final_name = if safe_name.trim_matches('_').is_empty() {
        format!("image-{}.png", &id[..8])
    } else {
        format!("{}-{safe_name}", &id[..8])
    };
    let target = dir.join(&final_name);
    std::fs::write(&target, bytes).map_err(|e| format!("Failed to save attachment: {e}"))?;

    Ok(crate::protocol::UploadAttachmentResponse {
        id,
        filename: filename.to_string(),
        mime_type: mime_type.to_string(),
        path: target.to_string_lossy().to_string(),
        rel_path: format!(".flock/attachments/{final_name}"),
        size_bytes: bytes.len(),
    })
}

/// Lists all local Git branches in `workdir` ordered by most recent commit date.
pub fn list_git_branches(workdir: &Path) -> Result<Vec<String>, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args([
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:short)",
            "refs/heads",
        ])
        .output()
        .map_err(|e| format!("Failed to list git branches: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "Not a Git repository".into()
        } else {
            err
        });
    }

    let mut branches: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();

    // Include current branch if unborn/HEAD not in for-each-ref yet
    if let Ok(head_out) = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .output()
    {
        if head_out.status.success() {
            let cur = String::from_utf8_lossy(&head_out.stdout).trim().to_string();
            if !cur.is_empty() && cur != "HEAD" && !branches.contains(&cur) {
                branches.insert(0, cur);
            }
        }
    }

    Ok(branches)
}

/// Safely switches `workdir` to an existing (or newly created when `create == true`) Git branch.
/// Refuses to switch if there are uncommitted changes so work is never lost.
pub fn checkout_git_branch(workdir: &Path, branch: &str, create: bool) -> Result<String, String> {
    let clean = branch.trim();
    if clean.is_empty()
        || clean.starts_with('-')
        || clean.contains("..")
        || clean.chars().any(char::is_whitespace)
    {
        return Err(format!("Invalid Git branch name: `{branch}`"));
    }

    ensure_flock_git_excluded(workdir);
    let status_out = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["status", "--porcelain"])
        .output()
        .map_err(|e| format!("Failed to check git status: {e}"))?;
    if !status_out.status.success() {
        return Err("Target directory is not a Git repository".into());
    }
    if !String::from_utf8_lossy(&status_out.stdout).trim().is_empty() {
        return Err(
            "Working tree has uncommitted changes — commit, stash, or rewind before switching branches."
                .into(),
        );
    }

    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(workdir).arg("checkout");
    if create {
        cmd.arg("-b");
    }
    cmd.arg(clean);

    let out = cmd
        .output()
        .map_err(|e| format!("Failed to run git checkout: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Failed to switch to branch `{clean}`")
        } else {
            stderr
        });
    }

    let head = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| clean.to_string());

    Ok(head)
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
        let expected_branch = format!(
            "flock/{}-bot-12345678",
            chrono::Utc::now().format("%Y-%m-%d")
        );
        assert_eq!(ws.branch.as_deref(), Some(expected_branch.as_str()));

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

    #[test]
    fn checkpoint_snapshots_and_restores_tracked_and_untracked_files_and_keeps_attachments_excluded() {
        let tmp = std::env::temp_dir().join(format!("flock-ckpt-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["init", "-b", "main"]).status().unwrap().success());
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["config", "user.email", "test@flock.dev"]).status().unwrap().success());
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["config", "user.name", "Flock Test"]).status().unwrap().success());
        std::fs::write(tmp.join("app.txt"), "v1\n").unwrap();
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["add", "."]).status().unwrap().success());
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["commit", "-m", "init"]).status().unwrap().success());

        // Save an image attachment and verify git status stays clean
        let att = save_bot_attachment(&tmp, "mockup.png", "image/png", &[0x89, 0x50, 0x4E, 0x47]).unwrap();
        assert!(Path::new(&att.path).exists());
        let st_out = Command::new("git").arg("-C").arg(&tmp).args(["status", "--porcelain"]).output().unwrap();
        assert!(String::from_utf8_lossy(&st_out.stdout).trim().is_empty());

        // Create checkpoint at v1 + an untracked note
        std::fs::write(tmp.join("keep.txt"), "before\n").unwrap();
        let sha = create_git_checkpoint(&tmp, "ckpt-1", "before refactor").unwrap();

        // Mutate tracked file and add a new untracked file
        std::fs::write(tmp.join("app.txt"), "v2 broken\n").unwrap();
        std::fs::write(tmp.join("extra.txt"), "should vanish\n").unwrap();

        // Rewind to ckpt-1
        restore_git_checkpoint(&tmp, &sha).unwrap();
        assert_eq!(std::fs::read_to_string(tmp.join("app.txt")).unwrap(), "v1\n");
        assert_eq!(std::fs::read_to_string(tmp.join("keep.txt")).unwrap(), "before\n");
        assert!(!tmp.join("extra.txt").exists());
        // Attachment under .flock/ must survive rewind
        assert!(Path::new(&att.path).exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn lists_and_switches_git_branches_safely() {
        let tmp = std::env::temp_dir().join(format!("flock-branch-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["init", "-b", "main"]).status().unwrap().success());
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["config", "user.email", "test@flock.dev"]).status().unwrap().success());
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["config", "user.name", "Flock Test"]).status().unwrap().success());
        std::fs::write(tmp.join("a.txt"), "1\n").unwrap();
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["add", "."]).status().unwrap().success());
        assert!(Command::new("git").arg("-C").arg(&tmp).args(["commit", "-m", "init"]).status().unwrap().success());

        let created = checkout_git_branch(&tmp, "feat/ui", true).unwrap();
        assert_eq!(created, "feat/ui");

        let branches = list_git_branches(&tmp).unwrap();
        assert!(branches.contains(&"main".to_string()));
        assert!(branches.contains(&"feat/ui".to_string()));

        // Dirty tree is safely rejected
        std::fs::write(tmp.join("a.txt"), "dirty\n").unwrap();
        assert!(checkout_git_branch(&tmp, "main", false).is_err());

        // Clean tree switches back cleanly
        std::fs::write(tmp.join("a.txt"), "1\n").unwrap();
        let back = checkout_git_branch(&tmp, "main", false).unwrap();
        assert_eq!(back, "main");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
