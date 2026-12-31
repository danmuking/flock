use super::*;
use std::future::Future;
use std::pin::Pin;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Cross-node relay abstraction injected into `BotManager` (backed by `NodeHub` in server/hybrid mode).
pub trait OrchestrationRelay: Send + Sync {
    /// Identifier of the local daemon node (e.g. `"hub"` or `"macbook"`).
    fn self_node_id(&self) -> String;

    /// Returns `Some(node_id)` if `bot_id` is owned by a remote node (or `"hub"` when on upstream),
    /// or `None` if it should be treated as local/unknown.
    fn resolve_bot_owner<'a>(&'a self, bot_id: &'a str) -> BoxFuture<'a, Option<String>>;

    /// Returns true if `bot_id` is known on any connected remote node or upstream Hub.
    fn bot_exists<'a>(&'a self, bot_id: &'a str) -> BoxFuture<'a, bool>;

    /// Delivers a persisted orchestration message across the node boundary.
    fn deliver<'a>(&'a self, msg: &'a OrchestrationMessage) -> BoxFuture<'a, Result<(), String>>;

    /// Fetches inbox messages for a Bot owned by another node.
    fn fetch_inbox<'a>(
        &'a self,
        bot_id: &'a str,
        pending_only: bool,
        limit: usize,
    ) -> BoxFuture<'a, Result<Vec<OrchestrationMessage>, String>>;

    /// Fetches a single orchestration message by ID from another node (for cross-node reply).
    fn get_message<'a>(
        &'a self,
        message_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<OrchestrationMessage>, String>>;
}

impl BotManager {
    /// Returns true if the runtime supports native session resumption (`--resume <cli_session_id>`).
    pub fn is_resumable_runtime(runtime: &AgentRuntime) -> bool {
        matches!(
            runtime,
            AgentRuntime::ClaudeCode
                | AgentRuntime::Codex
                | AgentRuntime::CodeBuddy
                | AgentRuntime::CursorCli
                | AgentRuntime::GeminiCli
        )
    }

    /// Atomically claims an idle/settled Worker Bot for a follow-up dispatch turn,
    /// reusing its existing git worktree, branch, and persisted `cli_session_id` (`--resume`).
    ///
    /// `target_id` may be either a `worker_bot_id` OR a previous `dispatch_id`.
    /// Rejects with `"CONFLICT: ..."` if the worker is currently running an active turn.
    pub async fn claim_dispatch_follow_up(
        &self,
        target_id: &str,
        prompt: String,
        from_bot_id: Option<String>,
    ) -> Result<crate::protocol::BotDispatchSummary, String> {
        let trimmed = prompt.trim().to_string();
        if trimmed.is_empty() {
            return Err("Follow-up dispatch prompt cannot be empty".into());
        }
        if let GuardDecision::Block { reason } = evaluate_command(&trimmed) {
            return Err(reason);
        }

        // Resolve target_id -> worker_bot_id (supports passing either worker_bot_id or dispatch_id)
        let worker_bot_id = {
            let map = self.bots.read().await;
            if map.contains_key(target_id) {
                target_id.to_string()
            } else {
                drop(map);
                match self.storage.get_dispatch(target_id)? {
                    Some(d) => d.worker_bot_id,
                    None => {
                        return Err(format!(
                            "Worker or dispatch '{target_id}' not found"
                        ))
                    }
                }
            }
        };

        // Atomic claim under write lock so concurrent follow-ups cannot double-dispatch
        let (dispatch, worker_prompt) = {
            let mut map = self.bots.write().await;
            let Some(entry) = map.get_mut(&worker_bot_id) else {
                return Err(format!("Worker Bot '{worker_bot_id}' not found"));
            };
            if entry.state.status.is_active() {
                return Err(format!(
                    "CONFLICT: Worker '{}' is currently busy with active dispatch {}",
                    entry.state.name, entry.dispatch_id
                ));
            }

            let new_dispatch_id = format!("disp-{}", &Uuid::new_v4().to_string()[..8]);
            let parent_id = from_bot_id
                .clone()
                .or_else(|| entry.state.parent_bot_id.clone());
            let valid_sid = entry
                .cli_session_id
                .as_deref()
                .filter(|s| crate::protocol::is_safe_cli_session_id(s))
                .map(|s| s.to_string());
            let reused_session =
                valid_sid.is_some() && Self::is_resumable_runtime(&entry.state.runtime);

            entry.dispatch_id = new_dispatch_id.clone();
            entry.notified_parent = false;
            entry.state.status = BotStatus::Thinking;
            entry.state.summary = format!("Follow-up: {}", truncate(&trimmed, 72));
            entry.state.updated_at = Utc::now();
            let _ = self.storage.upsert_bot(&entry.state);
            self.emit_bot_updated(&entry.state);

            let record = crate::protocol::BotDispatchSummary {
                id: new_dispatch_id.clone(),
                parent_bot_id: parent_id.clone(),
                worker_bot_id: worker_bot_id.clone(),
                prompt: trimmed.clone(),
                status: "active".into(),
                outcome: None,
                summary: String::new(),
                reused_session,
                cli_session_id: valid_sid.clone(),
                liveness: "active".into(),
                resume_available: reused_session,
                work_links: entry
                    .state
                    .branch
                    .as_ref()
                    .map(|b| vec![format!("branch:{b}")])
                    .unwrap_or_default(),
                created_at: Utc::now().to_rfc3339(),
                settled_at: None,
            };

            let _ = self.storage.insert_dispatch(&record);
            let _ = self.events.send(ServerEvent::DispatchUpdated {
                dispatch: record.clone(),
            });

            let follow_up_prompt = format!(
                "[FOLLOW-UP DISPATCH {new_dispatch_id} — reusing existing workspace & session]\n\
                 {trimmed}\n\n\
                 When finished, summarize your changes concisely (Flock will automatically report dispatch {new_dispatch_id} back to your Lead Bot)."
            );

            (record, follow_up_prompt)
        };

        // Send message to the existing worker (uses `--resume <cli_session_id>` + same worktree!).
        // Pass `skip_active_queue = true` because we just atomically claimed this idle worker
        // and transitioned it to `Thinking` above to fence concurrent follow-ups.
        if let Err(err) = self
            .send_message_internal(&worker_bot_id, worker_prompt, vec![], None, true)
            .await
        {
            {
                let mut map = self.bots.write().await;
                if let Some(entry) = map.get_mut(&worker_bot_id) {
                    entry.state.status = BotStatus::Error;
                    entry.state.summary = format!("Follow-up failed: {}", truncate(&err, 80));
                    entry.state.updated_at = Utc::now();
                    let _ = self.storage.upsert_bot(&entry.state);
                    self.emit_bot_updated(&entry.state);
                }
            }
            let _ = self.storage.settle_dispatch(
                &dispatch.id,
                "failed",
                Some("error"),
                &err,
                dispatch.cli_session_id.as_deref(),
            );
            return Err(err);
        }

        Ok(dispatch)
    }

