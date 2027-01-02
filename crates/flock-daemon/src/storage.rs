use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};
use tracing::info;

use crate::protocol::{
    AgentRuntime, BotState, BotStatus, BotTimelineStep, CoordinatorMode, NormalizedRect,
    OrchestrationMessage, Routine, RoutineRun, SandboxMode, ScheduleKind, VisualAnnotation,
};

pub type OrchestrationOutboxRow = (String, Option<String>, OrchestrationMessage, u32);

/// Embedded SQLite store ensuring all Bots, timelines, orchestration relationships,
/// and visual annotations survive daemon or Electron restarts.
pub struct Storage {
    conn: Mutex<Connection>,
}

impl Storage {
    pub fn open_default() -> Result<Self, String> {
        let path = if let Ok(custom) = std::env::var("FLOCK_DB_PATH") {
            PathBuf::from(custom)
        } else {
            let base = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
            base.join(".flock").join("flock.db")
        };

        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create db directory: {e}"))?;
        }

        info!("Opening SQLite state store at {}", path.display());
        Self::open_path(&path)
    }

    pub fn open_path(path: &Path) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|e| format!("SQLite open failed: {e}"))?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.init_schema()?;
        Ok(store)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn =
            Connection::open_in_memory().map_err(|e| format!("SQLite in-memory open failed: {e}"))?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.init_schema()?;
        Ok(store)
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -16000;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS bots (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                goal TEXT NOT NULL,
                runtime TEXT NOT NULL,
                sandbox_mode TEXT NOT NULL,
                status TEXT NOT NULL,
                summary TEXT NOT NULL,
                parent_bot_id TEXT,
                depends_on_json TEXT NOT NULL DEFAULT '[]',
                repo_path TEXT NOT NULL,
                workdir TEXT NOT NULL,
                branch TEXT,
                is_worktree INTEGER NOT NULL DEFAULT 0,
                preview_url TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS bot_steps (
                id TEXT PRIMARY KEY,
                bot_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                text TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS bot_annotations (
                id TEXT PRIMARY KEY,
                bot_id TEXT NOT NULL,
                rect_x REAL NOT NULL,
                rect_y REAL NOT NULL,
                rect_w REAL NOT NULL,
                rect_h REAL NOT NULL,
                note TEXT NOT NULL,
                url TEXT,
                selector TEXT,
                element_text TEXT,
                screenshot_path TEXT,
                console_errors_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
            );
            ",
        )
        .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;

        // Smooth idempotent migration for databases created before orchestration/model fields existed
        let _ = conn.execute("ALTER TABLE bots ADD COLUMN parent_bot_id TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE bots ADD COLUMN depends_on_json TEXT NOT NULL DEFAULT '[]'",
            [],
        );
        let _ = conn.execute("ALTER TABLE bots ADD COLUMN model TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE bots ADD COLUMN coordinator_mode TEXT NOT NULL DEFAULT 'strict'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE bots ADD COLUMN context_window_override INTEGER",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE bots ADD COLUMN queued_prompts_json TEXT NOT NULL DEFAULT '[]'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE bots ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT 'auto'",
            [],
        );
        let _ = conn.execute("ALTER TABLE bots ADD COLUMN cli_session_id TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE bots ADD COLUMN model_config_json TEXT NOT NULL DEFAULT '{}'",
            [],
        );

        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS routines (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                goal TEXT NOT NULL,
                runtime TEXT NOT NULL,
                model TEXT,
                sandbox_mode TEXT NOT NULL,
                repo_path TEXT NOT NULL,
                preview_url TEXT,
                schedule_kind TEXT NOT NULL DEFAULT 'interval',
                cron_expr TEXT,
                interval_minutes INTEGER NOT NULL,
                run_at TEXT,
                timezone_offset_minutes INTEGER NOT NULL DEFAULT 0,
                precheck_cmd TEXT,
                precheck_timeout_secs INTEGER NOT NULL DEFAULT 60,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_run_at TEXT,
                last_run_status TEXT,
                next_run_at TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS routine_runs (
                id TEXT PRIMARY KEY,
                routine_id TEXT NOT NULL,
                trigger_source TEXT NOT NULL,
                status TEXT NOT NULL,
                bot_id TEXT,
                precheck_output TEXT,
                error_message TEXT,
                started_at TEXT NOT NULL,
                finished_at TEXT NOT NULL,
                FOREIGN KEY (routine_id) REFERENCES routines(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS mcp_servers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                transport TEXT NOT NULL,
                command TEXT,
                args_json TEXT NOT NULL DEFAULT '[]',
                url TEXT,
                env_json TEXT NOT NULL DEFAULT '{}',
                headers_json TEXT NOT NULL DEFAULT '{}',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS skills (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL,
                instructions TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                source TEXT NOT NULL DEFAULT 'user',
                created_at TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("Failed to create routines/extensions tables: {e}"))?;

        // Smooth idempotent migrations for routines created before Orca-style scheduling
        let _ = conn.execute("ALTER TABLE routines ADD COLUMN model TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE routines ADD COLUMN schedule_kind TEXT NOT NULL DEFAULT 'interval'",
            [],
        );
        let _ = conn.execute("ALTER TABLE routines ADD COLUMN cron_expr TEXT", []);
        let _ = conn.execute("ALTER TABLE routines ADD COLUMN run_at TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE routines ADD COLUMN timezone_offset_minutes INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE routines ADD COLUMN precheck_cmd TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE routines ADD COLUMN precheck_timeout_secs INTEGER NOT NULL DEFAULT 60",
            [],
        );
        let _ = conn.execute("ALTER TABLE routines ADD COLUMN last_run_status TEXT", []);

        // P0 migrations: step attachments + per-turn Git checkpoints
        let _ = conn.execute(
            "ALTER TABLE bot_steps ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE bot_steps ADD COLUMN reply_to_json TEXT",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE mcp_servers ADD COLUMN headers_json TEXT NOT NULL DEFAULT '{}'",
            [],
        );
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS bot_checkpoints (
                id TEXT PRIMARY KEY,
                bot_id TEXT NOT NULL,
                step_id TEXT NOT NULL,
                label TEXT NOT NULL,
                commit_sha TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS orchestration_messages (
                id TEXT PRIMARY KEY,
                to_bot_id TEXT NOT NULL,
                from_bot_id TEXT,
                kind TEXT NOT NULL,
                outcome TEXT,
                subject TEXT NOT NULL,
                body TEXT NOT NULL,
                dispatch_id TEXT,
                reply_to_id TEXT,
                files_modified_json TEXT NOT NULL DEFAULT '[]',
                report_path TEXT,
                status TEXT NOT NULL DEFAULT 'pending',
                created_at TEXT NOT NULL,
                delivered_at TEXT,
                origin_node_id TEXT,
                target_node_id TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_orch_msg_to_status
                ON orchestration_messages (to_bot_id, status, created_at);

            CREATE UNIQUE INDEX IF NOT EXISTS idx_orch_msg_worker_done_unique
                ON orchestration_messages (from_bot_id, dispatch_id)
                WHERE kind = 'worker_done' AND from_bot_id IS NOT NULL AND dispatch_id IS NOT NULL;

            CREATE TABLE IF NOT EXISTS orchestration_outbox (
                message_id TEXT PRIMARY KEY,
                target_node_id TEXT,
                payload_json TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                next_retry_at TEXT NOT NULL,
                created_at TEXT NOT NULL,
                last_error TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_orch_outbox_due
                ON orchestration_outbox (next_retry_at ASC);

            CREATE INDEX IF NOT EXISTS idx_bot_steps_bot_ts
                ON bot_steps (bot_id, timestamp);

            CREATE INDEX IF NOT EXISTS idx_bot_steps_bot_id
                ON bot_steps (bot_id, id);

            CREATE INDEX IF NOT EXISTS idx_bot_checkpoints_bot_created
                ON bot_checkpoints (bot_id, created_at);

            CREATE INDEX IF NOT EXISTS idx_bot_annotations_bot_created
                ON bot_annotations (bot_id, created_at);

            CREATE INDEX IF NOT EXISTS idx_routine_runs_routine_started
                ON routine_runs (routine_id, started_at);

            CREATE INDEX IF NOT EXISTS idx_bots_parent_id
                ON bots (parent_bot_id);

            CREATE TABLE IF NOT EXISTS bot_memory_history (
                id TEXT PRIMARY KEY,
                bot_id TEXT NOT NULL,
                action TEXT NOT NULL,
                summary TEXT NOT NULL,
                before_json TEXT NOT NULL,
                after_json TEXT NOT NULL,
                status TEXT NOT NULL,
                undone INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_bot_memory_history_bot_created
                ON bot_memory_history (bot_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS bot_dispatches (
                id TEXT PRIMARY KEY,
                parent_bot_id TEXT,
                worker_bot_id TEXT NOT NULL,
                prompt TEXT NOT NULL,
                status TEXT NOT NULL,
                outcome TEXT,
                summary TEXT NOT NULL DEFAULT '',
                reused_session INTEGER NOT NULL DEFAULT 0,
                cli_session_id TEXT,
                work_links_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                settled_at TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_bot_dispatches_worker_created
                ON bot_dispatches (worker_bot_id, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_bot_dispatches_parent_created
                ON bot_dispatches (parent_bot_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS job_sources (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL DEFAULT 'local',
                external_id TEXT,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'todo',
                priority TEXT NOT NULL DEFAULT 'normal',
                labels_json TEXT NOT NULL DEFAULT '[]',
                url TEXT,
                linked_bot_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_jobs_source_status_updated
                ON jobs (source_id, status, updated_at DESC);

            CREATE TABLE IF NOT EXISTS channels (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS channel_bindings (
                channel_id TEXT NOT NULL,
                external_chat_id TEXT NOT NULL,
                bot_id TEXT NOT NULL,
                last_user_id TEXT,
                last_message_id TEXT,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (channel_id, external_chat_id)
            );

            CREATE TABLE IF NOT EXISTS channel_seen_messages (
                channel_id TEXT NOT NULL,
                external_msg_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (channel_id, external_msg_id)
            );
            ",
        )
        .map_err(|e| format!("Failed to create bot_checkpoints/orchestration_messages/bot_memory_history/bot_dispatches/jobs/channels tables: {e}"))?;

        let _ = conn.execute(
            "ALTER TABLE orchestration_messages ADD COLUMN origin_node_id TEXT",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE orchestration_messages ADD COLUMN target_node_id TEXT",
            [],
        );

        let skill_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM skills", [], |r| r.get(0))
            .unwrap_or(0);
        if skill_count == 0 {
            for sk in crate::extensions::default_starter_skills() {
                let _ = conn.execute(
                    "INSERT OR IGNORE INTO skills (id, name, description, instructions, enabled, source, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        sk.id,
                        sk.name,
                        sk.description,
                        sk.instructions,
                        if sk.enabled { 1 } else { 0 },
                        sk.source,
                        sk.created_at.to_rfc3339(),
                    ],
                );
            }
        }

        Ok(())
    }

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

    pub fn upsert_routine(&self, r: &Routine) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let sandbox_str = match r.sandbox_mode {
            SandboxMode::AutoApprove => "auto_approve",
            SandboxMode::Standard => "standard",
        };
        conn.execute(
            "
            INSERT INTO routines (
                id, name, goal, runtime, model, sandbox_mode, repo_path, preview_url,
                schedule_kind, cron_expr, interval_minutes, run_at, timezone_offset_minutes,
                precheck_cmd, precheck_timeout_secs, enabled, last_run_at, last_run_status,
                next_run_at, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                goal = excluded.goal,
                runtime = excluded.runtime,
                model = excluded.model,
                sandbox_mode = excluded.sandbox_mode,
                repo_path = excluded.repo_path,
                preview_url = excluded.preview_url,
                schedule_kind = excluded.schedule_kind,
                cron_expr = excluded.cron_expr,
                interval_minutes = excluded.interval_minutes,
                run_at = excluded.run_at,
                timezone_offset_minutes = excluded.timezone_offset_minutes,
                precheck_cmd = excluded.precheck_cmd,
                precheck_timeout_secs = excluded.precheck_timeout_secs,
                enabled = excluded.enabled,
                last_run_at = excluded.last_run_at,
                last_run_status = excluded.last_run_status,
                next_run_at = excluded.next_run_at
            ",
            params![
                r.id,
                r.name,
                r.goal,
                r.runtime.as_str(),
                r.model,
                sandbox_str,
                r.repo_path,
                r.preview_url,
                r.schedule_kind.as_str(),
                r.cron_expr,
                r.interval_minutes as i64,
                r.run_at.map(|t| t.to_rfc3339()),
                r.timezone_offset_minutes,
                r.precheck_cmd,
                r.precheck_timeout_secs as i64,
                if r.enabled { 1 } else { 0 },
                r.last_run_at.map(|t| t.to_rfc3339()),
                r.last_run_status,
                r.next_run_at.to_rfc3339(),
                r.created_at.to_rfc3339(),
            ],
        )
        .map_err(|e| format!("Failed to upsert routine: {e}"))?;
        Ok(())
    }

    pub fn delete_routine(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM routines WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete routine: {e}"))?;
        Ok(())
    }

    pub fn load_all_routines(&self) -> Result<Vec<Routine>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "
                SELECT id, name, goal, runtime, model, sandbox_mode, repo_path, preview_url,
                       schedule_kind, cron_expr, interval_minutes, run_at, timezone_offset_minutes,
                       precheck_cmd, precheck_timeout_secs, enabled, last_run_at, last_run_status,
                       next_run_at, created_at
                FROM routines
                ORDER BY created_at DESC
                ",
            )
            .map_err(|e| format!("Failed to prepare routines query: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let runtime_str: String = row.get(3)?;
                let model: Option<String> = row.get(4)?;
                let sandbox_str: String = row.get(5)?;
                let schedule_kind_str: String = row.get(8)?;
                let interval: i64 = row.get(10)?;
                let run_at: Option<String> = row.get(11)?;
                let tz_offset: i32 = row.get(12)?;
                let precheck_timeout: i64 = row.get(14)?;
                let enabled: i64 = row.get(15)?;
                let last_run: Option<String> = row.get(16)?;
                let last_run_status: Option<String> = row.get(17)?;
                let next_run: String = row.get(18)?;
                let created: String = row.get(19)?;

                Ok(Routine {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    goal: row.get(2)?,
                    runtime: AgentRuntime::from_str(&runtime_str),
                    model,
                    sandbox_mode: if sandbox_str == "auto_approve" {
                        SandboxMode::AutoApprove
                    } else {
                        SandboxMode::Standard
                    },
                    repo_path: row.get(6)?,
                    preview_url: row.get(7)?,
                    schedule_kind: ScheduleKind::from_str(&schedule_kind_str),
                    cron_expr: row.get(9)?,
                    interval_minutes: interval.max(1) as u64,
                    run_at: run_at.map(|s| parse_dt(&s)),
                    timezone_offset_minutes: tz_offset,
                    precheck_cmd: row.get(13)?,
                    precheck_timeout_secs: precheck_timeout.max(1) as u64,
                    enabled: enabled != 0,
                    last_run_at: last_run.map(|s| parse_dt(&s)),
                    last_run_status,
                    next_run_at: parse_dt(&next_run),
                    created_at: parse_dt(&created),
                })
            })
            .map_err(|e| format!("Failed to query routines: {e}"))?;

        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn insert_routine_run(&self, run: &RoutineRun) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "
            INSERT INTO routine_runs (
                id, routine_id, trigger_source, status, bot_id,
                precheck_output, error_message, started_at, finished_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ",
            params![
                run.id,
                run.routine_id,
                run.trigger_source,
                run.status,
                run.bot_id,
                run.precheck_output,
                run.error_message,
                run.started_at.to_rfc3339(),
                run.finished_at.to_rfc3339(),
            ],
        )
        .map_err(|e| format!("Failed to insert routine run: {e}"))?;
        Ok(())
    }

    pub fn load_routine_runs(
        &self,
        routine_id: &str,
        limit: usize,
    ) -> Result<Vec<RoutineRun>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "
                SELECT id, routine_id, trigger_source, status, bot_id,
                       precheck_output, error_message, started_at, finished_at
                FROM routine_runs
                WHERE routine_id = ?1
                ORDER BY started_at DESC
                LIMIT ?2
                ",
            )
            .map_err(|e| format!("Failed to prepare routine_runs query: {e}"))?;

        let rows = stmt
            .query_map(params![routine_id, limit as i64], |row| {
                let started: String = row.get(7)?;
                let finished: String = row.get(8)?;
                Ok(RoutineRun {
                    id: row.get(0)?,
                    routine_id: row.get(1)?,
                    trigger_source: row.get(2)?,
                    status: row.get(3)?,
                    bot_id: row.get(4)?,
                    precheck_output: row.get(5)?,
                    error_message: row.get(6)?,
                    started_at: parse_dt(&started),
                    finished_at: parse_dt(&finished),
                })
            })
            .map_err(|e| format!("Failed to query routine_runs: {e}"))?;

        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn upsert_mcp_server(
        &self,
        srv: &crate::extensions::McpServerConfig,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let args_json = serde_json::to_string(&srv.args).unwrap_or_else(|_| "[]".into());
        let env_json = serde_json::to_string(&srv.env).unwrap_or_else(|_| "{}".into());
        let headers_json = serde_json::to_string(&srv.headers).unwrap_or_else(|_| "{}".into());
        conn.execute(
            "
            INSERT INTO mcp_servers (
                id, name, transport, command, args_json, url, env_json, headers_json, enabled, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                transport = excluded.transport,
                command = excluded.command,
                args_json = excluded.args_json,
                url = excluded.url,
                env_json = excluded.env_json,
                headers_json = excluded.headers_json,
                enabled = excluded.enabled
            ",
            params![
                srv.id,
                srv.name,
                srv.transport,
                srv.command,
                args_json,
                srv.url,
                env_json,
                headers_json,
                if srv.enabled { 1 } else { 0 },
                srv.created_at.to_rfc3339(),
            ],
        )
        .map_err(|e| format!("Failed to upsert mcp server: {e}"))?;
        Ok(())
    }

    pub fn delete_mcp_server(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM mcp_servers WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete mcp server: {e}"))?;
        Ok(())
    }

    pub fn load_mcp_servers(&self) -> Result<Vec<crate::extensions::McpServerConfig>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, transport, command, args_json, url, env_json, headers_json, enabled, created_at
                 FROM mcp_servers ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                let args_json: String = row.get(4)?;
                let env_json: String = row.get(6)?;
                let headers_json: String = row.get(7)?;
                let enabled: i64 = row.get(8)?;
                let created: String = row.get(9)?;
                Ok(crate::extensions::McpServerConfig {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    transport: row.get(2)?,
                    command: row.get(3)?,
                    args: serde_json::from_str(&args_json).unwrap_or_default(),
                    url: row.get(5)?,
                    env: serde_json::from_str(&env_json).unwrap_or_default(),
                    headers: serde_json::from_str(&headers_json).unwrap_or_default(),
                    enabled: enabled != 0,
                    builtin: false,
                    created_at: parse_dt(&created),
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn upsert_skill(&self, sk: &crate::extensions::SkillConfig) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "
            INSERT INTO skills (id, name, description, instructions, enabled, source, created_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                description = excluded.description,
                instructions = excluded.instructions,
                enabled = excluded.enabled
            ",
            params![
                sk.id,
                sk.name,
                sk.description,
                sk.instructions,
                if sk.enabled { 1 } else { 0 },
                sk.source,
                sk.created_at.to_rfc3339(),
            ],
        )
        .map_err(|e| format!("Failed to upsert skill: {e}"))?;
        Ok(())
    }

    pub fn delete_skill(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM skills WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete skill: {e}"))?;
        Ok(())
    }

    pub fn load_skills(&self) -> Result<Vec<crate::extensions::SkillConfig>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, description, instructions, enabled, source, created_at
                 FROM skills ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                let enabled: i64 = row.get(4)?;
                let created: String = row.get(6)?;
                Ok(crate::extensions::SkillConfig {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    instructions: row.get(3)?,
                    enabled: enabled != 0,
                    source: row.get(5)?,
                    path: None,
                    created_at: parse_dt(&created),
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn insert_orchestration_message(&self, msg: &OrchestrationMessage) -> Result<(), String> {
        let _ = self.insert_orchestration_message_if_new(msg)?;
        Ok(())
    }

    /// Inserts an orchestration message idempotently using `INSERT OR IGNORE`.
    /// Returns `Ok(true)` if a new row was inserted, or `Ok(false)` if it already existed
    /// (by message `id` or `(from_bot_id, dispatch_id)` `worker_done` partial unique index).
    pub fn insert_orchestration_message_if_new(
        &self,
        msg: &OrchestrationMessage,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let files_json =
            serde_json::to_string(&msg.files_modified).unwrap_or_else(|_| "[]".into());
        let rows = conn
            .execute(
                "INSERT OR IGNORE INTO orchestration_messages (
                    id, to_bot_id, from_bot_id, kind, outcome, subject, body,
                    dispatch_id, reply_to_id, files_modified_json, report_path,
                    status, created_at, delivered_at, origin_node_id, target_node_id
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
                params![
                    msg.id,
                    msg.to_bot_id,
                    msg.from_bot_id,
                    msg.kind,
                    msg.outcome,
                    msg.subject,
                    msg.body,
                    msg.dispatch_id,
                    msg.reply_to_id,
                    files_json,
                    msg.report_path,
                    msg.status,
                    msg.created_at.to_rfc3339(),
                    msg.delivered_at.map(|dt| dt.to_rfc3339()),
                    msg.origin_node_id,
                    msg.target_node_id,
                ],
            )
            .map_err(|e| format!("Failed to insert orchestration message: {e}"))?;
        Ok(rows > 0)
    }

    pub fn enqueue_orchestration_outbox(
        &self,
        msg: &OrchestrationMessage,
        target_node_id: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let payload_json = serde_json::to_string(msg)
            .map_err(|e| format!("Failed to serialize outbox message: {e}"))?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT OR IGNORE INTO orchestration_outbox (
                message_id, target_node_id, payload_json, attempts, next_retry_at, created_at, last_error
            ) VALUES (?1, ?2, ?3, 0, ?4, ?4, NULL)",
            params![msg.id, target_node_id, payload_json, now],
        )
        .map_err(|e| format!("Failed to enqueue orchestration outbox: {e}"))?;
        Ok(())
    }

    pub fn list_due_orchestration_outbox(
        &self,
        limit: usize,
    ) -> Result<Vec<OrchestrationOutboxRow>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let mut stmt = conn
            .prepare(
                "SELECT message_id, target_node_id, payload_json, attempts
                 FROM orchestration_outbox
                 WHERE next_retry_at <= ?1
                 ORDER BY created_at ASC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![now, limit.clamp(1, 200) as i64], |row| {
                let message_id: String = row.get(0)?;
                let target_node_id: Option<String> = row.get(1)?;
                let payload_json: String = row.get(2)?;
                let attempts: u32 = row.get(3)?;
                Ok((message_id, target_node_id, payload_json, attempts))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in rows {
            let (id, target, json, attempts) = item.map_err(|e| e.to_string())?;
            if let Ok(msg) = serde_json::from_str::<OrchestrationMessage>(&json) {
                out.push((id, target, msg, attempts));
            }
        }
        Ok(out)
    }

    pub fn mark_orchestration_outbox_attempt(
        &self,
        message_id: &str,
        backoff_secs: i64,
        last_error: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let next_retry = (Utc::now() + chrono::Duration::seconds(backoff_secs.clamp(1, 300)))
            .to_rfc3339();
        conn.execute(
            "UPDATE orchestration_outbox
             SET attempts = attempts + 1, next_retry_at = ?1, last_error = ?2
             WHERE message_id = ?3",
            params![next_retry, last_error, message_id],
        )
        .map_err(|e| format!("Failed to update orchestration outbox attempt: {e}"))?;
        Ok(())
    }

    pub fn delete_orchestration_outbox(&self, message_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM orchestration_outbox WHERE message_id = ?1",
            params![message_id],
        )
        .map_err(|e| format!("Failed to delete orchestration outbox entry: {e}"))?;
        Ok(())
    }

    #[cfg(test)]
    pub fn count_orchestration_outbox(&self) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row("SELECT COUNT(*) FROM orchestration_outbox", [], |row| {
            row.get(0)
        })
        .map_err(|e| format!("Failed to count orchestration outbox: {e}"))
    }

    pub fn delete_expired_orchestration_outbox(
        &self,
        max_attempts: u32,
        ttl_days: i64,
    ) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let cutoff = (Utc::now() - chrono::Duration::days(ttl_days.max(1))).to_rfc3339();
        let deleted = conn
            .execute(
                "DELETE FROM orchestration_outbox WHERE attempts >= ?1 OR created_at <= ?2",
                params![max_attempts, cutoff],
            )
            .map_err(|e| format!("Failed to prune expired orchestration outbox: {e}"))?;
        Ok(deleted)
    }

    pub fn latest_dispatch_id_for_worker(
        &self,
        worker_bot_id: &str,
    ) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id FROM bot_dispatches
                 WHERE worker_bot_id = ?1
                 ORDER BY created_at DESC
                 LIMIT 1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = stmt
            .query_map(params![worker_bot_id], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        match rows.next() {
            Some(Ok(id)) => Ok(Some(id)),
            Some(Err(e)) => Err(e.to_string()),
            None => Ok(None),
        }
    }

    /// Loads the latest dispatch ID per worker Bot in a single query (replaces N per-bot queries).
    pub fn load_latest_dispatch_ids(
        &self,
    ) -> Result<std::collections::HashMap<String, String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT worker_bot_id, id FROM bot_dispatches ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut out = std::collections::HashMap::new();
        for r in rows {
            let (worker_id, dispatch_id) = r.map_err(|e| e.to_string())?;
            out.entry(worker_id).or_insert(dispatch_id);
        }
        Ok(out)
    }

    pub fn has_worker_done_for_dispatch(
        &self,
        from_bot_id: &str,
        dispatch_id: &str,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM orchestration_messages
                 WHERE from_bot_id = ?1 AND kind = 'worker_done' AND dispatch_id = ?2",
                params![from_bot_id, dispatch_id],
                |row| row.get(0),
            )
            .map_err(|e| format!("Failed to check worker_done dispatch dedup: {e}"))?;
        Ok(count > 0)
    }

    pub fn get_orchestration_message(
        &self,
        id: &str,
    ) -> Result<Option<OrchestrationMessage>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, to_bot_id, from_bot_id, kind, outcome, subject, body,
                        dispatch_id, reply_to_id, files_modified_json, report_path,
                        status, created_at, delivered_at, origin_node_id, target_node_id
                 FROM orchestration_messages WHERE id = ?1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = stmt
            .query_map(params![id], map_orchestration_message_row)
            .map_err(|e| e.to_string())?;
        match rows.next() {
            Some(Ok(msg)) => Ok(Some(msg)),
            Some(Err(e)) => Err(e.to_string()),
            None => Ok(None),
        }
    }

    pub fn list_pending_mailbox_messages(
        &self,
        to_bot_id: &str,
    ) -> Result<Vec<OrchestrationMessage>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, to_bot_id, from_bot_id, kind, outcome, subject, body,
                        dispatch_id, reply_to_id, files_modified_json, report_path,
                        status, created_at, delivered_at, origin_node_id, target_node_id
                 FROM orchestration_messages
                 WHERE to_bot_id = ?1 AND status = 'pending'
                 ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![to_bot_id], map_orchestration_message_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn list_mailbox_messages(
        &self,
        to_bot_id: &str,
        limit: usize,
    ) -> Result<Vec<OrchestrationMessage>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, to_bot_id, from_bot_id, kind, outcome, subject, body,
                        dispatch_id, reply_to_id, files_modified_json, report_path,
                        status, created_at, delivered_at, origin_node_id, target_node_id
                 FROM orchestration_messages
                 WHERE to_bot_id = ?1
                 ORDER BY created_at DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![to_bot_id, limit as i64], map_orchestration_message_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        out.reverse();
        Ok(out)
    }

    pub fn mark_mailbox_messages_delivered(&self, ids: &[String]) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        for id in ids {
            conn.execute(
                "UPDATE orchestration_messages
                 SET status = 'delivered', delivered_at = COALESCE(delivered_at, ?1)
                 WHERE id = ?2",
                params![now, id],
            )
            .map_err(|e| format!("Failed to mark orchestration message delivered: {e}"))?;
        }
        Ok(())
    }

    pub fn insert_memory_history(&self, entry: &BotMemoryHistoryEntry) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO bot_memory_history (id, bot_id, action, summary, before_json, after_json, status, undone, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                entry.id,
                entry.bot_id,
                entry.action,
                entry.summary,
                entry.before_json,
                entry.after_json,
                entry.status,
                if entry.undone { 1 } else { 0 },
                entry.created_at,
            ],
        )
        .map_err(|e| format!("Failed to insert memory history: {e}"))?;
        Ok(())
    }

    pub fn list_memory_history(
        &self,
        bot_id: &str,
        limit: usize,
    ) -> Result<Vec<BotMemoryHistoryEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let capped = limit.clamp(1, 200) as i64;
        let mut stmt = conn
            .prepare(
                "SELECT id, bot_id, action, summary, before_json, after_json, status, undone, created_at
                 FROM bot_memory_history
                 WHERE bot_id = ?1
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![bot_id, capped], map_memory_history_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_undoable_memory_history(
        &self,
        bot_id: &str,
        history_id: Option<&str>,
    ) -> Result<Option<BotMemoryHistoryEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let result = if let Some(hid) = history_id {
            conn.query_row(
                "SELECT id, bot_id, action, summary, before_json, after_json, status, undone, created_at
                 FROM bot_memory_history
                 WHERE bot_id = ?1 AND id = ?2 AND status = 'applied' AND undone = 0 AND action IN ('tidy', 'manual_edit')",
                params![bot_id, hid],
                map_memory_history_row,
            )
        } else {
            conn.query_row(
                "SELECT id, bot_id, action, summary, before_json, after_json, status, undone, created_at
                 FROM bot_memory_history
                 WHERE bot_id = ?1 AND status = 'applied' AND undone = 0 AND action IN ('tidy', 'manual_edit')
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT 1",
                params![bot_id],
                map_memory_history_row,
            )
        };
        match result {
            Ok(entry) => Ok(Some(entry)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(format!("Failed to query undoable memory history: {e}")),
        }
    }

    /// Atomically marks a history entry as undone if it is not already undone.
    /// Returns `Ok(true)` if this call transitioned `undone` from 0 -> 1, `Ok(false)` if already undone.
    pub fn mark_memory_history_undone(&self, bot_id: &str, history_id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let updated = conn
            .execute(
                "UPDATE bot_memory_history SET undone = 1 WHERE bot_id = ?1 AND id = ?2 AND undone = 0",
                params![bot_id, history_id],
            )
            .map_err(|e| format!("Failed to mark memory history undone: {e}"))?;
        Ok(updated > 0)
    }

    pub fn last_tidy_run_at(&self, bot_id: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let res = conn.query_row(
            "SELECT created_at FROM bot_memory_history
             WHERE bot_id = ?1 AND action = 'tidy'
             ORDER BY created_at DESC, rowid DESC
             LIMIT 1",
            params![bot_id],
            |r| r.get::<_, String>(0),
        );
        match res {
            Ok(ts) => Ok(Some(ts)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(format!("Failed to query last tidy run: {e}")),
        }
    }

    pub fn has_steps_since(&self, bot_id: &str, since_rfc3339: Option<&str>) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let count: i64 = if let Some(since) = since_rfc3339 {
            conn.query_row(
                "SELECT COUNT(1) FROM bot_steps
                 WHERE bot_id = ?1 AND timestamp > ?2 AND kind IN ('user', 'assistant')",
                params![bot_id, since],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?
        } else {
            conn.query_row(
                "SELECT COUNT(1) FROM bot_steps
                 WHERE bot_id = ?1 AND kind IN ('user', 'assistant')",
                params![bot_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?
        };
        Ok(count > 0)
    }

    pub fn list_recent_conversation_steps(
        &self,
        bot_id: &str,
        limit: usize,
    ) -> Result<Vec<BotTimelineStep>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, text, COALESCE(attachments_json, '[]'), reply_to_json, timestamp
                 FROM bot_steps
                 WHERE bot_id = ?1 AND kind IN ('user', 'assistant')
                 ORDER BY timestamp DESC, rowid DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![bot_id, limit as i64], |row| {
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
        out.reverse();
        Ok(out)
    }

    pub fn update_bot_cli_session_id(
        &self,
        bot_id: &str,
        cli_session_id: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE bots SET cli_session_id = ?1 WHERE id = ?2",
            params![cli_session_id, bot_id],
        )
        .map_err(|e| format!("Failed to persist cli_session_id: {e}"))?;
        Ok(())
    }

    /// Reads a persisted key-value daemon setting from SQLite.
    pub fn get_app_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT value FROM app_settings WHERE key = ?1")
            .map_err(|e| format!("Failed to prepare get_app_setting: {e}"))?;
        let mut rows = stmt
            .query(params![key])
            .map_err(|e| format!("Failed to query app_settings: {e}"))?;
        if let Some(row) = rows
            .next()
            .map_err(|e| format!("Failed to read app_settings row: {e}"))?
        {
            Ok(Some(row.get::<_, String>(0).map_err(|e| e.to_string())?))
        } else {
            Ok(None)
        }
    }

    /// Writes (upserts) a persisted key-value daemon setting to SQLite.
    pub fn set_app_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now],
        )
        .map_err(|e| format!("Failed to persist app_setting '{key}': {e}"))?;
        Ok(())
    }

    pub fn load_all_bot_cli_session_ids(
        &self,
    ) -> Result<std::collections::HashMap<String, String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, cli_session_id FROM bots WHERE cli_session_id IS NOT NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut map = std::collections::HashMap::new();
        for (id, sid) in rows.flatten() {
            if crate::protocol::is_safe_cli_session_id(&sid) {
                map.insert(id, sid);
            }
        }
        Ok(map)
    }

    pub fn insert_dispatch(
        &self,
        d: &crate::protocol::BotDispatchSummary,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let links_json = serde_json::to_string(&d.work_links).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "INSERT OR REPLACE INTO bot_dispatches
             (id, parent_bot_id, worker_bot_id, prompt, status, outcome, summary, reused_session, cli_session_id, work_links_json, created_at, settled_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                d.id,
                d.parent_bot_id,
                d.worker_bot_id,
                d.prompt,
                d.status,
                d.outcome,
                d.summary,
                if d.reused_session { 1 } else { 0 },
                d.cli_session_id,
                links_json,
                d.created_at,
                d.settled_at,
            ],
        )
        .map_err(|e| format!("Failed to insert bot_dispatch: {e}"))?;
        Ok(())
    }

    pub fn settle_dispatch(
        &self,
        dispatch_id: &str,
        status: &str,
        outcome: Option<&str>,
        summary: &str,
        cli_session_id: Option<&str>,
    ) -> Result<Option<crate::protocol::BotDispatchSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE bot_dispatches
             SET status = ?1, outcome = ?2, summary = ?3,
                 cli_session_id = COALESCE(?4, cli_session_id),
                 settled_at = COALESCE(settled_at, ?5)
             WHERE id = ?6",
            params![status, outcome, summary, cli_session_id, now, dispatch_id],
        )
        .map_err(|e| format!("Failed to settle bot_dispatch: {e}"))?;
        drop(conn);
        self.get_dispatch(dispatch_id)
    }

    pub fn get_dispatch(
        &self,
        dispatch_id: &str,
    ) -> Result<Option<crate::protocol::BotDispatchSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let res = conn.query_row(
            "SELECT id, parent_bot_id, worker_bot_id, prompt, status, outcome, summary,
                    reused_session, cli_session_id, work_links_json, created_at, settled_at
             FROM bot_dispatches
             WHERE id = ?1",
            params![dispatch_id],
            map_dispatch_row,
        );
        match res {
            Ok(d) => Ok(Some(d)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(format!("Failed to load bot_dispatch: {e}")),
        }
    }

    pub fn list_dispatches_for_bot(
        &self,
        bot_id: &str,
        limit: usize,
    ) -> Result<Vec<crate::protocol::BotDispatchSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let capped = limit.clamp(1, 200) as i64;
        let mut stmt = conn
            .prepare(
                "SELECT id, parent_bot_id, worker_bot_id, prompt, status, outcome, summary,
                        reused_session, cli_session_id, work_links_json, created_at, settled_at
                 FROM bot_dispatches
                 WHERE worker_bot_id = ?1 OR parent_bot_id = ?1
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![bot_id, capped], map_dispatch_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }
}

