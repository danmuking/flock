use super::*;

impl Storage {
    pub fn upsert_bot(&self, bot: &BotState) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let sandbox_str = match bot.sandbox_mode {
            SandboxMode::AutoApprove => "auto_approve",
            SandboxMode::Standard => "standard",
        };
        let deps_json = serde_json::to_string(&bot.depends_on).unwrap_or_else(|_| "[]".into());
        let model_config_json =
            serde_json::to_string(&bot.model_config_values).unwrap_or_else(|_| "{}".into());
        let queued_prompts_json =
            serde_json::to_string(&bot.queued_prompts).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "
            INSERT INTO bots (
                id, name, goal, runtime, model, sandbox_mode, coordinator_mode, status, summary,
                parent_bot_id, depends_on_json,
                repo_path, workdir, branch, is_worktree, preview_url, created_at, updated_at,
                context_window_override, reasoning_effort, model_config_json, queued_prompts_json
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                goal = excluded.goal,
                runtime = excluded.runtime,
                model = excluded.model,
                sandbox_mode = excluded.sandbox_mode,
                coordinator_mode = excluded.coordinator_mode,
                status = excluded.status,
                summary = excluded.summary,
                parent_bot_id = excluded.parent_bot_id,
                depends_on_json = excluded.depends_on_json,
                repo_path = excluded.repo_path,
                workdir = excluded.workdir,
                branch = excluded.branch,
                is_worktree = excluded.is_worktree,
                preview_url = excluded.preview_url,
                updated_at = excluded.updated_at,
                context_window_override = excluded.context_window_override,
                reasoning_effort = excluded.reasoning_effort,
                model_config_json = excluded.model_config_json,
                queued_prompts_json = excluded.queued_prompts_json
            ",
            params![
                bot.id,
                bot.name,
                bot.goal,
                bot.runtime.as_str(),
                bot.model,
                sandbox_str,
                bot.coordinator_mode.as_str(),
                bot.status.as_str(),
                bot.summary,
                bot.parent_bot_id,
                deps_json,
                bot.repo_path,
                bot.workdir,
                bot.branch,
                if bot.is_worktree { 1 } else { 0 },
                bot.preview_url,
                bot.created_at.to_rfc3339(),
                bot.updated_at.to_rfc3339(),
                bot.context_window_override.map(|v| v as i64),
                bot.reasoning_effort.as_str(),
                model_config_json,
                queued_prompts_json,
            ],
        )
        .map_err(|e| format!("Failed to upsert bot: {e}"))?;
        Ok(())
    }

    pub fn insert_step(&self, bot_id: &str, step: &BotTimelineStep) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let att_json = serde_json::to_string(&step.attachments).unwrap_or_else(|_| "[]".into());
        let reply_json = step
            .reply_to
            .as_ref()
            .and_then(|r| serde_json::to_string(r).ok());
        conn.execute(
            "INSERT OR REPLACE INTO bot_steps (id, bot_id, kind, text, attachments_json, reply_to_json, timestamp) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![step.id, bot_id, step.kind, step.text, att_json, reply_json, step.timestamp.to_rfc3339()],
        )
        .map_err(|e| format!("Failed to insert step: {e}"))?;
        Ok(())
    }

    pub fn get_step(&self, bot_id: &str, step_id: &str) -> Result<Option<BotTimelineStep>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, text, COALESCE(attachments_json, '[]'), reply_to_json, timestamp FROM bot_steps WHERE bot_id = ?1 AND id = ?2 LIMIT 1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = stmt
            .query_map(params![bot_id, step_id], |row| {
                let att_json: String = row.get(3)?;
                let reply_json: Option<String> = row.get(4)?;
                let ts: String = row.get(5)?;
                Ok(BotTimelineStep {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    text: row.get(2)?,
                    attachments: serde_json::from_str(&att_json).unwrap_or_default(),
                    reply_to: reply_json.and_then(|s| serde_json::from_str(&s).ok()),
                    timestamp: parse_dt(&ts),
                })
            })
            .map_err(|e| e.to_string())?;
        match rows.next() {
            Some(Ok(step)) => Ok(Some(step)),
            Some(Err(e)) => Err(e.to_string()),
            None => Ok(None),
        }
    }

    pub fn insert_checkpoint(
        &self,
        bot_id: &str,
        ckpt: &crate::protocol::BotCheckpoint,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO bot_checkpoints (id, bot_id, step_id, label, commit_sha, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                ckpt.id,
                bot_id,
                ckpt.step_id,
                ckpt.label,
                ckpt.commit_sha,
                ckpt.created_at.to_rfc3339()
            ],
        )
        .map_err(|e| format!("Failed to insert checkpoint: {e}"))?;
        Ok(())
    }

    pub fn replace_steps_and_checkpoints(
        &self,
        bot_id: &str,
        steps: &[BotTimelineStep],
        checkpoints: &[crate::protocol::BotCheckpoint],
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM bot_steps WHERE bot_id = ?1", params![bot_id])
            .map_err(|e| format!("Failed to clear steps: {e}"))?;
        for step in steps {
            let att_json =
                serde_json::to_string(&step.attachments).unwrap_or_else(|_| "[]".into());
            let reply_json = step
                .reply_to
                .as_ref()
                .and_then(|r| serde_json::to_string(r).ok());
            conn.execute(
                "INSERT INTO bot_steps (id, bot_id, kind, text, attachments_json, reply_to_json, timestamp) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![step.id, bot_id, step.kind, step.text, att_json, reply_json, step.timestamp.to_rfc3339()],
            )
            .map_err(|e| format!("Failed to re-insert step: {e}"))?;
        }
        conn.execute(
            "DELETE FROM bot_checkpoints WHERE bot_id = ?1",
            params![bot_id],
        )
        .map_err(|e| format!("Failed to clear checkpoints: {e}"))?;
        for ckpt in checkpoints {
            conn.execute(
                "INSERT INTO bot_checkpoints (id, bot_id, step_id, label, commit_sha, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    ckpt.id,
                    bot_id,
                    ckpt.step_id,
                    ckpt.label,
                    ckpt.commit_sha,
                    ckpt.created_at.to_rfc3339()
                ],
            )
            .map_err(|e| format!("Failed to re-insert checkpoint: {e}"))?;
        }
        Ok(())
    }

    pub fn insert_annotation(&self, bot_id: &str, ann: &VisualAnnotation) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let errors_json = serde_json::to_string(&ann.console_errors).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "
            INSERT OR REPLACE INTO bot_annotations (
                id, bot_id, rect_x, rect_y, rect_w, rect_h,
                note, url, selector, element_text, screenshot_path, console_errors_json, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
            ",
            params![
                ann.id,
                bot_id,
                ann.rect.x,
                ann.rect.y,
                ann.rect.width,
                ann.rect.height,
                ann.note,
                ann.url,
                ann.selector,
                ann.element_text,
                ann.screenshot_path,
                errors_json,
                ann.created_at.to_rfc3339(),
            ],
        )
        .map_err(|e| format!("Failed to insert annotation: {e}"))?;
        Ok(())
    }

    pub fn delete_bot(&self, bot_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM bots WHERE id = ?1", params![bot_id])
            .map_err(|e| format!("Failed to delete bot: {e}"))?;
        Ok(())
    }

    /// Loads all persisted Bots from SQLite with full steps, checkpoints, and annotations.
    /// Active transient statuses are safely downgraded to `Idle` on cold daemon boot.
    pub fn load_all_bots(&self) -> Result<Vec<BotState>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut bots = load_bot_rows(&conn)?;

        for bot in &mut bots {
            bot.steps = load_steps(&conn, &bot.id)?;
            bot.steps_total = bot.steps.len();
            bot.steps_has_more = false;
            bot.checkpoints = load_checkpoints(&conn, &bot.id)?;
            bot.annotations = load_annotations(&conn, &bot.id)?;
        }

        Ok(bots)
    }

    /// Cold-start fast path: loads all persisted Bots in O(1) bulk SQL queries without
    /// reading any `bot_steps` rows (only per-bot `COUNT(*)`), leaving `bot.steps` empty
    /// and `steps_total` / `steps_has_more` populated for on-demand SQLite pagination.
    pub fn load_all_bots_summary(&self) -> Result<Vec<BotState>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut bots = load_bot_rows(&conn)?;
        if bots.is_empty() {
            return Ok(bots);
        }

        let mut step_counts: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        {
            let mut stmt = conn
                .prepare("SELECT bot_id, COUNT(*) FROM bot_steps GROUP BY bot_id")
                .map_err(|e| format!("Failed to prepare step counts query: {e}"))?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?.max(0) as usize,
                    ))
                })
                .map_err(|e| format!("Failed to query step counts: {e}"))?;
            for r in rows {
                let (bot_id, count) = r.map_err(|e| e.to_string())?;
                step_counts.insert(bot_id, count);
            }
        }

        let mut checkpoints_map: std::collections::HashMap<
            String,
            Vec<crate::protocol::BotCheckpoint>,
        > = std::collections::HashMap::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT bot_id, id, step_id, label, commit_sha, created_at FROM bot_checkpoints ORDER BY created_at ASC",
                )
                .map_err(|e| format!("Failed to prepare bulk checkpoints query: {e}"))?;
            let rows = stmt
                .query_map([], |row| {
                    let bot_id: String = row.get(0)?;
                    let ts: String = row.get(5)?;
                    Ok((
                        bot_id,
                        crate::protocol::BotCheckpoint {
                            id: row.get(1)?,
                            step_id: row.get(2)?,
                            label: row.get(3)?,
                            commit_sha: row.get(4)?,
                            created_at: parse_dt(&ts),
                        },
                    ))
                })
                .map_err(|e| format!("Failed to query bulk checkpoints: {e}"))?;
            for r in rows {
                let (bot_id, ckpt) = r.map_err(|e| e.to_string())?;
                checkpoints_map.entry(bot_id).or_default().push(ckpt);
            }
        }

        let mut annotations_map: std::collections::HashMap<String, Vec<VisualAnnotation>> =
            std::collections::HashMap::new();
        {
            let mut stmt = conn
                .prepare(
                    "
                    SELECT bot_id, id, rect_x, rect_y, rect_w, rect_h, note, url, selector,
                           element_text, screenshot_path, console_errors_json, created_at
                    FROM bot_annotations
                    ORDER BY created_at ASC
                    ",
                )
                .map_err(|e| format!("Failed to prepare bulk annotations query: {e}"))?;
            let rows = stmt
                .query_map([], |row| {
                    let bot_id: String = row.get(0)?;
                    let errors_json: String = row.get(11)?;
                    let ts: String = row.get(12)?;
                    Ok((
                        bot_id,
                        VisualAnnotation {
                            id: row.get(1)?,
                            rect: NormalizedRect {
                                x: row.get(2)?,
                                y: row.get(3)?,
                                width: row.get(4)?,
                                height: row.get(5)?,
                            },
                            note: row.get(6)?,
                            url: row.get(7)?,
                            selector: row.get(8)?,
                            element_text: row.get(9)?,
                            screenshot_path: row.get(10)?,
                            console_errors: serde_json::from_str(&errors_json).unwrap_or_default(),
                            created_at: parse_dt(&ts),
                        },
                    ))
                })
                .map_err(|e| format!("Failed to query bulk annotations: {e}"))?;
            for r in rows {
                let (bot_id, ann) = r.map_err(|e| e.to_string())?;
                annotations_map.entry(bot_id).or_default().push(ann);
            }
        }

        for bot in &mut bots {
            let count = step_counts.get(&bot.id).copied().unwrap_or(0);
            bot.steps = Vec::new();
            bot.steps_total = count;
            bot.steps_has_more = count > 0;
            bot.checkpoints = checkpoints_map.remove(&bot.id).unwrap_or_default();
            bot.annotations = annotations_map.remove(&bot.id).unwrap_or_default();
        }

        Ok(bots)
    }

    /// Loads all timeline steps for a single Bot in chronological order (used for on-demand
    /// hydration before `/compact` or checkpoint rewind).
    pub fn load_all_steps_for_bot(&self, bot_id: &str) -> Result<Vec<BotTimelineStep>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        load_steps(&conn, bot_id)
    }

    /// Loads a wire-safe bounded page of timeline steps directly from SQLite using
    /// indexed `(bot_id, timestamp)` + `rowid` keyset pagination (chronological ASC output).
    pub fn load_bot_steps_page(
        &self,
        bot_id: &str,
        before_step_id: Option<&str>,
        limit: usize,
    ) -> Result<crate::steps_window::StepsPageResponse, String> {
        use rusqlite::OptionalExtension;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let page_size = limit.clamp(1, 200);
        let fetch_limit = (page_size + 1) as i64;

        let total: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM bot_steps WHERE bot_id = ?1",
                params![bot_id],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|e| e.to_string())?
            .max(0) as usize;

        let before_cursor = before_step_id.map(str::trim).filter(|s| !s.is_empty());
        let mut desc_steps: Vec<BotTimelineStep> = Vec::new();

        if let Some(cursor_id) = before_cursor {
            let cursor_pos: Option<(String, i64)> = conn
                .query_row(
                    "SELECT timestamp, rowid FROM bot_steps WHERE bot_id = ?1 AND id = ?2 LIMIT 1",
                    params![bot_id, cursor_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((cursor_ts, cursor_rowid)) = cursor_pos else {
                return Ok(crate::steps_window::StepsPageResponse {
                    steps: Vec::new(),
                    total,
                    has_more: false,
                });
            };
            let mut stmt = conn
                .prepare(
                    "
                    SELECT id, kind, text, COALESCE(attachments_json, '[]'), reply_to_json, timestamp
                    FROM bot_steps
                    WHERE bot_id = ?1 AND (timestamp < ?2 OR (timestamp = ?2 AND rowid < ?3))
                    ORDER BY timestamp DESC, rowid DESC
                    LIMIT ?4
                    ",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(
                    params![bot_id, cursor_ts, cursor_rowid, fetch_limit],
                    |row| {
                        let att_json: String = row.get(3)?;
                        let reply_json: Option<String> = row.get(4)?;
                        let ts: String = row.get(5)?;
                        Ok(BotTimelineStep {
                            id: row.get(0)?,
                            kind: row.get(1)?,
                            text: row.get(2)?,
                            attachments: serde_json::from_str(&att_json).unwrap_or_default(),
                            reply_to: reply_json.and_then(|s| serde_json::from_str(&s).ok()),
                            timestamp: parse_dt(&ts),
                        })
                    },
                )
                .map_err(|e| e.to_string())?;
            for r in rows {
                desc_steps.push(r.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "
                    SELECT id, kind, text, COALESCE(attachments_json, '[]'), reply_to_json, timestamp
                    FROM bot_steps
                    WHERE bot_id = ?1
                    ORDER BY timestamp DESC, rowid DESC
                    LIMIT ?2
                    ",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![bot_id, fetch_limit], |row| {
                    let att_json: String = row.get(3)?;
                    let reply_json: Option<String> = row.get(4)?;
                    let ts: String = row.get(5)?;
                    Ok(BotTimelineStep {
                        id: row.get(0)?,
                        kind: row.get(1)?,
                        text: row.get(2)?,
                        attachments: serde_json::from_str(&att_json).unwrap_or_default(),
                        reply_to: reply_json.and_then(|s| serde_json::from_str(&s).ok()),
                        timestamp: parse_dt(&ts),
                    })
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                desc_steps.push(r.map_err(|e| e.to_string())?);
            }
        }

        let has_more = desc_steps.len() > page_size;
        if has_more {
            desc_steps.truncate(page_size);
        }
        desc_steps.reverse();
        let steps = desc_steps
            .iter()
            .map(crate::steps_window::hydrate_step_for_wire)
            .collect();

        Ok(crate::steps_window::StepsPageResponse {
            steps,
            total,
            has_more,
        })
    }

}

pub(super) fn load_bot_rows(conn: &Connection) -> Result<Vec<BotState>, String> {
    let mut stmt = conn
        .prepare(
            "
            SELECT id, name, goal, runtime, model, sandbox_mode, coordinator_mode, status, summary,
                   parent_bot_id, depends_on_json,
                   repo_path, workdir, branch, is_worktree, preview_url, created_at, updated_at,
                   context_window_override, reasoning_effort, model_config_json, queued_prompts_json
            FROM bots
            ORDER BY created_at DESC
            ",
        )
        .map_err(|e| format!("Failed to prepare bots query: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let runtime_str: String = row.get(3)?;
            let model: Option<String> = row.get(4)?;
            let sandbox_str: String = row.get(5)?;
            let coordinator_str: String = row.get(6)?;
            let status_str: String = row.get(7)?;
            let parent_bot_id: Option<String> = row.get(9)?;
            let deps_json: String = row.get(10)?;
            let is_wt: i64 = row.get(14)?;
            let created_str: String = row.get(16)?;
            let updated_str: String = row.get(17)?;
            let context_window_override: Option<u64> = row
                .get::<_, Option<i64>>(18)?
                .and_then(|v| if v > 0 { Some(v as u64) } else { None });
            let reasoning_effort_str: String =
                row.get::<_, Option<String>>(19)?.unwrap_or_else(|| "auto".into());
            let model_config_json: String =
                row.get::<_, Option<String>>(20)?.unwrap_or_else(|| "{}".into());
            let queued_prompts_json: String =
                row.get::<_, Option<String>>(21)?.unwrap_or_else(|| "[]".into());

            let runtime = AgentRuntime::from_str(&runtime_str);
            let context_window = context_window_override.unwrap_or_else(|| {
                crate::protocol::infer_context_window(&runtime, model.as_deref())
            });

            let mut status = BotStatus::from_str(&status_str);
            if status.is_active() {
                status = BotStatus::Idle;
            }

            Ok(BotState {
                id,
                node_id: None,
                name: row.get(1)?,
                goal: row.get(2)?,
                runtime,
                model,
                sandbox_mode: if sandbox_str == "auto_approve" {
                    SandboxMode::AutoApprove
                } else {
                    SandboxMode::Standard
                },
                coordinator_mode: CoordinatorMode::from_str(&coordinator_str),
                status,
                summary: row.get(8)?,
                parent_bot_id,
                depends_on: serde_json::from_str(&deps_json).unwrap_or_default(),
                repo_path: row.get(11)?,
                workdir: row.get(12)?,
                branch: row.get(13)?,
                is_worktree: is_wt != 0,
                preview_url: row.get(15)?,
                cdp_connected: false,
                cdp_port: None,
                pending_approval: None,
                rate_limited: false,
                diff_files: 0,
                diff_additions: 0,
                diff_deletions: 0,
                queued_prompts: serde_json::from_str(&queued_prompts_json).unwrap_or_default(),
                streaming_thought: None,
                streaming_reply: None,
                context_tokens: 0,
                context_window,
                context_window_override,
                reasoning_effort: crate::protocol::ReasoningEffort::from_str(
                    &reasoning_effort_str,
                ),
                model_config_values: serde_json::from_str(&model_config_json)
                    .unwrap_or_default(),
                steps: Vec::new(),
                steps_total: 0,
                steps_has_more: false,
                hibernated: false,
                resuming: false,
                checkpoints: Vec::new(),
                annotations: Vec::new(),
                bot_highlights: Vec::new(),
                created_at: parse_dt(&created_str),
                updated_at: parse_dt(&updated_str),
            })
        })
        .map_err(|e| format!("Failed to query bots: {e}"))?;

    let mut bots = Vec::new();
    for item in rows {
        bots.push(item.map_err(|e| e.to_string())?);
    }
    Ok(bots)
}

pub(super) fn load_steps(conn: &Connection, bot_id: &str) -> Result<Vec<BotTimelineStep>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, text, COALESCE(attachments_json, '[]'), reply_to_json, timestamp FROM bot_steps WHERE bot_id = ?1 ORDER BY timestamp ASC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![bot_id], |row| {
            let att_json: String = row.get(3)?;
            let reply_json: Option<String> = row.get(4)?;
            let ts: String = row.get(5)?;
            Ok(BotTimelineStep {
                id: row.get(0)?,
                kind: row.get(1)?,
                text: row.get(2)?,
                attachments: serde_json::from_str(&att_json).unwrap_or_default(),
                reply_to: reply_json.and_then(|s| serde_json::from_str(&s).ok()),
                timestamp: parse_dt(&ts),
            })
        })
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub(super) fn load_checkpoints(
    conn: &Connection,
    bot_id: &str,
) -> Result<Vec<crate::protocol::BotCheckpoint>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, step_id, label, commit_sha, created_at FROM bot_checkpoints WHERE bot_id = ?1 ORDER BY created_at ASC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![bot_id], |row| {
            let ts: String = row.get(4)?;
            Ok(crate::protocol::BotCheckpoint {
                id: row.get(0)?,
                step_id: row.get(1)?,
                label: row.get(2)?,
                commit_sha: row.get(3)?,
                created_at: parse_dt(&ts),
            })
        })
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub(super) fn load_annotations(conn: &Connection, bot_id: &str) -> Result<Vec<VisualAnnotation>, String> {
    let mut stmt = conn
        .prepare(
            "
            SELECT id, rect_x, rect_y, rect_w, rect_h, note, url, selector,
                   element_text, screenshot_path, console_errors_json, created_at
            FROM bot_annotations
            WHERE bot_id = ?1
            ORDER BY created_at ASC
            ",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![bot_id], |row| {
            let errors_json: String = row.get(10)?;
            let ts: String = row.get(11)?;
            Ok(VisualAnnotation {
                id: row.get(0)?,
                rect: NormalizedRect {
                    x: row.get(1)?,
                    y: row.get(2)?,
                    width: row.get(3)?,
                    height: row.get(4)?,
                },
                note: row.get(5)?,
                url: row.get(6)?,
                selector: row.get(7)?,
                element_text: row.get(8)?,
                screenshot_path: row.get(9)?,
                console_errors: serde_json::from_str(&errors_json).unwrap_or_default(),
                created_at: parse_dt(&ts),
            })
        })
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub(super) fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