    /// Builds a compact roster of idle/done child workers owned by `lead_bot_id` so the Lead Bot
    /// naturally reuses existing workers via `flock_dispatch_send` instead of spawning duplicates.
    pub(super) async fn build_reusable_workers_context(&self, lead_bot_id: &str) -> Option<String> {
        let map = self.bots.read().await;
        let mut candidates: Vec<_> = map
            .values()
            .filter(|entry| {
                entry.state.parent_bot_id.as_deref() == Some(lead_bot_id)
                    && !entry.state.status.is_active()
            })
            .collect();
        if candidates.is_empty() {
            return None;
        }
        candidates.sort_by_key(|a| std::cmp::Reverse(a.state.updated_at));
        candidates.truncate(8);

        let mut lines = vec![
            "[REUSABLE WORKER BOTS — prefer `flock_dispatch_send(target_id, prompt)` for follow-up work on these workers instead of `flock_spawn_bot`]:".to_string(),
        ];
        for entry in candidates {
            let b = &entry.state;
            let branch = b.branch.as_deref().unwrap_or("-");
            let resumable = entry.cli_session_id.is_some();
            let summary = truncate(&b.summary, 96);
            lines.push(format!(
                "- {} (id={}, status={}, branch={}, resumable={}): {}",
                b.name,
                b.id,
                b.status.as_str(),
                branch,
                resumable,
                summary
            ));
        }
        Some(lines.join("\n"))
    }

    /// Lists durable dispatches for a Bot (as worker or parent) with derived live `liveness`
    /// and `resume_available` flags.
    pub async fn list_bot_dispatches(
        &self,
        bot_id: &str,
        limit: usize,
    ) -> Result<Vec<crate::protocol::BotDispatchSummary>, String> {
        let mut list = self.storage.list_dispatches_for_bot(bot_id, limit)?;
        let map = self.bots.read().await;
        for d in &mut list {
            if let Some(entry) = map.get(&d.worker_bot_id) {
                let has_sid = entry
                    .cli_session_id
                    .as_deref()
                    .is_some_and(crate::protocol::is_safe_cli_session_id);
                let resumable = has_sid && Self::is_resumable_runtime(&entry.state.runtime);
                d.resume_available = resumable;
                if entry.cli_session_id.is_some() {
                    d.cli_session_id = entry.cli_session_id.clone();
                }
                d.liveness = if entry.state.status.is_active() && entry.dispatch_id == d.id {
                    "active".into()
                } else if entry.acp.is_none() && entry.pty.is_none() && resumable {
                    "hibernated".into()
                } else if d.status == "settled" {
                    "settled".into()
                } else {
                    d.status.clone()
                };
            } else {
                d.liveness = "stale".into();
                d.resume_available = false;
            }
        }
        Ok(list)
    }

