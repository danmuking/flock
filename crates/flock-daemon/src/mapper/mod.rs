mod bot_mapper;
mod extensions_mapper;
mod jobs_channels_mapper;
mod memory_settings_mapper;
mod orchestration_mapper;
#[cfg(test)]
mod tests;

use bot_mapper::*;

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


