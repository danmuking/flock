use super::*;

impl Storage {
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

}