    /// Default idle window before hibernating a settled Bot's ACP/PTY child process.
    /// Matches Orca's `DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES = 30`.
    pub const DEFAULT_IDLE_HIBERNATE_MINUTES: usize = 30;
    /// Sweep interval in seconds. Matches Orca's `STRUCTURED_AGENT_SESSION_IDLE_SWEEP_INTERVAL_MS = 5 * 60_000`.
    pub const IDLE_HIBERNATE_SWEEP_INTERVAL_SECS: u64 = 5 * 60;

    /// Current idle hibernation timeout in minutes (`0` = never hibernate).
    pub fn idle_hibernate_minutes(&self) -> usize {
        self.idle_hibernate_minutes.load(Ordering::Relaxed)
    }

    /// Shorter idle threshold (minutes) for settled Bots that no client is currently viewing
    /// (matches Orca's `release()` early-stop behavior).
    pub const UNVIEWED_EARLY_RELEASE_MINUTES: usize = 5;

    /// Updates the idle hibernation timeout in minutes (`0` = never hibernate) and persists to SQLite.
    pub fn set_idle_hibernate_minutes(&self, minutes: usize) {
        let clamped = minutes.min(10_080);
        self.idle_hibernate_minutes
            .store(clamped, Ordering::Relaxed);
        let _ = self
            .storage
            .set_app_setting("idle_hibernate_minutes", &clamped.to_string());
        info!("Updated idle Bot hibernation timeout to {clamped}m (0 = never)");
    }

    /// Hibernates an idle, settled Bot by releasing its live ACP/PTY child process while
    /// preserving its persisted `cli_session_id` and worktree for seamless `session/resume` /
    /// `session/load` / `--resume`.
    /// Returns `Ok(true)` if a live process was hibernated, `Ok(false)` if not eligible.
    pub async fn hibernate_bot(&self, bot_id: &str) -> Result<bool, String> {
        let mut map = self.bots.write().await;
        if !map.contains_key(bot_id) {
            return Err(format!("Bot '{bot_id}' not found"));
        }
        // Orca-aligned safety guard: never stop a parent Bot while child/background work is active
        // or awaiting user input.
        let has_active_child = map.values().any(|child| {
            child.state.parent_bot_id.as_deref() == Some(bot_id)
                && (child.state.status.is_active()
                    || matches!(child.state.status, BotStatus::NeedsInput | BotStatus::Queued))
        });
        if has_active_child {
            return Ok(false);
        }

        let Some(entry) = map.get_mut(bot_id) else {
            return Err(format!("Bot '{bot_id}' not found"));
        };
        let is_settled = matches!(entry.state.status, BotStatus::Done | BotStatus::Idle);
        let has_valid_sid = entry
            .cli_session_id
            .as_deref()
            .is_some_and(crate::protocol::is_safe_cli_session_id);
        let has_pending_perm = entry
            .acp
            .as_ref()
            .is_some_and(|acp| acp.has_pending_permission());
        if !is_settled
            || has_pending_perm
            || !Self::is_resumable_runtime(&entry.state.runtime)
            || !has_valid_sid
            || (entry.acp.is_none() && entry.pty.is_none())
        {
            return Ok(false);
        }

        if let Some(acp) = entry.acp.take() {
            acp.terminate();
        }
        entry.pty = None;
        entry.state.hibernated = true;
        entry.state.resuming = false;
        self.emit_bot_updated(&entry.state);
        info!(
            "Hibernated idle Bot '{}' ({}) — preserved cli_session_id for resume/load",
            entry.state.name, bot_id
        );
        Ok(true)
    }

