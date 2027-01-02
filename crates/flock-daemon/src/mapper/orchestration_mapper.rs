use super::*;

impl Storage {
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

pub(super) fn map_dispatch_row(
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

pub(super) fn map_orchestration_message_row(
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

