use super::*;

impl BotManager {
    pub async fn list_bot_branches(&self, bot_id: &str) -> Result<Vec<String>, String> {
        let workdir = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            PathBuf::from(&entry.state.workdir)
        };
        tokio::task::spawn_blocking(move || crate::workspace::list_git_branches(&workdir))
            .await
            .map_err(|e| e.to_string())?
    }

    pub async fn checkout_bot_branch(
        &self,
        bot_id: &str,
        branch: String,
        create: bool,
    ) -> Result<BotState, String> {
        let workdir = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            PathBuf::from(&entry.state.workdir)
        };

        let new_branch = tokio::task::spawn_blocking(move || {
            crate::workspace::checkout_git_branch(&workdir, &branch, create)
        })
        .await
        .map_err(|e| e.to_string())??;

        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            let now = Utc::now();
            entry.state.branch = Some(new_branch.clone());
            entry.state.updated_at = now;
            let step = BotTimelineStep {
                id: Uuid::new_v4().to_string(),
                kind: "system".into(),
                text: format!("Switched Git branch to `{new_branch}`"),
                attachments: vec![],
                reply_to: None,
                timestamp: now,
            };
            entry.state.steps.push(step.clone());
            let snap = entry.state.clone();
            let _ = self.storage.upsert_bot(&snap);
            let _ = self.storage.insert_step(bot_id, &step);
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snap.clone() });
            snap
        };

        let _ = self.get_diff(bot_id).await;
        Ok(self.get_bot(bot_id).await.unwrap_or(snapshot))
    }

    pub async fn get_diff(&self, bot_id: &str) -> Result<BotDiffSummary, String> {
        let (repo_path, workdir, branch) = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            (
                PathBuf::from(&entry.state.repo_path),
                PathBuf::from(&entry.state.workdir),
                entry.state.branch.clone(),
            )
        };

        let summary = get_diff_summary(bot_id, &repo_path, &workdir, branch.as_deref());
        self.apply_diff_stats(bot_id, &summary).await;
        Ok(summary)
    }

    async fn apply_diff_stats(&self, bot_id: &str, diff: &BotDiffSummary) {
        let additions: usize = diff.files.iter().map(|f| f.additions).sum();
        let deletions: usize = diff.files.iter().map(|f| f.deletions).sum();
        let files = diff.files.len();
        let mut map = self.bots.write().await;
        if let Some(entry) = map.get_mut(bot_id) {
            if entry.state.diff_files != files
                || entry.state.diff_additions != additions
                || entry.state.diff_deletions != deletions
            {
                entry.state.diff_files = files;
                entry.state.diff_additions = additions;
                entry.state.diff_deletions = deletions;
                let _ = self.events.send(ServerEvent::BotUpdated {
                    bot: entry.state.clone(),
                });
            }
        }
    }

    /// Formats an inline code review comment on a specific diff line and dispatches it to the Bot.
    pub async fn send_diff_comment(
        &self,
        bot_id: &str,
        req: DiffCommentRequest,
    ) -> Result<(), String> {
        if let GuardDecision::Block { reason } = evaluate_command(&req.comment) {
            return Err(reason);
        }

        let writer = self.ensure_pty_writer(bot_id).await?;
        let prompt = format!(
            "[CODE REVIEW COMMENT ON DIFF]\n\
             - File: `{}` (line {})\n\
             - Target Line: `{}`\n\
             - Reviewer Instruction: {}\n\
             Please apply this exact code review change and verify.",
            req.file_path.trim(),
            req.line_number,
            req.line_content.trim(),
            req.comment.trim()
        );

        let step_text = format!(
            "Diff comment on `{}:{}`: {}",
            req.file_path.trim(),
            req.line_number,
            req.comment.trim()
        );

        self.push_step(
            bot_id,
            "annotation",
            step_text,
            Some(BotStatus::Coding),
            Some(format!(
                "Applying diff review on `{}`: {}",
                req.file_path.trim(),
                truncate(&req.comment, 44)
            )),
        )
        .await;

        if let Some(writer) = writer {
            if let Ok(mut guard) = writer.lock() {
                let _ = writeln!(guard, "{prompt}");
                let _ = guard.flush();
            }
        } else {
            self.spawn_simulated_visual_fix(
                bot_id.to_string(),
                req.comment,
                Some(format!("{}:{}", req.file_path, req.line_number)),
            );
        }

        Ok(())
    }

    pub async fn merge_bot(&self, bot_id: &str) -> Result<MergeResult, String> {
        let (name, repo_path, workdir, branch, is_worktree) = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            (
                entry.state.name.clone(),
                PathBuf::from(&entry.state.repo_path),
                PathBuf::from(&entry.state.workdir),
                entry.state.branch.clone(),
                entry.state.is_worktree,
            )
        };

        let result = merge_worktree_to_main(
            bot_id,
            &name,
            &repo_path,
            &workdir,
            branch.as_deref(),
            is_worktree,
        );

        let status = if result.merged {
            BotStatus::Done
        } else {
            BotStatus::NeedsInput
        };
        self.push_step(
            bot_id,
            "system",
            result.message.clone(),
            Some(status),
            Some(result.message.clone()),
        )
        .await;

        Ok(result)
    }

    /// Commits pending edits, pushes the Bot's branch, and opens a GitHub Pull Request via `gh`.
    pub async fn create_pr(&self, bot_id: &str, req: CreatePrRequest) -> Result<PrResult, String> {
        let (name, goal, repo_path, workdir, branch) = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            (
                entry.state.name.clone(),
                entry.state.goal.clone(),
                PathBuf::from(&entry.state.repo_path),
                PathBuf::from(&entry.state.workdir),
                entry.state.branch.clone(),
            )
        };

        let bot_id_owned = bot_id.to_string();
        let result = tokio::task::spawn_blocking(move || {
            create_pull_request(
                &bot_id_owned,
                &name,
                &goal,
                &repo_path,
                &workdir,
                branch.as_deref(),
                req.title.as_deref(),
                req.body.as_deref(),
                req.draft,
            )
        })
        .await
        .map_err(|e| format!("PR task failed: {e}"))?;

        self.push_step(
            bot_id,
            "system",
            result.message.clone(),
            None,
            Some(result.message.clone()),
        )
        .await;

        Ok(result)
    }

    /// Runs `.flock.json` verify hooks in the Bot's worktree and optionally feeds failures back
    /// to the Bot for automatic self-healing.
    pub async fn verify_bot(&self, bot_id: &str, auto_fix: bool) -> Result<HookRunResult, String> {
        let (repo_path, workdir) = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            (
                PathBuf::from(&entry.state.repo_path),
                PathBuf::from(&entry.state.workdir),
            )
        };

        let result = tokio::task::spawn_blocking(move || run_verify_hooks(&repo_path, &workdir))
            .await
            .map_err(|e| format!("Verify hook task failed: {e}"))?;

        if !result.ran {
            return Ok(result);
        }

        if result.passed {
            self.push_step(
                bot_id,
                "system",
                format!("Verify hooks passed ({})", result.commands.join(", ")),
                Some(BotStatus::Done),
                Some("Verification passed — ready for review".into()),
            )
            .await;
        } else {
            let err_summary = truncate(&result.output, 160);
            self.push_step(
                bot_id,
                "system",
                format!(
                    "Verify hooks failed ({}): {err_summary}",
                    result.commands.join(", ")
                ),
                Some(if auto_fix {
                    BotStatus::Coding
                } else {
                    BotStatus::Error
                }),
                Some(if auto_fix {
                    "Verify failed — feeding errors back to Bot to self-heal…".into()
                } else {
                    format!("Verify failed: {err_summary}")
                }),
            )
            .await;

            if auto_fix {
                let writer = self.ensure_pty_writer(bot_id).await?;
                let fix_prompt = format!(
                    "[VERIFY HOOK FAILED — PLEASE FIX]\nCommands: {}\n\nOutput:\n{}\n\nPlease fix these errors and ensure all verify checks pass.",
                    result.commands.join(" && "),
                    result.output
                );
                if let Some(writer) = writer {
                    if let Ok(mut guard) = writer.lock() {
                        let _ = writeln!(guard, "{fix_prompt}");
                        let _ = guard.flush();
                    }
                } else {
                    self.spawn_simulated_turn(bot_id.to_string(), "Fix verify hook errors".into());
                }
            }
        }

        Ok(result)
    }

}