    /// Runs a single Orca-aligned idle hibernation sweep pass and returns the list of
    /// Bot IDs that were hibernated. Also sweeps idle servers in `acp_pool` and `warm_sidecar_pool`.
    pub async fn run_idle_hibernation_sweep(&self, now: chrono::DateTime<Utc>) -> Vec<String> {
        let mono_now = std::time::Instant::now();
        let _ = self.acp_pool.sweep_idle(mono_now);
        let _ = self.warm_sidecar_pool.sweep_idle(mono_now);

        let idle_mins = self.idle_hibernate_minutes();
        if idle_mins == 0 {
            return Vec::new();
        }
        let any_viewed = self.has_any_viewed_bots();
        let early_mins = idle_mins.min(Self::UNVIEWED_EARLY_RELEASE_MINUTES);
        let default_cutoff = now - chrono::Duration::minutes(idle_mins as i64);
        let early_cutoff = now - chrono::Duration::minutes(early_mins as i64);
        let candidates: Vec<String> = {
            let map = self.bots.read().await;
            let parents_with_active_children: std::collections::HashSet<&str> = map
                .values()
                .filter(|child| {
                    child.state.status.is_active()
                        || matches!(child.state.status, BotStatus::NeedsInput | BotStatus::Queued)
                })
                .filter_map(|child| child.state.parent_bot_id.as_deref())
                .collect();

            map.values()
                .filter(|e| {
                    let cutoff = if any_viewed && !self.is_bot_viewed(&e.state.id) {
                        early_cutoff
                    } else {
                        default_cutoff
                    };
                    matches!(e.state.status, BotStatus::Done | BotStatus::Idle)
                        && e.state.updated_at <= cutoff
                        && (e.acp.is_some() || e.pty.is_some())
                        && !e
                            .acp
                            .as_ref()
                            .is_some_and(|acp| acp.has_pending_permission())
                        && !parents_with_active_children.contains(e.state.id.as_str())
                        && Self::is_resumable_runtime(&e.state.runtime)
                        && e.cli_session_id
                            .as_deref()
                            .is_some_and(crate::protocol::is_safe_cli_session_id)
                })
                .map(|e| e.state.id.clone())
                .collect()
        };

        let mut hibernated = Vec::new();
        for id in candidates {
            if matches!(self.hibernate_bot(&id).await, Ok(true)) {
                hibernated.push(id);
            }
        }
        hibernated
    }

