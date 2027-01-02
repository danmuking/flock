use super::*;

impl Storage {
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

}
