use super::*;

impl BotManager {
    pub fn list_mcp_servers(&self) -> Vec<crate::extensions::McpServerConfig> {
        let mut servers = vec![crate::extensions::builtin_flock_mcp(self.daemon_port)];
        if let Ok(user_servers) = self.storage.load_mcp_servers() {
            servers.extend(user_servers);
        }
        servers
    }

    /// Returns MCP servers for internal runtime/ACP/probe execution.
    /// Injects the daemon access token into built-in `flock-core` so authenticated
    /// Hubs do not return 401 during CLI MCP initialization. Never expose this via REST.
    pub fn list_mcp_servers_for_runtime(&self) -> Vec<crate::extensions::McpServerConfig> {
        let mut servers = self.list_mcp_servers();
        let token = self
            .daemon_auth_token
            .lock()
            .ok()
            .and_then(|g| g.clone());
        if let Some(tok) = token {
            if let Some(builtin) = servers.iter_mut().find(|s| s.id == "builtin-flock-mcp") {
                builtin
                    .headers
                    .entry("Authorization".to_string())
                    .or_insert_with(|| format!("Bearer {tok}"));
            }
        }
        servers
    }

    pub fn create_mcp_server(
        &self,
        req: crate::extensions::CreateMcpServerRequest,
    ) -> Result<crate::extensions::McpServerConfig, String> {
        if req.name.trim().is_empty() {
            return Err("MCP server name is required".into());
        }
        let srv = crate::extensions::make_mcp_server(req);
        self.storage.upsert_mcp_server(&srv)?;
        Ok(srv)
    }