    /// Spawns a 5-minute background scanner (matching Orca's idle sweep) that reads
    /// `idle_hibernate_minutes()` on every tick so settings changes apply live without restart.
    pub fn spawn_idle_hibernation_loop(&self) {
        let manager = self.clone();
        let initial_mins = self.idle_hibernate_minutes();
        info!(
            "Idle Bot hibernation sweep enabled (threshold: {}m, 0=never, scan every {}s)",
            initial_mins,
            Self::IDLE_HIBERNATE_SWEEP_INTERVAL_SECS
        );
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(
                Self::IDLE_HIBERNATE_SWEEP_INTERVAL_SECS,
            ));
            ticker.tick().await;
            loop {
                ticker.tick().await;
                let _ = manager.run_idle_hibernation_sweep(Utc::now()).await;
            }
        });
    }

    /// Scans all `Queued` Bots in FIFO order and starts any whose upstream dependencies are
    /// satisfied while respecting `max_concurrency`.
    pub async fn schedule_queued_bots(&self) {
        let limit = self.max_concurrency();
        let to_start: Vec<(String, Option<String>)> = {
            let map = self.bots.read().await;
            let mut active_count = map.values().filter(|e| e.state.status.is_active()).count();
            if active_count >= limit {
                return;
            }

            let mut queued: Vec<&LiveBotEntry> = map
                .values()
                .filter(|e| e.state.status == BotStatus::Queued)
                .collect();
            queued.sort_by_key(|a| a.state.created_at);

            let mut ready = Vec::new();
            for entry in queued {
                if active_count >= limit {
                    break;
                }

                let deps_satisfied = entry.state.depends_on.iter().all(|dep_id| {
                    map.get(dep_id)
                        .map(|d| d.state.status == BotStatus::Done)
                        .unwrap_or(true)
                });

                if deps_satisfied {
                    let handoff = if entry.state.depends_on.is_empty() {
                        None
                    } else {
                        let summaries: Vec<String> = entry
                            .state
                            .depends_on
                            .iter()
                            .filter_map(|dep_id| map.get(dep_id))
                            .map(|d| {
                                let br = d
                                    .state
                                    .branch
                                    .as_deref()
                                    .map(|b| format!(" (branch `{b}`)"))
                                    .unwrap_or_default();
                                format!("- {}{br}: {}", d.state.name, d.state.summary)
                            })
                            .collect();
                        if summaries.is_empty() {
                            None
                        } else {
                            Some(format!(
                                "[UPSTREAM HANDOFF — DEPENDENCIES COMPLETED]\n{}",
                                summaries.join("\n")
                            ))
                        }
                    };
                    ready.push((entry.state.id.clone(), handoff));
                    active_count += 1;
                }
            }
            ready
        };

        for (bot_id, handoff) in to_start {
            info!("Scheduler waking queued Bot {bot_id}");
            Box::pin(self.start_bot_execution(&bot_id, handoff)).await;
        }
    }

    /// Sends a direct Bot-to-Bot handoff message via the durable orchestration mailbox.
    pub async fn message_bot(
        &self,
        from_bot_id: Option<&str>,
        to_bot_id: &str,
        text: String,
    ) -> Result<(), String> {
        self.send_orchestration_message(OrchestrationSendRequest {
            to_bot_id: Some(to_bot_id.to_string()),
            from_bot_id: from_bot_id.map(String::from),
            kind: Some("handoff".into()),
            outcome: None,
            subject: Some(truncate(&text, 64)),
            body: text,
            dispatch_id: None,
            reply_to_id: None,
            files_modified: vec![],
            report_path: None,
        })
        .await?;
        Ok(())
    }

    /// Orca-aligned durable inter-agent messaging:
    /// - Persists every message (`worker_done`, `question`, `escalation`, `reply`, `handoff`, `status`) to SQLite.
    /// - Fences `worker_done` per `dispatch_id` so a worker never double-reports on turn exit.
    /// - Parks messages while the target Bot is busy and coalesces bursts into a single wake turn.
    pub async fn send_orchestration_message(
        &self,
        req: OrchestrationSendRequest,
    ) -> Result<OrchestrationMessage, String> {
        if let GuardDecision::Block { reason } = evaluate_command(&req.body) {
            return Err(reason);
        }

        let kind = req
            .kind
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("handoff")
            .to_lowercase();
        if !matches!(
            kind.as_str(),
            "worker_done" | "question" | "escalation" | "reply" | "handoff" | "status"
        ) {
            return Err(format!(
                "Invalid orchestration message kind `{kind}`. Expected one of: worker_done, question, escalation, reply, handoff, status."
            ));
        }

        let from_bot_id = req
            .from_bot_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        // Resolve target Bot ID: when omitted by a Worker, default to its parent Coordinator Bot.
        let (to_bot_id, is_worker_parent_target) = match req
            .to_bot_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            Some(tid) => {
                let is_parent = if let Some(fid) = from_bot_id.as_deref() {
                    self.bots
                        .read()
                        .await
                        .get(fid)
                        .and_then(|e| e.state.parent_bot_id.as_deref())
                        .is_some_and(|pid| pid == tid)
                } else {
                    false
                };
                (tid, is_parent)
            }
            None => {
                let fid = from_bot_id.as_deref().ok_or_else(|| {
                    "Missing `to_bot_id` (and no `from_bot_id` to resolve parent coordinator)"
                        .to_string()
                })?;
                let map = self.bots.read().await;
                let pid = map
                    .get(fid)
                    .and_then(|e| e.state.parent_bot_id.clone())
                    .ok_or_else(|| {
                        format!("Worker `{fid}` has no parent coordinator; specify `to_bot_id`")
                    })?;
                (pid, true)
            }
        };

        let target_is_local = self.bots.read().await.contains_key(&to_bot_id);
        let relay = self.orchestration_relay().await;
        let target_node_id = if target_is_local {
            relay.as_ref().map(|r| r.self_node_id())
        } else if let Some(ref r) = relay {
            if let Some(owner) = r.resolve_bot_owner(&to_bot_id).await {
                Some(owner)
            } else if r.bot_exists(&to_bot_id).await || is_worker_parent_target {
                // Unknown owner locally — let the relay route via Hub/upstream.
                None
            } else {
                return Err(format!("Target Bot not found: {to_bot_id}"));
            }
        } else {
            return Err(format!("Target Bot not found: {to_bot_id}"));
        };

        let outcome = if kind == "worker_done" {
            let norm = req
                .outcome
                .as_deref()
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "succeeded".into());
            if norm != "succeeded" && norm != "failed" {
                return Err(format!(
                    "Invalid worker_done outcome `{norm}`. Expected `succeeded` or `failed`."
                ));
            }
            Some(norm)
        } else {
            req.outcome
        };

        let subject = req
            .subject
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| match kind.as_str() {
                "worker_done" => format!(
                    "Worker finished ({})",
                    outcome.as_deref().unwrap_or("succeeded")
                ),
                "question" => "Worker question".into(),
                "escalation" => "Worker escalation".into(),
                "reply" => "Coordinator reply".into(),
                "status" => "Status update".into(),
                _ => truncate(&req.body, 64),
            });

        // Pre-validate dispatch fencing for explicit `worker_done` WITHOUT mutating `notified_parent` yet.
        // `notified_parent` is flipped only AFTER local insert or outbox enqueue succeeds.
        let mut effective_dispatch_id = req.dispatch_id.clone();
        if kind == "worker_done" {
            if let Some(fid) = &from_bot_id {
                let map = self.bots.read().await;
                if let Some(entry) = map.get(fid) {
                    if let Some(provided) = req
                        .dispatch_id
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                    {
                        if entry.dispatch_id != provided {
                            return Err(format!(
                                "Stale dispatch_id `{provided}` (active dispatch is `{}`); worker_done fenced.",
                                entry.dispatch_id
                            ));
                        }
                    } else {
                        effective_dispatch_id = Some(entry.dispatch_id.clone());
                    }

                    let already_persisted = self
                        .storage
                        .has_worker_done_for_dispatch(fid, &entry.dispatch_id)
                        .unwrap_or(false);
                    if entry.notified_parent || already_persisted {
                        return Err(format!(
                            "Worker `{}` already reported worker_done for dispatch `{}`.",
                            entry.state.name, entry.dispatch_id
                        ));
                    }
                }
            }
        }

        let is_passive = kind == "status";
        let now = Utc::now();
        let origin_node_id = relay.as_ref().map(|r| r.self_node_id());
        let msg = OrchestrationMessage {
            id: format!("msg-{}", &Uuid::new_v4().to_string()[..12]),
            to_bot_id: to_bot_id.clone(),
            from_bot_id: from_bot_id.clone(),
            kind: kind.clone(),
            outcome: outcome.clone(),
            subject: subject.clone(),
            body: req.body,
            dispatch_id: effective_dispatch_id,
            reply_to_id: req.reply_to_id,
            files_modified: req.files_modified,
            report_path: req.report_path,
            status: if is_passive {
                "handled".into()
            } else {
                "pending".into()
            },
            created_at: now,
            delivered_at: if is_passive { Some(now) } else { None },
            origin_node_id,
            target_node_id: target_node_id.clone(),
        };

        if target_is_local {
            let inserted = self.storage.insert_orchestration_message_if_new(&msg)?;
            if kind == "worker_done" && !inserted {
                return Err(format!(
                    "Duplicate worker_done fenced for dispatch `{}`.",
                    msg.dispatch_id.as_deref().unwrap_or("")
                ));
            }
        } else {
            // Remote target: persist locally for dedup + enqueue to durable outbox FIRST.
            let inserted = self.storage.insert_orchestration_message_if_new(&msg)?;
            if kind == "worker_done" && !inserted {
                return Err(format!(
                    "Duplicate worker_done fenced for dispatch `{}`.",
                    msg.dispatch_id.as_deref().unwrap_or("")
                ));
            }
            self.storage
                .enqueue_orchestration_outbox(&msg, target_node_id.as_deref())?;
        }

        // Now that persistence / outbox enqueue succeeded, mark worker `notified_parent` and settle dispatch.
        if kind == "worker_done" {
            if let Some(fid) = &from_bot_id {
                let mut map = self.bots.write().await;
                if let Some(entry) = map.get_mut(fid) {
                    entry.notified_parent = true;
                    entry.state.summary = subject.clone();
                    entry.state.updated_at = Utc::now();
                    if outcome.as_deref() == Some("failed") {
                        entry.state.status = BotStatus::Error;
                    }
                    let step = BotTimelineStep {
                        id: Uuid::new_v4().to_string(),
                        kind: "system".into(),
                        text: format!(
                            "Reported worker_done ({}): {}",
                            outcome.as_deref().unwrap_or("succeeded"),
                            subject
                        ),
                        attachments: vec![],
                        reply_to: None,
                        timestamp: entry.state.updated_at,
                    };
                    entry.state.steps.push(step.clone());
                    let snapshot = entry.state.clone();
                    let _ = self.storage.upsert_bot(&snapshot);
                    let _ = self.storage.insert_step(fid, &step);
                    self.emit_bot_updated(&snapshot);
                    if let Ok(Some(mut settled)) = self.storage.settle_dispatch(
                        &entry.dispatch_id,
                        "settled",
                        outcome.as_deref(),
                        &subject,
                        entry.cli_session_id.as_deref(),
                    ) {
                        settled.liveness = "settled".into();
                        settled.resume_available = entry
                            .cli_session_id
                            .as_deref()
                            .is_some_and(crate::protocol::is_safe_cli_session_id)
                            && Self::is_resumable_runtime(&entry.state.runtime);
                        let _ = self
                            .events
                            .send(ServerEvent::DispatchUpdated { dispatch: settled });
                    }
                }
            }
        }

        if !target_is_local {
            if let Some(ref r) = relay {
                match r.deliver(&msg).await {
                    Ok(()) => {
                        let _ = self.storage.delete_orchestration_outbox(&msg.id);
                    }
                    Err(err) => {
                        warn!(
                            "Queued cross-node orchestration message {} in outbox (target={}): {}",
                            msg.id, msg.to_bot_id, err
                        );
                        let _ = self
                            .storage
                            .mark_orchestration_outbox_attempt(&msg.id, 1, &err);
                    }
                }
            }
            return Ok(msg);
        }

        // Passive `status` updates are recorded on the worker/target without waking the coordinator
        if is_passive {
            if let Some(fid) = &from_bot_id {
                self.push_step(
                    fid,
                    "system",
                    format!("Progress note: {}", truncate(&msg.body, 140)),
                    None,
                    Some(truncate(&msg.subject, 80)),
                )
                .await;
            }
            return Ok(msg);
        }

        // Schedule burst-coalesced push-wake delivery to the recipient Bot
        self.schedule_mailbox_wake(&to_bot_id);
        Ok(msg)
    }

    /// Receives an orchestration message delivered from another node.
    /// Applies command-safety guard, idempotent dedup (`INSERT OR IGNORE` + `worker_done` unique index),
    /// and schedules recipient mailbox wake only when a new non-passive message is inserted.
    pub async fn deliver_incoming_orchestration_message(
        &self,
        mut msg: OrchestrationMessage,
    ) -> Result<bool, String> {
        if let GuardDecision::Block { reason } = evaluate_command(&msg.body) {
            return Err(reason);
        }
        let is_passive = msg.kind == "status";
        if is_passive {
            msg.status = "handled".into();
            if msg.delivered_at.is_none() {
                msg.delivered_at = Some(Utc::now());
            }
        } else {
            msg.status = "pending".into();
            msg.delivered_at = None;
        }
        let inserted = self.storage.insert_orchestration_message_if_new(&msg)?;
        if inserted && !is_passive && self.bots.read().await.contains_key(&msg.to_bot_id) {
            self.schedule_mailbox_wake(&msg.to_bot_id);
        }
        Ok(inserted)
    }

    /// Flushes due cross-node orchestration outbox entries with exponential backoff and TTL pruning.
    pub async fn flush_orchestration_outbox_once(&self) {
        const MAX_ATTEMPTS: u32 = 50;
        const TTL_DAYS: i64 = 7;
        if let Ok(pruned) = self
            .storage
            .delete_expired_orchestration_outbox(MAX_ATTEMPTS, TTL_DAYS)
        {
            if pruned > 0 {
                warn!("Pruned {pruned} expired orchestration outbox message(s)");
            }
        }
        let Some(relay) = self.orchestration_relay().await else {
            return;
        };
        let due = match self.storage.list_due_orchestration_outbox(50) {
            Ok(rows) => rows,
            Err(_) => return,
        };
        for (msg_id, _target, msg, attempts) in due {
            match relay.deliver(&msg).await {
                Ok(()) => {
                    let _ = self.storage.delete_orchestration_outbox(&msg_id);
                }
                Err(err) => {
                    let exp = attempts.min(6);
                    let backoff = (1i64 << exp).min(60);
                    let _ = self
                        .storage
                        .mark_orchestration_outbox_attempt(&msg_id, backoff, &err);
                }
            }
        }
    }

    /// Replies to a worker's `question` (or any orchestration message) and automatically wakes the asker.
    pub async fn reply_orchestration_message(
        &self,
        req: OrchestrationReplyRequest,
    ) -> Result<OrchestrationMessage, String> {
        let mut orig = self.storage.get_orchestration_message(&req.reply_to_id)?;
        if orig.is_none() {
            if let Some(relay) = self.orchestration_relay().await {
                orig = relay.get_message(&req.reply_to_id).await.unwrap_or(None);
            }
        }
        let orig = orig
            .ok_or_else(|| format!("Orchestration message not found: {}", req.reply_to_id))?;

        let target_bot_id = orig.from_bot_id.ok_or_else(|| {
            format!(
                "Message `{}` has no sender Bot ID to reply to.",
                req.reply_to_id
            )
        })?;

        self.send_orchestration_message(OrchestrationSendRequest {
            to_bot_id: Some(target_bot_id),
            from_bot_id: req.from_bot_id.or(Some(orig.to_bot_id)),
            kind: Some("reply".into()),
            outcome: None,
            subject: Some(format!("Re: {}", orig.subject)),
            body: req.body,
            dispatch_id: orig.dispatch_id,
            reply_to_id: Some(orig.id),
            files_modified: vec![],
            report_path: None,
        })
        .await
    }

    pub async fn list_inbox(
        &self,
        bot_id: &str,
        pending_only: bool,
        limit: usize,
    ) -> Result<Vec<OrchestrationMessage>, String> {
        let capped = limit.clamp(1, 200);
        if self.bots.read().await.contains_key(bot_id) {
            return if pending_only {
                self.storage.list_pending_mailbox_messages(bot_id)
            } else {
                self.storage.list_mailbox_messages(bot_id, capped)
            };
        }
        if let Some(relay) = self.orchestration_relay().await {
            if relay.resolve_bot_owner(bot_id).await.is_some() {
                return relay.fetch_inbox(bot_id, pending_only, capped).await;
            }
        }
        if pending_only {
            self.storage.list_pending_mailbox_messages(bot_id)
        } else {
            self.storage.list_mailbox_messages(bot_id, capped)
        }
    }

    /// Schedules a short burst-coalescing wake timer for `bot_id` (120ms) so simultaneous
    /// worker completions merge into a single coordinator turn instead of thrashing.
    fn schedule_mailbox_wake(&self, bot_id: &str) {
        {
            let Ok(mut set) = self.pending_wakes.lock() else {
                return;
            };
            if !set.insert(bot_id.to_string()) {
                return;
            }
        }
        let mgr = self.clone();
        let target = bot_id.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            if let Ok(mut set) = mgr.pending_wakes.lock() {
                set.remove(&target);
            }
            mgr.drain_mailbox_if_settled(&target).await;
        });
    }

    /// Drains all pending SQLite mailbox messages for `bot_id` if (and only if) the Bot is
    /// currently settled (not actively running a turn). If busy, messages remain safely parked
    /// in SQLite and will be drained the moment the active turn finishes.
    pub(super) fn drain_mailbox_if_settled<'a>(
        &'a self,
        bot_id: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            let pending = match self.storage.list_pending_mailbox_messages(bot_id) {
                Ok(list) if !list.is_empty() => list,
                _ => return,
            };

            // Check if target Bot is settled; if busy, park until turn completes
            let target_info = {
                let mut map = self.bots.write().await;
                let Some(entry) = map.get_mut(bot_id) else {
                    return;
                };
                if entry.state.status.is_active() {
                    return;
                }

                // Resolve sender names while holding map lock
                let mut sender_names: HashMap<String, String> = HashMap::new();
                for msg in &pending {
                    if let Some(fid) = &msg.from_bot_id {
                        if let Some(sender) = map.get(fid) {
                            sender_names.insert(fid.clone(), sender.state.name.clone());
                        }
                    }
                }

                let card = format_orchestration_mail_card(&pending, &sender_names);
                let summary_label = if pending.len() == 1 {
                    let m = &pending[0];
                    let who = m
                        .from_bot_id
                        .as_deref()
                        .and_then(|id| sender_names.get(id).map(String::as_str))
                        .unwrap_or("Orchestrator");
                    format!("Mail from {who} ({}): {}", m.kind, truncate(&m.subject, 48))
                } else {
                    format!("Received {} orchestration updates", pending.len())
                };

                let entry = map.get_mut(bot_id).unwrap();
                let now = Utc::now();
                let step = BotTimelineStep {
                    id: Uuid::new_v4().to_string(),
                    kind: "handoff".into(),
                    text: card.clone(),
                    attachments: vec![],
                    reply_to: None,
                    timestamp: now,
                };
                entry.state.steps.push(step.clone());
                entry.state.status = BotStatus::Thinking;
                entry.state.pending_approval = None;
                entry.state.rate_limited = false;
                entry.verify_attempts = 0;
                entry.dispatch_id = format!("disp-{}", &Uuid::new_v4().to_string()[..8]);
                entry.notified_parent = false;
                entry.state.summary = summary_label;
                entry.state.updated_at = now;
                let snapshot = entry.state.clone();
                let _ = self.storage.upsert_bot(&snapshot);
                let _ = self.storage.insert_step(bot_id, &step);
                let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });

                (
                    entry.state.runtime.clone(),
                    entry.state.model.clone(),
                    entry.state.sandbox_mode,
                    PathBuf::from(&entry.state.workdir),
                    entry.custom_command.clone(),
                    card,
                )
            };

            let ids: Vec<String> = pending.iter().map(|m| m.id.clone()).collect();
            let _ = self.storage.mark_mailbox_messages_delivered(&ids);

            let (runtime, model, sandbox_mode, workdir, custom_cmd, card) = target_info;
            self.dispatch_bot_turn(
                bot_id,
                runtime,
                model,
                sandbox_mode,
                workdir,
                custom_cmd,
                card,
                false,
            )
            .await;
        })
    }

}