fn map_dispatch_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<crate::protocol::BotDispatchSummary> {
    let reused_int: i64 = row.get(7)?;
    let links_json: String = row.get(9)?;
    let status: String = row.get(4)?;
    Ok(crate::protocol::BotDispatchSummary {
        id: row.get(0)?,
        parent_bot_id: row.get(1)?,
        worker_bot_id: row.get(2)?,
        prompt: row.get(3)?,
        status: status.clone(),
        outcome: row.get(5)?,
        summary: row.get(6)?,
        reused_session: reused_int != 0,
        cli_session_id: row.get(8)?,
        liveness: status,
        resume_available: false,
        work_links: serde_json::from_str(&links_json).unwrap_or_default(),
        created_at: row.get(10)?,
        settled_at: row.get(11)?,
    })
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct BotMemoryHistoryEntry {
    pub id: String,
    pub bot_id: String,
    pub action: String,
    pub summary: String,
    pub before_json: String,
    pub after_json: String,
    pub status: String,
    pub undone: bool,
    pub created_at: String,
}

fn map_memory_history_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<BotMemoryHistoryEntry> {
    let undone_int: i64 = row.get(7)?;
    Ok(BotMemoryHistoryEntry {
        id: row.get(0)?,
        bot_id: row.get(1)?,
        action: row.get(2)?,
        summary: row.get(3)?,
        before_json: row.get(4)?,
        after_json: row.get(5)?,
        status: row.get(6)?,
        undone: undone_int != 0,
        created_at: row.get(8)?,
    })
}

fn map_orchestration_message_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<OrchestrationMessage> {
    let files_json: String = row.get(9)?;
    let created: String = row.get(12)?;
    let delivered: Option<String> = row.get(13)?;
    Ok(OrchestrationMessage {
        id: row.get(0)?,
        to_bot_id: row.get(1)?,
        from_bot_id: row.get(2)?,
        kind: row.get(3)?,
        outcome: row.get(4)?,
        subject: row.get(5)?,
        body: row.get(6)?,
        dispatch_id: row.get(7)?,
        reply_to_id: row.get(8)?,
        files_modified: serde_json::from_str(&files_json).unwrap_or_default(),
        report_path: row.get(10)?,
        status: row.get(11)?,
        created_at: parse_dt(&created),
        delivered_at: delivered.as_deref().map(parse_dt),
        origin_node_id: row.get(14)?,
        target_node_id: row.get(15)?,
    })
}

fn load_bot_rows(conn: &Connection) -> Result<Vec<BotState>, String> {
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

fn load_steps(conn: &Connection, bot_id: &str) -> Result<Vec<BotTimelineStep>, String> {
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

fn load_checkpoints(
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

fn load_annotations(conn: &Connection, bot_id: &str) -> Result<Vec<VisualAnnotation>, String> {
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

fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

impl Storage {
    // -----------------------------------------------------------------------
    // Pluggable Jobs & Job Sources
    // -----------------------------------------------------------------------

    pub fn list_job_sources(&self) -> Result<Vec<crate::jobs::JobSourceConfig>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, name, enabled, config_json, created_at, updated_at
                 FROM job_sources ORDER BY created_at ASC",
            )
            .map_err(|e| format!("Failed to prepare list_job_sources: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                let cfg_raw: String = r.get(4)?;
                let config = serde_json::from_str(&cfg_raw).unwrap_or_else(|_| serde_json::json!({}));
                Ok(crate::jobs::JobSourceConfig {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    name: r.get(2)?,
                    enabled: r.get::<_, i64>(3)? != 0,
                    config,
                    built_in: false,
                    writable: false,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                })
            })
            .map_err(|e| format!("Failed to query job_sources: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read job_source row: {e}"))
    }

    pub fn get_job_source(&self, id: &str) -> Result<Option<crate::jobs::JobSourceConfig>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, name, enabled, config_json, created_at, updated_at
                 FROM job_sources WHERE id = ?1",
            )
            .map_err(|e| format!("Failed to prepare get_job_source: {e}"))?;
        let mut rows = stmt
            .query_map(params![id], |r| {
                let cfg_raw: String = r.get(4)?;
                let config = serde_json::from_str(&cfg_raw).unwrap_or_else(|_| serde_json::json!({}));
                Ok(crate::jobs::JobSourceConfig {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    name: r.get(2)?,
                    enabled: r.get::<_, i64>(3)? != 0,
                    config,
                    built_in: false,
                    writable: false,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                })
            })
            .map_err(|e| format!("Failed to query job_source: {e}"))?;
        match rows.next() {
            Some(Ok(item)) => Ok(Some(item)),
            Some(Err(e)) => Err(format!("Failed to read job_source: {e}")),
            None => Ok(None),
        }
    }

    pub fn insert_job_source(&self, src: &crate::jobs::JobSourceConfig) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let cfg_json = serde_json::to_string(&src.config).unwrap_or_else(|_| "{}".into());
        conn.execute(
            "INSERT INTO job_sources (id, kind, name, enabled, config_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                src.id,
                src.kind,
                src.name,
                if src.enabled { 1 } else { 0 },
                cfg_json,
                src.created_at,
                src.updated_at
            ],
        )
        .map_err(|e| format!("Failed to insert job_source: {e}"))?;
        Ok(())
    }

    pub fn update_job_source(&self, src: &crate::jobs::JobSourceConfig) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let cfg_json = serde_json::to_string(&src.config).unwrap_or_else(|_| "{}".into());
        conn.execute(
            "UPDATE job_sources SET name = ?2, enabled = ?3, config_json = ?4, updated_at = ?5 WHERE id = ?1",
            params![
                src.id,
                src.name,
                if src.enabled { 1 } else { 0 },
                cfg_json,
                src.updated_at
            ],
        )
        .map_err(|e| format!("Failed to update job_source: {e}"))?;
        Ok(())
    }

    pub fn delete_job_source(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute("DELETE FROM job_sources WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete job_source: {e}"))?;
        Ok(())
    }

    pub fn list_local_jobs(&self) -> Result<Vec<crate::jobs::JobItem>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, source_id, external_id, title, description, status, priority,
                        labels_json, url, linked_bot_id, created_at, updated_at
                 FROM jobs ORDER BY updated_at DESC",
            )
            .map_err(|e| format!("Failed to prepare list_local_jobs: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                let status_raw: String = r.get(5)?;
                let priority_raw: String = r.get(6)?;
                let labels_raw: String = r.get(7)?;
                let labels: Vec<String> = serde_json::from_str(&labels_raw).unwrap_or_default();
                Ok(crate::jobs::JobItem {
                    id: r.get(0)?,
                    source_id: r.get(1)?,
                    source_kind: "local".into(),
                    source_name: "Local Todo".into(),
                    external_id: r.get(2)?,
                    title: r.get(3)?,
                    description: r.get(4)?,
                    status: crate::jobs::JobStatus::from_lossy(&status_raw),
                    priority: crate::jobs::JobPriority::from_lossy(&priority_raw),
                    labels,
                    url: r.get(8)?,
                    linked_bot_id: r.get(9)?,
                    writable: true,
                    created_at: r.get(10)?,
                    updated_at: r.get(11)?,
                })
            })
            .map_err(|e| format!("Failed to query jobs: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read job row: {e}"))
    }

    pub fn get_job(&self, id: &str) -> Result<Option<crate::jobs::JobItem>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, source_id, external_id, title, description, status, priority,
                        labels_json, url, linked_bot_id, created_at, updated_at
                 FROM jobs WHERE id = ?1",
            )
            .map_err(|e| format!("Failed to prepare get_job: {e}"))?;
        let mut rows = stmt
            .query_map(params![id], |r| {
                let status_raw: String = r.get(5)?;
                let priority_raw: String = r.get(6)?;
                let labels_raw: String = r.get(7)?;
                let labels: Vec<String> = serde_json::from_str(&labels_raw).unwrap_or_default();
                Ok(crate::jobs::JobItem {
                    id: r.get(0)?,
                    source_id: r.get(1)?,
                    source_kind: "local".into(),
                    source_name: "Local Todo".into(),
                    external_id: r.get(2)?,
                    title: r.get(3)?,
                    description: r.get(4)?,
                    status: crate::jobs::JobStatus::from_lossy(&status_raw),
                    priority: crate::jobs::JobPriority::from_lossy(&priority_raw),
                    labels,
                    url: r.get(8)?,
                    linked_bot_id: r.get(9)?,
                    writable: true,
                    created_at: r.get(10)?,
                    updated_at: r.get(11)?,
                })
            })
            .map_err(|e| format!("Failed to query job: {e}"))?;
        match rows.next() {
            Some(Ok(item)) => Ok(Some(item)),
            Some(Err(e)) => Err(format!("Failed to read job: {e}")),
            None => Ok(None),
        }
    }

    pub fn insert_job(&self, job: &crate::jobs::JobItem) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let labels_json = serde_json::to_string(&job.labels).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "INSERT INTO jobs (id, source_id, external_id, title, description, status, priority, labels_json, url, linked_bot_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                job.id,
                job.source_id,
                job.external_id,
                job.title,
                job.description,
                job.status.as_str(),
                job.priority.as_str(),
                labels_json,
                job.url,
                job.linked_bot_id,
                job.created_at,
                job.updated_at
            ],
        )
        .map_err(|e| format!("Failed to insert job: {e}"))?;
        Ok(())
    }

    pub fn update_job(&self, job: &crate::jobs::JobItem) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let labels_json = serde_json::to_string(&job.labels).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "UPDATE jobs SET title = ?2, description = ?3, status = ?4, priority = ?5, labels_json = ?6, linked_bot_id = ?7, updated_at = ?8 WHERE id = ?1",
            params![
                job.id,
                job.title,
                job.description,
                job.status.as_str(),
                job.priority.as_str(),
                labels_json,
                job.linked_bot_id,
                job.updated_at
            ],
        )
        .map_err(|e| format!("Failed to update job: {e}"))?;
        Ok(())
    }

    pub fn delete_job(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute("DELETE FROM jobs WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete job: {e}"))?;
        Ok(())
    }

    /// Marks any non-done local jobs linked to `bot_id` as `done`.
    pub fn complete_local_jobs_for_bot(&self, bot_id: &str) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE jobs SET status = 'done', updated_at = ?2 WHERE linked_bot_id = ?1 AND status != 'done'",
            params![bot_id, now],
        )
        .map_err(|e| format!("Failed to auto-complete linked jobs: {e}"))
    }

    // ─── Multi-source Inbound Channels ───────────────────────────────────────

    pub fn list_channels(&self) -> Result<Vec<crate::channels::ChannelConfig>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, name, enabled, config_json, created_at, updated_at
                 FROM channels ORDER BY created_at ASC",
            )
            .map_err(|e| format!("Failed to prepare list_channels: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                let config_json: String = row.get(4)?;
                let config = serde_json::from_str(&config_json).unwrap_or_else(|_| serde_json::json!({}));
                Ok(crate::channels::ChannelConfig {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    name: row.get(2)?,
                    enabled: row.get::<_, i64>(3)? != 0,
                    config,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            })
            .map_err(|e| format!("Failed to query channels: {e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("Failed to read channel row: {e}"))?);
        }
        Ok(out)
    }

    pub fn get_channel(&self, id: &str) -> Result<Option<crate::channels::ChannelConfig>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, name, enabled, config_json, created_at, updated_at
                 FROM channels WHERE id = ?1",
            )
            .map_err(|e| format!("Failed to prepare get_channel: {e}"))?;
        let mut rows = stmt
            .query_map(params![id], |row| {
                let config_json: String = row.get(4)?;
                let config = serde_json::from_str(&config_json).unwrap_or_else(|_| serde_json::json!({}));
                Ok(crate::channels::ChannelConfig {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    name: row.get(2)?,
                    enabled: row.get::<_, i64>(3)? != 0,
                    config,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            })
            .map_err(|e| format!("Failed to query channel: {e}"))?;
        match rows.next() {
            Some(Ok(c)) => Ok(Some(c)),
            Some(Err(e)) => Err(format!("Failed to read channel: {e}")),
            None => Ok(None),
        }
    }

    pub fn insert_channel(&self, ch: &crate::channels::ChannelConfig) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let cfg = serde_json::to_string(&ch.config).unwrap_or_else(|_| "{}".into());
        conn.execute(
            "INSERT INTO channels (id, kind, name, enabled, config_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                ch.id,
                ch.kind,
                ch.name,
                if ch.enabled { 1 } else { 0 },
                cfg,
                ch.created_at,
                ch.updated_at,
            ],
        )
        .map_err(|e| format!("Failed to insert channel: {e}"))?;
        Ok(())
    }

    pub fn update_channel(&self, ch: &crate::channels::ChannelConfig) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let cfg = serde_json::to_string(&ch.config).unwrap_or_else(|_| "{}".into());
        conn.execute(
            "UPDATE channels SET kind = ?2, name = ?3, enabled = ?4, config_json = ?5, updated_at = ?6
             WHERE id = ?1",
            params![
                ch.id,
                ch.kind,
                ch.name,
                if ch.enabled { 1 } else { 0 },
                cfg,
                ch.updated_at,
            ],
        )
        .map_err(|e| format!("Failed to update channel: {e}"))?;
        Ok(())
    }

    pub fn delete_channel(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let _ = conn.execute("DELETE FROM channel_bindings WHERE channel_id = ?1", params![id]);
        let _ = conn.execute("DELETE FROM channel_seen_messages WHERE channel_id = ?1", params![id]);
        conn.execute("DELETE FROM channels WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete channel: {e}"))?;
        Ok(())
    }

    pub fn list_channel_bindings(
        &self,
        channel_id: &str,
    ) -> Result<Vec<crate::channels::ChannelBinding>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT channel_id, external_chat_id, bot_id, last_user_id, last_message_id, updated_at
                 FROM channel_bindings WHERE channel_id = ?1 ORDER BY updated_at DESC",
            )
            .map_err(|e| format!("Failed to prepare list_channel_bindings: {e}"))?;
        let rows = stmt
            .query_map(params![channel_id], |row| {
                Ok(crate::channels::ChannelBinding {
                    channel_id: row.get(0)?,
                    external_chat_id: row.get(1)?,
                    bot_id: row.get(2)?,
                    last_user_id: row.get(3)?,
                    last_message_id: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })
            .map_err(|e| format!("Failed to query channel_bindings: {e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("Failed to read channel_binding row: {e}"))?);
        }
        Ok(out)
    }

    pub fn list_channel_bindings_for_bot(
        &self,
        bot_id: &str,
    ) -> Result<Vec<crate::channels::ChannelBinding>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT channel_id, external_chat_id, bot_id, last_user_id, last_message_id, updated_at
                 FROM channel_bindings WHERE bot_id = ?1 ORDER BY updated_at DESC",
            )
            .map_err(|e| format!("Failed to prepare list_channel_bindings_for_bot: {e}"))?;
        let rows = stmt
            .query_map(params![bot_id], |row| {
                Ok(crate::channels::ChannelBinding {
                    channel_id: row.get(0)?,
                    external_chat_id: row.get(1)?,
                    bot_id: row.get(2)?,
                    last_user_id: row.get(3)?,
                    last_message_id: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })
            .map_err(|e| format!("Failed to query channel_bindings_for_bot: {e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("Failed to read channel_binding row: {e}"))?);
        }
        Ok(out)
    }

    pub fn get_channel_binding(
        &self,
        channel_id: &str,
        external_chat_id: &str,
    ) -> Result<Option<crate::channels::ChannelBinding>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT channel_id, external_chat_id, bot_id, last_user_id, last_message_id, updated_at
                 FROM channel_bindings WHERE channel_id = ?1 AND external_chat_id = ?2",
            )
            .map_err(|e| format!("Failed to prepare get_channel_binding: {e}"))?;
        let mut rows = stmt
            .query_map(params![channel_id, external_chat_id], |row| {
                Ok(crate::channels::ChannelBinding {
                    channel_id: row.get(0)?,
                    external_chat_id: row.get(1)?,
                    bot_id: row.get(2)?,
                    last_user_id: row.get(3)?,
                    last_message_id: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })
            .map_err(|e| format!("Failed to query channel_binding: {e}"))?;
        match rows.next() {
            Some(Ok(b)) => Ok(Some(b)),
            Some(Err(e)) => Err(format!("Failed to read channel_binding: {e}")),
            None => Ok(None),
        }
    }

    pub fn upsert_channel_binding(
        &self,
        binding: &crate::channels::ChannelBinding,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO channel_bindings (channel_id, external_chat_id, bot_id, last_user_id, last_message_id, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(channel_id, external_chat_id) DO UPDATE SET
                bot_id = excluded.bot_id,
                last_user_id = excluded.last_user_id,
                last_message_id = excluded.last_message_id,
                updated_at = excluded.updated_at",
            params![
                binding.channel_id,
                binding.external_chat_id,
                binding.bot_id,
                binding.last_user_id,
                binding.last_message_id,
                binding.updated_at,
            ],
        )
        .map_err(|e| format!("Failed to upsert channel_binding: {e}"))?;
        Ok(())
    }

    pub fn delete_channel_binding(
        &self,
        channel_id: &str,
        external_chat_id: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "DELETE FROM channel_bindings WHERE channel_id = ?1 AND external_chat_id = ?2",
            params![channel_id, external_chat_id],
        )
        .map_err(|e| format!("Failed to delete channel_binding: {e}"))?;
        Ok(())
    }

    /// Inserts `(channel_id, external_msg_id)` into `channel_seen_messages`.
    /// Returns `Ok(true)` if this message is new, or `Ok(false)` if it was already processed.
    pub fn mark_channel_message_seen(
        &self,
        channel_id: &str,
        external_msg_id: &str,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let now = Utc::now().to_rfc3339();
        let inserted = conn
            .execute(
                "INSERT OR IGNORE INTO channel_seen_messages (channel_id, external_msg_id, created_at)
                 VALUES (?1, ?2, ?3)",
                params![channel_id, external_msg_id, now],
            )
            .map_err(|e| format!("Failed to record seen channel message: {e}"))?;
        Ok(inserted > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_and_restores_bots_orchestration_steps_and_annotations() {
        let store = Storage::open_in_memory().unwrap();
        let now = Utc::now();
        let bot = BotState {
            id: "bot-1".into(),
            node_id: None,
            name: "UI-Polisher".into(),
            goal: "Fix header alignment".into(),
            runtime: AgentRuntime::ClaudeCode,
            model: Some("claude-sonnet-4-6".into()),
            sandbox_mode: SandboxMode::AutoApprove,
            coordinator_mode: CoordinatorMode::Strict,
            status: BotStatus::Coding,
            summary: "Editing header.tsx".into(),
            parent_bot_id: Some("lead-0".into()),
            depends_on: vec!["api-bot".into()],
            repo_path: "/tmp/repo".into(),
            workdir: "/tmp/repo/.flock/worktrees/bot-1".into(),
            branch: Some("flock/bot-1".into()),
            is_worktree: true,
            preview_url: "http://localhost:5173".into(),
            cdp_connected: false,
            cdp_port: None,
            pending_approval: None,
            rate_limited: false,
            diff_files: 0,
            diff_additions: 0,
            diff_deletions: 0,
            queued_prompts: vec![],
            streaming_thought: None,
            streaming_reply: None,
            context_tokens: 0,
            context_window: crate::protocol::default_context_window(),
            context_window_override: Some(400_000),
            reasoning_effort: crate::protocol::ReasoningEffort::High,
            model_config_values: Default::default(),
            steps: vec![],
            steps_total: 0,
            steps_has_more: false,
            hibernated: false,
            resuming: false,
            checkpoints: vec![],
            annotations: vec![],
            bot_highlights: vec![],
            created_at: now,
            updated_at: now,
        };

        store.upsert_bot(&bot).unwrap();
        store
            .insert_step(
                "bot-1",
                &BotTimelineStep {
                    id: "step-1".into(),
                    kind: "user".into(),
                    text: "Fix header alignment".into(),
                    attachments: vec![],
                    reply_to: None,
                    timestamp: now,
                },
            )
            .unwrap();
        store
            .insert_annotation(
                "bot-1",
                &VisualAnnotation {
                    id: "ann-1".into(),
                    rect: NormalizedRect {
                        x: 0.1,
                        y: 0.2,
                        width: 0.3,
                        height: 0.1,
                    },
                    note: "Move left by 8px".into(),
                    url: Some("http://localhost:5173".into()),
                    selector: Some("header > nav".into()),
                    element_text: Some("Home".into()),
                    screenshot_path: None,
                    console_errors: vec!["TypeError: undefined".into()],
                    created_at: now,
                },
            )
            .unwrap();

        let restored = store.load_all_bots().unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].name, "UI-Polisher");
        assert_eq!(restored[0].parent_bot_id.as_deref(), Some("lead-0"));
        assert_eq!(restored[0].depends_on, vec!["api-bot"]);
        assert_eq!(restored[0].status, BotStatus::Idle);
        assert_eq!(restored[0].steps.len(), 1);
        assert_eq!(restored[0].annotations.len(), 1);

        let mut bot_with_queue = restored[0].clone();
        bot_with_queue.queued_prompts.push(crate::protocol::QueuedPrompt {
            id: "q-1".into(),
            text: "Follow up while active".into(),
            created_at: now,
        });
        store.upsert_bot(&bot_with_queue).unwrap();
        let restored2 = store.load_all_bots().unwrap();
        assert_eq!(restored2[0].queued_prompts.len(), 1);
        assert_eq!(restored2[0].queued_prompts[0].text, "Follow up while active");

        store.delete_bot("bot-1").unwrap();
        assert!(store.load_all_bots().unwrap().is_empty());
    }

    #[test]
    fn load_all_bots_summary_and_keyset_step_pagination() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Storage::open(&tmp.path().join("flock.db")).unwrap();
        let base_ts = Utc::now();

        let bot = BotState {
            id: "bot-lazy".into(),
            node_id: None,
            name: "Lazy-Bot".into(),
            goal: "Verify lazy step loading".into(),
            runtime: AgentRuntime::ClaudeCode,
            model: None,
            sandbox_mode: SandboxMode::Standard,
            coordinator_mode: CoordinatorMode::Auto,
            status: BotStatus::Done,
            summary: "Done".into(),
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: "/tmp/repo".into(),
            workdir: "/tmp/repo".into(),
            branch: "main".into(),
            is_worktree: false,
            preview_url: None,
            cdp_connected: false,
            cdp_port: None,
            pending_approval: None,
            rate_limited: false,
            diff_files: 0,
            diff_additions: 0,
            diff_deletions: 0,
            queued_prompts: vec![],
            streaming_thought: None,
            streaming_reply: None,
            context_tokens: 0,
            context_window: 200_000,
            context_window_override: None,
            reasoning_effort: crate::protocol::ReasoningEffort::Auto,
            model_config_values: std::collections::HashMap::new(),
            steps: vec![],
            steps_total: 0,
            steps_has_more: false,
            hibernated: false,
            resuming: false,
            checkpoints: vec![],
            annotations: vec![],
            bot_highlights: vec![],
            created_at: base_ts,
            updated_at: base_ts,
        };
        store.upsert_bot(&bot).unwrap();
        for i in 0..5 {
            store
                .insert_step(
                    "bot-lazy",
                    &BotTimelineStep {
                        id: format!("s-{i}"),
                        kind: "bot".into(),
                        text: format!("message {i}"),
                        attachments: vec![],
                        reply_to: None,
                        timestamp: base_ts + chrono::Duration::seconds(i as i64),
                    },
                )
                .unwrap();
        }

        let summary = store.load_all_bots_summary().unwrap();
        assert_eq!(summary.len(), 1);
        assert!(summary[0].steps.is_empty());
        assert_eq!(summary[0].steps_total, 5);
        assert!(summary[0].steps_has_more);

        let latest = store.load_bot_steps_page("bot-lazy", None, 2).unwrap();
        assert_eq!(latest.total, 5);
        assert!(latest.has_more);
        assert_eq!(
            latest.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s-3", "s-4"]
        );

        let older = store.load_bot_steps_page("bot-lazy", Some("s-3"), 2).unwrap();
        assert_eq!(older.total, 5);
        assert!(older.has_more);
        assert_eq!(
            older.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s-1", "s-2"]
        );

        let oldest = store.load_bot_steps_page("bot-lazy", Some("s-1"), 2).unwrap();
        assert_eq!(oldest.total, 5);
        assert!(!oldest.has_more);
        assert_eq!(
            oldest.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s-0"]
        );

        let missing = store
            .load_bot_steps_page("bot-lazy", Some("unknown"), 2)
            .unwrap();
        assert!(missing.steps.is_empty());
        assert!(!missing.has_more);
    }
}