    pub fn update_mcp_server(
        &self,
        id: &str,
        req: crate::extensions::UpdateMcpServerRequest,
    ) -> Result<crate::extensions::McpServerConfig, String> {
        let mut servers = self.storage.load_mcp_servers()?;
        let srv = servers
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| format!("MCP server not found: {id}"))?;
        if let Some(name) = req.name {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                srv.name = trimmed.to_string();
            }
        }
        if let Some(transport) = req.transport {
            srv.transport = if transport == "http" {
                "http".into()
            } else {
                "stdio".into()
            };
        }
        if let Some(cmd) = req.command {
            srv.command = if cmd.trim().is_empty() {
                None
            } else {
                Some(cmd.trim().to_string())
            };
        }
        if let Some(args) = req.args {
            srv.args = args;
        }
        if let Some(url) = req.url {
            srv.url = if url.trim().is_empty() {
                None
            } else {
                Some(url.trim().to_string())
            };
        }
        if let Some(env) = req.env {
            srv.env = env;
        }
        if let Some(headers) = req.headers {
            srv.headers = headers;
        }
        if let Some(enabled) = req.enabled {
            srv.enabled = enabled;
        }
        self.storage.upsert_mcp_server(srv)?;
        Ok(srv.clone())
    }

    pub fn export_mcp_json(&self) -> serde_json::Value {
        let servers = self.storage.load_mcp_servers().unwrap_or_default();
        crate::extensions::export_mcp_json(&servers)
    }

    pub fn replace_mcp_servers_from_json(
        &self,
        doc: serde_json::Value,
    ) -> Result<Vec<crate::extensions::McpServerConfig>, String> {
        let parsed = crate::extensions::parse_mcp_json(&doc)?;
        let existing = self.storage.load_mcp_servers().unwrap_or_default();

        let incoming_names: std::collections::HashSet<String> =
            parsed.iter().map(|e| e.name.clone()).collect();

        // Remove servers deleted from mcp.json
        for old in &existing {
            if !incoming_names.contains(&old.name) {
                let _ = self.storage.delete_mcp_server(&old.id);
            }
        }

        // Upsert remaining / new servers preserving existing IDs by name
        for entry in parsed {
            let prev = existing.iter().find(|s| s.name == entry.name);
            let cfg = crate::extensions::McpServerConfig {
                id: prev
                    .map(|p| p.id.clone())
                    .unwrap_or_else(|| Uuid::new_v4().to_string()),
                name: entry.name,
                transport: entry.transport,
                command: entry.command,
                args: entry.args,
                url: entry.url,
                env: entry.env,
                headers: entry.headers,
                enabled: entry.enabled,
                builtin: false,
                created_at: prev.map(|p| p.created_at).unwrap_or_else(Utc::now),
            };
            self.storage.upsert_mcp_server(&cfg)?;
        }

        Ok(self.list_mcp_servers())
    }

    pub async fn probe_mcp_server(
        &self,
        id: &str,
    ) -> Result<crate::extensions::McpProbeResult, String> {
        let servers = self.list_mcp_servers_for_runtime();
        let srv = servers
            .into_iter()
            .find(|s| s.id == id)
            .ok_or_else(|| format!("MCP server not found: {id}"))?;
        Ok(crate::extensions::probe_mcp_server(&srv).await)
    }

    pub fn delete_mcp_server(&self, id: &str) -> Result<(), String> {
        self.storage.delete_mcp_server(id)
    }

    pub fn list_skills(&self, repo_path: Option<&PathBuf>) -> Vec<crate::extensions::SkillConfig> {
        let mut skills: Vec<crate::extensions::SkillConfig> = Vec::new();
        let mut seen_names: HashSet<String> = HashSet::new();

        // 1. Project-local workspace skills (.agents/skills, .flock/skills, .claude/skills, .cursor/skills, .codex/skills, .codebuddy/skills)
        if let Some(rp) = repo_path {
            for ws_skill in crate::extensions::discover_workspace_skills(rp) {
                if seen_names.insert(ws_skill.name.to_ascii_lowercase()) {
                    skills.push(ws_skill);
                }
            }
        }

        // 2. Flock-managed SQLite skills (user + builtin), enriched with canonical `.agents/skills` path when materialized
        let canonical_home = dirs::home_dir().map(|h| h.join(".agents").join("skills"));
        for mut sk in self.storage.load_skills().unwrap_or_default() {
            if seen_names.insert(sk.name.to_ascii_lowercase()) {
                if sk.path.is_none() {
                    if let Some(root) = &canonical_home {
                        let slug = crate::extensions::skill_slug(&sk.name);
                        let candidate = root.join(slug).join("SKILL.md");
                        if candidate.is_file() {
                            sk.path = Some(candidate.to_string_lossy().to_string());
                        }
                    }
                }
                skills.push(sk);
            }
        }

        // 3. Global skills discovered from ~/.agents/skills and installed CLI provider roots (canonicalize-deduped)
        for global_skill in crate::extensions::discover_global_skills() {
            if seen_names.insert(global_skill.name.to_ascii_lowercase()) {
                skills.push(global_skill);
            }
        }

        skills
    }

    pub fn create_skill(
        &self,
        req: crate::extensions::CreateSkillRequest,
    ) -> Result<crate::extensions::SkillConfig, String> {
        if req.name.trim().is_empty() || req.instructions.trim().is_empty() {
            return Err("Skill name and instructions are required".into());
        }
        let mut sk = crate::extensions::make_skill(req);
        if let Some(path) = crate::extensions::sync_skill_to_canonical_and_providers(&sk) {
            sk.path = Some(path.to_string_lossy().to_string());
        }
        self.storage.upsert_skill(&sk)?;
        Ok(sk)
    }

    pub fn update_skill(
        &self,
        id: &str,
        req: crate::extensions::UpdateSkillRequest,
    ) -> Result<crate::extensions::SkillConfig, String> {
        let mut skills = self.storage.load_skills()?;
        let sk = skills
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| format!("Skill not found: {id}"))?;
        let old_name = sk.name.clone();
        if let Some(name) = req.name.filter(|s| !s.trim().is_empty()) {
            sk.name = name.trim().to_lowercase().replace(' ', "-");
        }
        if let Some(desc) = req.description {
            sk.description = desc.trim().to_string();
        }
        if let Some(instr) = req.instructions {
            sk.instructions = instr.trim().to_string();
        }
        if let Some(enabled) = req.enabled {
            sk.enabled = enabled;
        }
        if old_name != sk.name {
            crate::extensions::remove_skill_from_canonical_and_providers(&old_name);
        }
        sk.path = crate::extensions::sync_skill_to_canonical_and_providers(sk)
            .map(|p| p.to_string_lossy().to_string());
        self.storage.upsert_skill(sk)?;
        Ok(sk.clone())
    }

    pub fn delete_skill(&self, id: &str) -> Result<(), String> {
        if let Ok(skills) = self.storage.load_skills() {
            if let Some(sk) = skills.into_iter().find(|s| s.id == id) {
                crate::extensions::remove_skill_from_canonical_and_providers(&sk.name);
            }
        }
        self.storage.delete_skill(id)
    }

    pub(super) async fn expand_prompt_mentions(
        &self,
        bot_id: &str,
        repo_path: &PathBuf,
        workdir: &Path,
        raw_text: &str,
    ) -> String {
        if !raw_text.contains('@') {
            return raw_text.to_string();
        }
        let skills = self.list_skills(Some(repo_path));
        let bots_meta: Vec<(String, String, Option<String>)> = {
            let map = self.bots.read().await;
            map.values()
                .map(|e| (e.state.name.clone(), e.state.summary.clone(), e.state.branch.clone()))
                .collect()
        };
        let diff_excerpt = if raw_text.contains("@diff") {
            self.get_diff(bot_id).await.ok().map(|d| d.unified_diff)
        } else {
            None
        };
        let console_errors = if raw_text.contains("@errors") {
            self.get_browser_errors(bot_id).await.unwrap_or_default()
        } else {
            vec![]
        };

        crate::extensions::expand_mentions(
            raw_text,
            workdir,
            &skills,
            &bots_meta,
            diff_excerpt.as_deref(),
            &console_errors,
        )
    }

}
