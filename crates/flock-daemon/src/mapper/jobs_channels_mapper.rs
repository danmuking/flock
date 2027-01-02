use super::*;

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

