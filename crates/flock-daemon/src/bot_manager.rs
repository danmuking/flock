use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use base64::Engine;
use chrono::{DateTime, Utc};
use portable_pty::{native_pty_system, MasterPty, PtySize};
use tokio::sync::{broadcast, RwLock};
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::acp_session::{resolve_transport, AcpSession, AcpTurnEvent, AgentTransportKind};
use crate::cdp::{CdpSession, FrameCallback};
use crate::cli_parser::parse_cli_output;
use crate::guard::{evaluate_command, GuardDecision};
use crate::hooks::{load_flock_config, run_setup_hooks, run_verify_hooks};
use crate::protocol::{
    AgentRuntime, BotCheckpoint, BotDiffSummary, BotOverlayHighlight, BotState, BotStatus,
    BotTimelineStep, BrowserAction, CoordinatorMode, CreateBotRequest, CreatePrRequest,
    DiffCommentRequest, HookRunResult, MergeResult, NormalizedRect, OrchestrationMessage,
    OrchestrationReplyRequest, OrchestrationSendRequest, PendingApproval, PrResult, QueuedPrompt,
    SandboxMode, ServerEvent, StepAttachment, UploadAttachmentRequest, UploadAttachmentResponse,
    VisualAnnotation, VisualTraceFrame,
};
use crate::sandbox::{build_sandboxed_command, build_std_command};
use crate::storage::Storage;
use crate::vision::format_annotation_prompt;
use crate::workspace::{
    cleanup_workspace, create_git_checkpoint, create_pull_request, get_diff_summary,
    merge_worktree_to_main, provision_workspace, restore_git_checkpoint, save_bot_attachment,
};

struct PtyHandle {
    writer: Arc<StdMutex<Box<dyn Write + Send>>>,
    master: Arc<StdMutex<Box<dyn MasterPty + Send>>>,
}

struct LiveBotEntry {
    state: BotState,
    custom_command: Option<String>,
    enable_cdp: Option<bool>,
    pty: Option<PtyHandle>,
    /// Persistent bidirectional ACP (Agent Client Protocol) child-process session.
    acp: Option<Arc<AcpSession>>,
    cli_session_id: Option<String>,
    cdp: Option<Arc<CdpSession>>,
    trace: VecDeque<VisualTraceFrame>,
    verify_attempts: u8,
    /// Unique per-attempt dispatch ID used to fence duplicate `worker_done` reports.
    dispatch_id: String,
    notified_parent: bool,
    /// Tracks whether the Lead Coordinator preamble has already been injected for the current mode.
    lead_preamble_injected: bool,
    /// Cooldown timestamp for automatic context compaction when reaching >=100% capacity (Row 62).
    last_auto_compact_at: Option<DateTime<Utc>>,
    /// Digest of the MCP server set delivered to the active ACP session (for targeted hot-reconnect).
    mcp_digest: Option<String>,
}

#[derive(Clone)]
pub struct BotManager {
    bots: Arc<RwLock<HashMap<String, LiveBotEntry>>>,
    events: broadcast::Sender<ServerEvent>,
    storage: Arc<Storage>,
    daemon_port: u16,
    max_concurrency: Arc<AtomicUsize>,
    /// Coalesces simultaneous incoming mailbox wakes per recipient Bot ID.
    pending_wakes: Arc<StdMutex<HashSet<String>>>,
    /// Per-Bot Markdown memory manager (SOUL.md, USER.md, MEMORY.md, memory/*.md).
    memory: crate::bot_memory::BotMemoryManager,
}

impl BotManager {
    pub fn new(storage: Arc<Storage>, daemon_port: u16) -> Self {
        let max_concurrency = std::env::var("FLOCK_MAX_CONCURRENCY")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|&n| n >= 1)
            .unwrap_or(4);
        Self::with_max_concurrency(storage, daemon_port, max_concurrency)
    }

    pub fn with_max_concurrency(
        storage: Arc<Storage>,
        daemon_port: u16,
        max_concurrency: usize,
    ) -> Self {
        let (events, _) = broadcast::channel(512);
        let mut initial_map = HashMap::new();

        let persisted_sids = storage.load_all_bot_cli_session_ids().unwrap_or_default();
        match storage.load_all_bots() {
            Ok(persisted) => {
                info!(
                    "Restored {} persisted Bot(s) from SQLite (max_concurrency={})",
                    persisted.len(),
                    max_concurrency
                );
                for bot in persisted {
                    let already_done = bot.status == BotStatus::Done;
                    let had_steps = !bot.steps.is_empty();
                    let restored_sid = persisted_sids.get(&bot.id).cloned();
                    initial_map.insert(
                        bot.id.clone(),
                        LiveBotEntry {
                            state: bot,
                            custom_command: None,
                            enable_cdp: None,
                            pty: None,
                            acp: None,
                            cli_session_id: restored_sid,
                            cdp: None,
                            trace: VecDeque::with_capacity(12),
                            verify_attempts: 0,
                            dispatch_id: format!("disp-{}", &Uuid::new_v4().to_string()[..8]),
                            notified_parent: already_done,
                            lead_preamble_injected: had_steps,
                            last_auto_compact_at: None,
                            mcp_digest: None,
                        },
                    );
                }
            }
            Err(err) => warn!("Failed to load persisted bots: {err}"),
        }

        let memory = crate::bot_memory::BotMemoryManager::new(storage.clone(), events.clone());
        Self {
            bots: Arc::new(RwLock::new(initial_map)),
            events,
            storage,
            daemon_port,
            max_concurrency: Arc::new(AtomicUsize::new(max_concurrency.max(1))),
            pending_wakes: Arc::new(StdMutex::new(HashSet::new())),
            memory,
        }
    }

    pub fn memory(&self) -> &crate::bot_memory::BotMemoryManager {
        &self.memory
    }

    /// Spawns a background task that checks every 60 minutes for Bots due for nightly Tidy-up,
    /// staggering each Bot by a deterministic offset derived from its ID.
    pub fn spawn_memory_tidy_scheduler(&self) {
        let manager = self.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(3600));
            // Skip immediate tick on cold boot
            ticker.tick().await;
            loop {
                ticker.tick().await;
                let bots = manager.list_bots().await;
                let now = Utc::now();
                for bot in bots {
                    if bot.runtime == AgentRuntime::Simulated
                        || bot.runtime == AgentRuntime::Shell
                    {
                        continue;
                    }
                    if !manager.memory.is_due_for_nightly_tidy(&bot.id, now) {
                        continue;
                    }
                    let mgr = manager.clone();
                    let bot_id = bot.id.clone();
                    let bot_name = bot.name.clone();
                    let bot_goal = bot.goal.clone();
                    let runtime = bot.runtime;
                    let model = bot.model.clone();
                    // Deterministic stagger (0..300s) by bot_id hash so bots don't collide
                    let hash_byte = bot_id
                        .bytes()
                        .fold(0u64, |acc, b| acc.wrapping_mul(31).wrapping_add(b as u64));
                    let stagger_secs = hash_byte % 300;
                    tokio::spawn(async move {
                        if stagger_secs > 0 {
                            tokio::time::sleep(std::time::Duration::from_secs(stagger_secs)).await;
                        }
                        let _ = mgr
                            .memory
                            .run_tidy(&bot_id, &bot_name, &bot_goal, runtime, model.as_deref())
                            .await;
                    });
                }
            }
        });
    }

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

        // Send message to the existing worker (uses `--resume <cli_session_id>` + same worktree!)
        if let Err(err) = self
            .send_message_with_options(&worker_bot_id, worker_prompt, vec![], None)
            .await
        {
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

    /// Hibernates an idle, settled Bot by releasing its live ACP/PTY child process while
    /// preserving its persisted `cli_session_id` and worktree for seamless `--resume`.
    /// Returns `Ok(true)` if a live process was hibernated, `Ok(false)` if not eligible.
    pub async fn hibernate_bot(&self, bot_id: &str) -> Result<bool, String> {
        let mut map = self.bots.write().await;
        let Some(entry) = map.get_mut(bot_id) else {
            return Err(format!("Bot '{bot_id}' not found"));
        };
        let is_settled = matches!(entry.state.status, BotStatus::Done | BotStatus::Idle);
        let has_valid_sid = entry
            .cli_session_id
            .as_deref()
            .is_some_and(crate::protocol::is_safe_cli_session_id);
        if !is_settled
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
        info!(
            "Hibernated idle Bot '{}' ({}) — preserved cli_session_id for --resume",
            entry.state.name, bot_id
        );
        Ok(true)
    }

    /// Spawns a 60s background scanner when `FLOCK_HIBERNATE_IDLE_MINUTES` is configured (> 0)
    /// to hibernate settled, idle, resumable Bots and free memory/process handles.
    pub fn spawn_idle_hibernation_loop(&self) {
        let Ok(raw) = std::env::var("FLOCK_HIBERNATE_IDLE_MINUTES") else {
            return;
        };
        let Ok(idle_mins) = raw.trim().parse::<i64>() else {
            return;
        };
        if idle_mins <= 0 {
            return;
        }
        let manager = self.clone();
        info!("Idle Bot hibernation enabled (threshold: {idle_mins}m, scan every 60s)");
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
            ticker.tick().await;
            loop {
                ticker.tick().await;
                let cutoff = Utc::now() - chrono::Duration::minutes(idle_mins);
                let candidates: Vec<String> = {
                    let map = manager.bots.read().await;
                    map.values()
                        .filter(|e| {
                            matches!(e.state.status, BotStatus::Done | BotStatus::Idle)
                                && e.state.updated_at <= cutoff
                                && (e.acp.is_some() || e.pty.is_some())
                                && Self::is_resumable_runtime(&e.state.runtime)
                                && e.cli_session_id
                                    .as_deref()
                                    .is_some_and(crate::protocol::is_safe_cli_session_id)
                        })
                        .map(|e| e.state.id.clone())
                        .collect()
                };
                for id in candidates {
                    let _ = manager.hibernate_bot(&id).await;
                }
            }
        });
    }

    pub fn max_concurrency(&self) -> usize {
        self.max_concurrency.load(Ordering::Relaxed)
    }

    pub async fn set_max_concurrency(&self, limit: usize) {
        let clamped = limit.clamp(1, 16);
        self.max_concurrency.store(clamped, Ordering::Relaxed);
        self.schedule_queued_bots().await;
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ServerEvent> {
        self.events.subscribe()
    }

    pub fn events_sender(&self) -> broadcast::Sender<ServerEvent> {
        self.events.clone()
    }

    pub fn broadcast_event(&self, event: ServerEvent) {
        let _ = self.events.send(event);
    }

    /// Broadcasts a wire-safe windowed `BotUpdated` event without cloning full step history.
    pub(crate) fn emit_bot_updated(&self, state: &BotState) {
        let windowed = crate::steps_window::window_bot_state(
            state,
            crate::steps_window::DEFAULT_STEPS_WINDOW_LIMIT,
        );
        let _ = self.events.send(ServerEvent::BotUpdated { bot: windowed });
    }

    pub async fn list_bots(&self) -> Vec<BotState> {
        let map = self.bots.read().await;
        let mut list: Vec<BotState> = map.values().map(|e| e.state.clone()).collect();
        list.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        list
    }

    /// Returns all Bots already windowed for wire transmission, avoiding full-history cloning.
    pub async fn list_bots_windowed(&self, limit: usize) -> Vec<BotState> {
        let map = self.bots.read().await;
        let mut list: Vec<BotState> = map
            .values()
            .map(|e| crate::steps_window::window_bot_state(&e.state, limit))
            .collect();
        list.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        list
    }

    pub async fn get_bot(&self, bot_id: &str) -> Option<BotState> {
        self.bots.read().await.get(bot_id).map(|e| e.state.clone())
    }

    /// Returns a paginated older slice of timeline steps for a Bot (wire-safe, strips >64 KiB
    /// inline attachment data_urls while preserving `kind`, `text`, and attachment metadata).
    pub async fn list_bot_steps(
        &self,
        bot_id: &str,
        before_step_id: Option<&str>,
        limit: usize,
    ) -> Result<crate::steps_window::StepsPageResponse, String> {
        let map = self.bots.read().await;
        let entry = map
            .get(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        Ok(crate::steps_window::paginate_steps(
            &entry.state.steps,
            before_step_id,
            limit,
        ))
    }

    /// Returns a single full timeline step (including unstripped attachment `data_url`) for
    /// on-demand Lightbox hydration.
    pub async fn get_bot_step(
        &self,
        bot_id: &str,
        step_id: &str,
    ) -> Result<BotTimelineStep, String> {
        let map = self.bots.read().await;
        let entry = map
            .get(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        entry
            .state
            .steps
            .iter()
            .find(|s| s.id == step_id)
            .cloned()
            .ok_or_else(|| format!("Step not found: {step_id}"))
    }

    pub async fn get_workdir(&self, bot_id: &str) -> Result<PathBuf, String> {
        let map = self.bots.read().await;
        let entry = map
            .get(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        Ok(PathBuf::from(&entry.state.workdir))
    }

    pub async fn get_workdir_and_repo(
        &self,
        bot_id: &str,
    ) -> Result<(PathBuf, Option<PathBuf>), String> {
        let map = self.bots.read().await;
        let entry = map
            .get(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        let workdir = PathBuf::from(&entry.state.workdir);
        let repo = (!entry.state.repo_path.trim().is_empty())
            .then(|| PathBuf::from(&entry.state.repo_path));
        Ok((workdir, repo))
    }

    pub async fn create_bot(&self, req: CreateBotRequest) -> Result<BotState, String> {
        let raw_name = req
            .name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Bot name is required".to_string())?;
        let name = normalize_requested_bot_name(&raw_name, &req.goal);
        let bot_id = Uuid::new_v4().to_string();
        let parent_bot_id = req.parent_bot_id.filter(|s| !s.trim().is_empty());

        // Inherit parent Lead Bot's runtime/model/sandbox/repo when omitted on a dispatched child task,
        // and cancel any previous active/queued sibling task with the same name (re-dispatch semantics).
        let parent_defaults = if let Some(pid) = &parent_bot_id {
            let mut map = self.bots.write().await;
            let defaults = map.get(pid).map(|p| {
                (
                    p.state.runtime.clone(),
                    p.state.model.clone(),
                    p.state.sandbox_mode,
                    p.state.repo_path.clone(),
                    p.state.context_window_override,
                    p.state.reasoning_effort,
                )
            });

            // Cancel previous non-terminal sibling task with the same name under the same parent
            let cancel_now = Utc::now();
            let superseded_ids: Vec<String> = map
                .values()
                .filter(|e| {
                    e.state.parent_bot_id.as_deref() == Some(pid.as_str())
                        && e.state.name.eq_ignore_ascii_case(&name)
                        && (e.state.status.is_active()
                            || matches!(e.state.status, BotStatus::Queued | BotStatus::NeedsInput))
                })
                .map(|e| e.state.id.clone())
                .collect();

            for old_id in superseded_ids {
                if let Some(old_entry) = map.get_mut(&old_id) {
                    if let Some(acp) = old_entry.acp.take() {
                        acp.terminate();
                    }
                    if let Some(pty) = old_entry.pty.take() {
                        if let Ok(mut guard) = pty.writer.lock() {
                            let _ = guard.write_all(&[0x03]);
                            let _ = guard.flush();
                        }
                    }
                    old_entry.state.status = BotStatus::Cancelled;
                    old_entry.state.pending_approval = None;
                    old_entry.state.queued_prompts.clear();
                    old_entry.state.streaming_thought = None;
                    old_entry.state.streaming_reply = None;
                    old_entry.state.summary = "Cancelled — superseded by re-dispatched task".into();
                    old_entry.state.updated_at = cancel_now;
                    old_entry.notified_parent = true;
                    let cancel_step = BotTimelineStep {
                        id: Uuid::new_v4().to_string(),
                        kind: "system".into(),
                        text: "Cancelled — superseded by re-dispatched task".into(),
                        attachments: vec![],
                        reply_to: None,
                        timestamp: cancel_now,
                    };
                    old_entry.state.steps.push(cancel_step.clone());
                    let snap = old_entry.state.clone();
                    let _ = self.storage.upsert_bot(&snap);
                    let _ = self.storage.insert_step(&old_id, &cancel_step);
                    let _ = self.events.send(ServerEvent::BotUpdated { bot: snap });
                }
            }

            defaults
        } else {
            None
        };

        let explicit_runtime = req.runtime.is_some();
        let runtime = req
            .runtime
            .or_else(|| parent_defaults.as_ref().map(|(rt, _, _, _, _, _)| rt.clone()))
            .unwrap_or_default();
        let model = req
            .model
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
            .or_else(|| {
                if !explicit_runtime
                    || parent_defaults
                        .as_ref()
                        .is_some_and(|(rt, _, _, _, _, _)| *rt == runtime)
                {
                    parent_defaults
                        .as_ref()
                        .and_then(|(_, m, _, _, _, _)| m.clone())
                } else {
                    None
                }
            });
        let sandbox_mode = req
            .sandbox_mode
            .or_else(|| parent_defaults.as_ref().map(|(_, _, sb, _, _, _)| *sb))
            .unwrap_or_default();
        let context_window_override = req
            .context_window
            .filter(|&v| v > 0)
            .map(|v| v.clamp(16_000, 2_000_000))
            .or_else(|| parent_defaults.as_ref().and_then(|(_, _, _, _, cw, _)| *cw));
        let reasoning_effort = req
            .reasoning_effort
            .or_else(|| parent_defaults.as_ref().map(|(_, _, _, _, _, re)| *re))
            .unwrap_or_default();
        let repo_path = req
            .repo_path
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                parent_defaults
                    .as_ref()
                    .map(|(_, _, _, rp, _, _)| rp.clone())
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or_else(|| {
                std::env::current_dir()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|_| ".".to_string())
            });

        let preview_url = req
            .preview_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "about:blank".to_string());

        let isolated = provision_workspace(&PathBuf::from(&repo_path), &bot_id);
        let now = Utc::now();
        let trimmed_goal = req.goal.trim().to_string();
        let has_initial_goal = !trimmed_goal.is_empty();

        let initial_step = if has_initial_goal {
            Some(BotTimelineStep {
                id: Uuid::new_v4().to_string(),
                kind: "user".to_string(),
                text: trimmed_goal.clone(),
                attachments: vec![],
                reply_to: None,
                timestamp: now,
            })
        } else {
            None
        };

        let initial_checkpoint = initial_step.as_ref().and_then(|step| {
            let ckpt_id = Uuid::new_v4().to_string();
            let label = truncate(&trimmed_goal, 60);
            create_git_checkpoint(&isolated.workdir, &ckpt_id, &label)
                .ok()
                .map(|commit_sha| BotCheckpoint {
                    id: ckpt_id,
                    step_id: step.id.clone(),
                    label,
                    commit_sha,
                    created_at: now,
                })
        });

        let depends_on = req.depends_on;

        // Check whether this Bot must wait in the queue (unmet dependencies OR concurrency cap)
        let (should_queue, queue_summary) = if !has_initial_goal {
            (false, "Ready — send a message to start".to_string())
        } else {
            let map = self.bots.read().await;
            let pending_deps: Vec<String> = depends_on
                .iter()
                .filter_map(|dep_id| {
                    map.get(dep_id).and_then(|d| {
                        if d.state.status != BotStatus::Done {
                            Some(d.state.name.clone())
                        } else {
                            None
                        }
                    })
                })
                .collect();

            let active_count = map.values().filter(|e| e.state.status.is_active()).count();

            if !pending_deps.is_empty() {
                (
                    true,
                    format!("Queued — waiting for {}", pending_deps.join(", ")),
                )
            } else if active_count >= self.max_concurrency() {
                (
                    true,
                    format!(
                        "Queued — concurrency limit ({}) reached",
                        self.max_concurrency()
                    ),
                )
            } else {
                (
                    false,
                    format!("Starting task: {}", truncate(&trimmed_goal, 64)),
                )
            }
        };

        let initial_status = if !has_initial_goal {
            BotStatus::Idle
        } else if should_queue {
            BotStatus::Queued
        } else {
            BotStatus::Thinking
        };

        let coordinator_mode = req.coordinator_mode.unwrap_or_else(|| {
            if parent_bot_id.is_some() || runtime == AgentRuntime::Shell {
                CoordinatorMode::Direct
            } else {
                CoordinatorMode::Strict
            }
        });
        let context_window = context_window_override
            .unwrap_or_else(|| crate::protocol::infer_context_window(&runtime, model.as_deref()));
        let bot_state = BotState {
            id: bot_id.clone(),
            node_id: None,
            name,
            goal: trimmed_goal.clone(),
            runtime: runtime.clone(),
            model,
            sandbox_mode,
            coordinator_mode,
            status: initial_status,
            summary: queue_summary,
            parent_bot_id: parent_bot_id.clone(),
            depends_on: depends_on.clone(),
            repo_path: repo_path.clone(),
            workdir: isolated.workdir.to_string_lossy().to_string(),
            branch: isolated.branch,
            is_worktree: isolated.is_worktree,
            preview_url: preview_url.clone(),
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
            context_window,
            context_window_override,
            reasoning_effort,
            steps: initial_step.iter().cloned().collect(),
            steps_total: usize::from(initial_step.is_some()),
            steps_has_more: false,
            checkpoints: initial_checkpoint.iter().cloned().collect(),
            annotations: vec![],
            bot_highlights: vec![],
            created_at: now,
            updated_at: now,
        };

        {
            let mut map = self.bots.write().await;
            map.insert(
                bot_id.clone(),
                LiveBotEntry {
                    state: bot_state.clone(),
                    custom_command: req.command.clone(),
                    enable_cdp: req.enable_cdp,
                    pty: None,
                    acp: None,
                    cli_session_id: None,
                    cdp: None,
                    trace: VecDeque::with_capacity(12),
                    verify_attempts: 0,
                    dispatch_id: format!("disp-{}", &Uuid::new_v4().to_string()[..8]),
                    notified_parent: false,
                    lead_preamble_injected: false,
                    last_auto_compact_at: None,
                    mcp_digest: None,
                },
            );
        }

        let _ = self.storage.upsert_bot(&bot_state);
        if let Some(step) = &initial_step {
            let _ = self.storage.insert_step(&bot_id, step);
        }
        if let Some(ckpt) = &initial_checkpoint {
            let _ = self.storage.insert_checkpoint(&bot_id, ckpt);
        }

        // Notify parent Lead Bot's timeline when a Worker is spawned under it
        if let Some(parent_id) = &parent_bot_id {
            self.push_step(
                parent_id,
                "system",
                format!("Spawned worker Bot `{}`: {}", bot_state.name, truncate(&trimmed_goal, 48)),
                None,
                None,
            )
            .await;
        }

        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: bot_state.clone(),
        });

        if has_initial_goal && !should_queue {
            self.start_bot_execution(&bot_id, None).await;
        }

        info!(
            "Created bot {} ({:?}, status={:?}, parent={:?}, deps={})",
            bot_state.id,
            bot_state.runtime,
            bot_state.status,
            bot_state.parent_bot_id,
            bot_state.depends_on.len()
        );
        Ok(self.get_bot(&bot_id).await.unwrap_or(bot_state))
    }

    /// Launches PTY + optional CDP session for a Bot and kicks off its goal (with optional
    /// upstream handoff context when woken up by `depends_on`).
    async fn start_bot_execution(&self, bot_id: &str, handoff_context: Option<String>) {
        let info = {
            let mut map = self.bots.write().await;
            let parent_name_lookup = map
                .get(bot_id)
                .and_then(|e| e.state.parent_bot_id.clone())
                .and_then(|pid| map.get(&pid).map(|p| (pid, p.state.name.clone())));

            let Some(entry) = map.get_mut(bot_id) else {
                return;
            };
            entry.state.status = BotStatus::Thinking;
            entry.state.summary = format!("Starting task: {}", truncate(&entry.state.goal, 64));
            entry.state.updated_at = Utc::now();
            entry.dispatch_id = format!("disp-{}", &Uuid::new_v4().to_string()[..8]);
            entry.notified_parent = false;
            if let Some(ctx) = &handoff_context {
                let step = BotTimelineStep {
                    id: Uuid::new_v4().to_string(),
                    kind: "handoff".into(),
                    text: truncate(ctx, 180),
                    attachments: vec![],
                    reply_to: None,
                    timestamp: entry.state.updated_at,
                };
                entry.state.steps.push(step.clone());
                let _ = self.storage.insert_step(bot_id, &step);
            }
            let snapshot = entry.state.clone();
            let _ = self.storage.upsert_bot(&snapshot);
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });

            let inject_lead_preamble = parent_name_lookup.is_none()
                && !entry.lead_preamble_injected
                && entry.state.runtime != AgentRuntime::Simulated
                && entry.state.runtime != AgentRuntime::Shell
                && entry.state.coordinator_mode != CoordinatorMode::Direct;
            if inject_lead_preamble {
                entry.lead_preamble_injected = true;
            }

            (
                entry.state.name.clone(),
                entry.state.runtime.clone(),
                entry.state.model.clone(),
                entry.state.sandbox_mode,
                entry.state.coordinator_mode,
                inject_lead_preamble,
                PathBuf::from(&entry.state.repo_path),
                PathBuf::from(&entry.state.workdir),
                entry.custom_command.clone(),
                entry.state.goal.clone(),
                entry.state.preview_url.clone(),
                entry.enable_cdp,
                entry.dispatch_id.clone(),
                parent_name_lookup,
            )
        };

        let (
            bot_name,
            runtime,
            model,
            sandbox_mode,
            coordinator_mode,
            inject_lead_preamble,
            repo_path,
            workdir,
            custom_cmd,
            goal,
            preview_url,
            enable_cdp,
            dispatch_id,
            parent_info,
        ) = info;

        // Record durable Orca dispatch lifecycle row for Worker Bots
        if let Some((ref parent_id, _)) = parent_info {
            let record = crate::protocol::BotDispatchSummary {
                id: dispatch_id.clone(),
                parent_bot_id: Some(parent_id.clone()),
                worker_bot_id: bot_id.to_string(),
                prompt: goal.clone(),
                status: "active".into(),
                outcome: None,
                summary: String::new(),
                reused_session: false,
                cli_session_id: None,
                liveness: "active".into(),
                resume_available: Self::is_resumable_runtime(&runtime),
                work_links: vec![],
                created_at: Utc::now().to_rfc3339(),
                settled_at: None,
            };
            let _ = self.storage.insert_dispatch(&record);
            let _ = self.events.send(ServerEvent::DispatchUpdated {
                dispatch: record,
            });
        }

        // Run optional `.flock.json` worktree setup hooks (e.g. copy `.env`, install deps)
        let rp = repo_path.clone();
        let wd = workdir.clone();
        if let Ok(setup_res) = tokio::task::spawn_blocking(move || run_setup_hooks(&rp, &wd)).await
        {
            if setup_res.ran {
                let msg = if setup_res.passed {
                    format!("Setup hooks passed ({})", setup_res.commands.join(", "))
                } else {
                    format!(
                        "Setup hook failed ({}): {}",
                        setup_res.commands.join(", "),
                        truncate(&setup_res.output, 120)
                    )
                };
                self.push_step(bot_id, "system", msg, None, None).await;
            }
        }

        // Sync enabled MCP servers into worktree `.flock/mcp.json`
        let mcp_servers = self.list_mcp_servers();
        let _ = crate::extensions::write_worktree_mcp_config(&workdir, &mcp_servers);

        let expanded_goal = self
            .expand_prompt_mentions(bot_id, &repo_path, &workdir, &goal)
            .await;

        let base_prompt = match handoff_context {
            Some(ctx) => format!("{ctx}\n\n[YOUR TASK]\n{expanded_goal}"),
            None => expanded_goal,
        };

        // Orca-style Dispatch / Lead Preamble + Shared Skills Index:
        // - Worker Bots receive identity, dispatch fence ID, and reporting protocol.
        // - Top-level Lead Bots receive Lead Coordinator instructions once on their first turn.
        // - All real AI Bots receive a compact `<available_skills>` index for autonomous discovery.
        let effective_prompt = if runtime != AgentRuntime::Simulated
            && runtime != AgentRuntime::Shell
        {
            let memory_block = self
                .memory
                .build_prompt_injection(bot_id, &bot_name, &goal, true)
                .await;
            let with_memory = match memory_block {
                Some(mem) => format!("{mem}\n\n{base_prompt}"),
                None => base_prompt,
            };
            let skills_index = crate::extensions::build_available_skills_index(
                &self.list_skills(Some(&repo_path)),
            );
            let with_skills = match skills_index {
                Some(idx) => format!("{idx}\n\n{with_memory}"),
                None => with_memory,
            };
            if let Some((parent_id, parent_name)) = parent_info {
                build_worker_dispatch_preamble(
                    bot_id,
                    &dispatch_id,
                    &parent_id,
                    &parent_name,
                    self.daemon_port,
                    &with_skills,
                )
            } else if inject_lead_preamble {
                build_lead_coordinator_preamble(
                    bot_id,
                    &bot_name,
                    coordinator_mode,
                    self.daemon_port,
                    &with_skills,
                )
            } else {
                with_skills
            }
        } else {
            base_prompt
        };

        let should_attach_cdp = enable_cdp
            .unwrap_or_else(|| preview_url.starts_with("http://") || preview_url.starts_with("https://"));

        if should_attach_cdp {
            let mgr = self.clone();
            let id_c = bot_id.to_string();
            let url_c = preview_url.clone();
            tokio::spawn(async move {
                mgr.attach_cdp_session(&id_c, &url_c).await;
            });
        }

        let prompt_for_turn = if runtime == AgentRuntime::Simulated {
            goal
        } else {
            effective_prompt
        };
        self.dispatch_bot_turn(
            bot_id,
            runtime,
            model,
            sandbox_mode,
            workdir,
            custom_cmd,
            prompt_for_turn,
            true,
        )
        .await;
    }

    /// Unified Agent Transport Router (Orca-aligned):
    /// Routes a turn to Persistent ACP -> Stream-JSON Headless -> Interactive PTY -> Simulated,
    /// with automatic graceful fallback if a CLI binary does not support ACP yet.
    #[allow(clippy::too_many_arguments)]
    async fn dispatch_bot_turn(
        &self,
        bot_id: &str,
        runtime: AgentRuntime,
        model: Option<String>,
        sandbox_mode: SandboxMode,
        workdir: PathBuf,
        custom_cmd: Option<String>,
        prompt: String,
        is_initial_launch: bool,
    ) {
        match resolve_transport(&runtime, custom_cmd.as_deref()) {
            AgentTransportKind::Simulated => {
                self.spawn_simulated_turn(bot_id.to_string(), prompt);
            }
            AgentTransportKind::Acp => {
                self.spawn_acp_turn(
                    bot_id.to_string(),
                    runtime,
                    model,
                    sandbox_mode,
                    workdir,
                    custom_cmd,
                    prompt,
                    is_initial_launch,
                );
            }
            AgentTransportKind::StreamJsonHeadless => {
                self.spawn_structured_turn(
                    bot_id.to_string(),
                    runtime,
                    model,
                    sandbox_mode,
                    workdir,
                    prompt,
                );
            }
            AgentTransportKind::Pty => {
                self.dispatch_pty_turn(
                    bot_id,
                    &runtime,
                    model.as_deref(),
                    sandbox_mode,
                    &workdir,
                    custom_cmd.as_deref(),
                    &prompt,
                    is_initial_launch,
                )
                .await;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn dispatch_pty_turn(
        &self,
        bot_id: &str,
        runtime: &AgentRuntime,
        model: Option<&str>,
        sandbox_mode: SandboxMode,
        workdir: &Path,
        custom_cmd: Option<&str>,
        prompt: &str,
        is_initial_launch: bool,
    ) {
        if is_initial_launch {
            let reasoning_effort = {
                let map = self.bots.read().await;
                map.get(bot_id)
                    .map(|e| e.state.reasoning_effort)
                    .unwrap_or_default()
            };
            let (program, args) = resolve_runtime_binary_and_args(
                runtime,
                model,
                custom_cmd,
                sandbox_mode,
                reasoning_effort,
            );
            match self.spawn_pty_process(bot_id, runtime, sandbox_mode, workdir, &program, &args) {
                Ok(handle) => {
                    let writer = handle.writer.clone();
                    if let Some(entry) = self.bots.write().await.get_mut(bot_id) {
                        entry.pty = Some(handle);
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                    if let Ok(mut guard) = writer.lock() {
                        let _ = write!(guard, "{prompt}\r");
                        let _ = guard.flush();
                    };
                }
                Err(err) => {
                    warn!("PTY spawn failed for {bot_id}: {err}");
                    self.push_step(
                        bot_id,
                        "error",
                        format!("Failed to start {program}: {err}"),
                        Some(BotStatus::Error),
                        Some(format!("Launch failed: {err}")),
                    )
                    .await;
                }
            }
            return;
        }

        match self.ensure_pty_writer(bot_id).await {
            Ok(Some(writer)) => {
                if let Ok(mut guard) = writer.lock() {
                    let _ = write!(guard, "{prompt}\r");
                    let _ = guard.flush();
                }
            }
            Ok(None) => {
                self.spawn_simulated_turn(bot_id.to_string(), prompt.to_string());
            }
            Err(err) => {
                self.push_step(
                    bot_id,
                    "error",
                    err.clone(),
                    Some(BotStatus::Error),
                    Some(err),
                )
                .await;
            }
        }
    }

    /// Runs a turn over a persistent bidirectional ACP (Agent Client Protocol) child process.
    /// Reuses an existing live `AcpSession` (zero cold-start latency); if connecting fails
    /// (e.g. older CLI without `--acp`), seamlessly falls back to `StreamJsonHeadless` or `Pty`.
    #[allow(clippy::too_many_arguments)]
    fn spawn_acp_turn(
        &self,
        bot_id: String,
        runtime: AgentRuntime,
        model: Option<String>,
        sandbox_mode: SandboxMode,
        workdir: PathBuf,
        custom_cmd: Option<String>,
        prompt: String,
        is_initial_launch: bool,
    ) {
        let manager = self.clone();
        tokio::spawn(async move {
            // 0. Resolve Orca-aligned anti-shadowed MCP servers and compute digest
            let all_mcp = manager.list_mcp_servers();
            let filtered_mcp = crate::extensions::filter_host_mcp_servers_for_runtime(
                &all_mcp, &runtime, &workdir,
            );
            let _ = crate::extensions::write_worktree_mcp_config(&workdir, &filtered_mcp);
            let current_mcp_digest = crate::extensions::compute_mcp_digest(&filtered_mcp);

            // 1. Reuse existing live persistent ACP session if alive AND MCP digest unchanged
            let (existing, coordinator_mode) = {
                let mut map = manager.bots.write().await;
                if let Some(entry) = map.get_mut(&bot_id) {
                    let mode = entry.state.coordinator_mode;
                    let digest_matches =
                        entry.mcp_digest.as_deref() == Some(current_mcp_digest.as_str());
                    let live = if let Some(s) = entry.acp.clone() {
                        if s.is_alive() && digest_matches {
                            Some(s)
                        } else {
                            // MCP config changed or session died — terminate cleanly for hot-reconnect
                            if !digest_matches {
                                info!(
                                    "Host MCP config changed for bot {}; hot-reconnecting ACP session",
                                    bot_id
                                );
                            }
                            if let Some(old) = entry.acp.take() {
                                old.terminate();
                            }
                            None
                        }
                    } else {
                        None
                    };
                    (live, mode)
                } else {
                    (None, CoordinatorMode::Direct)
                }
            };

            let session = match existing {
                Some(s) => s,
                None => match AcpSession::connect(
                    &bot_id,
                    runtime.clone(),
                    model.as_deref(),
                    sandbox_mode,
                    coordinator_mode,
                    &workdir,
                    manager.daemon_port,
                    &filtered_mcp,
                )
                .await
                {
                    Ok(s) => {
                        if let Some(entry) = manager.bots.write().await.get_mut(&bot_id) {
                            entry.acp = Some(s.clone());
                            entry.mcp_digest = Some(current_mcp_digest);
                        }
                        s
                    }
                    Err(err) => {
                        warn!(
                            "ACP connect failed for {:?} (bot {}), falling back cleanly: {}",
                            runtime, bot_id, err
                        );
                        if supports_structured_headless(&runtime, custom_cmd.as_deref()) {
                            manager.spawn_structured_turn(
                                bot_id,
                                runtime,
                                model,
                                sandbox_mode,
                                workdir,
                                prompt,
                            );
                        } else {
                            manager
                                .dispatch_pty_turn(
                                    &bot_id,
                                    &runtime,
                                    model.as_deref(),
                                    sandbox_mode,
                                    &workdir,
                                    custom_cmd.as_deref(),
                                    &prompt,
                                    is_initial_launch,
                                )
                                .await;
                        }
                        return;
                    }
                },
            };

            // 2. Start `session/prompt` turn
            let (mut event_rx, mut done_rx) = match session.start_prompt(&prompt) {
                Ok(pair) => pair,
                Err(err) => {
                    warn!("ACP start_prompt failed for {bot_id}: {err}");
                    if let Some(entry) = manager.bots.write().await.get_mut(&bot_id) {
                        entry.acp = None;
                    }
                    if supports_structured_headless(&runtime, custom_cmd.as_deref()) {
                        manager.spawn_structured_turn(
                            bot_id,
                            runtime,
                            model,
                            sandbox_mode,
                            workdir,
                            prompt,
                        );
                    } else {
                        manager
                            .push_step(
                                &bot_id,
                                "error",
                                err.clone(),
                                Some(BotStatus::Error),
                                Some(truncate(&err, 80)),
                            )
                            .await;
                    }
                    return;
                }
            };

            let mut thought_buf = String::new();
            let mut message_buf = String::new();
            let mut emitted_any_reply = false;
            let mut last_draft_emit = std::time::Instant::now()
                .checked_sub(std::time::Duration::from_millis(200))
                .unwrap_or_else(std::time::Instant::now);
            let mut turn_result: Option<Result<serde_json::Value, String>> = None;

            loop {
                tokio::select! {
                    maybe_ev = event_rx.recv() => {
                        match maybe_ev {
                            Some(AcpTurnEvent::ThoughtChunk(chunk)) => {
                                thought_buf.push_str(&chunk);
                                let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                                    bot_id: bot_id.clone(),
                                    chunk,
                                });
                                if last_draft_emit.elapsed() >= std::time::Duration::from_millis(120) {
                                    manager
                                        .update_stream_draft(
                                            &bot_id,
                                            Some(thought_buf.clone()),
                                            if message_buf.is_empty() { None } else { Some(message_buf.clone()) },
                                            None,
                                        )
                                        .await;
                                    last_draft_emit = std::time::Instant::now();
                                }
                            }
                            Some(AcpTurnEvent::MessageChunk(chunk)) => {
                                if !thought_buf.trim().is_empty() {
                                    let t = std::mem::take(&mut thought_buf);
                                    manager
                                        .push_step(
                                            &bot_id,
                                            "thinking",
                                            t.trim().to_string(),
                                            Some(BotStatus::Coding),
                                            Some("Responding…".into()),
                                        )
                                        .await;
                                }
                                message_buf.push_str(&chunk);
                                let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                                    bot_id: bot_id.clone(),
                                    chunk,
                                });
                                if last_draft_emit.elapsed() >= std::time::Duration::from_millis(120) {
                                    manager
                                        .update_stream_draft(
                                            &bot_id,
                                            None,
                                            Some(message_buf.clone()),
                                            None,
                                        )
                                        .await;
                                    last_draft_emit = std::time::Instant::now();
                                }
                            }
                            Some(AcpTurnEvent::TokenUsage(tokens)) => {
                                manager
                                    .update_stream_draft(
                                        &bot_id,
                                        if thought_buf.is_empty() { None } else { Some(thought_buf.clone()) },
                                        if message_buf.is_empty() { None } else { Some(message_buf.clone()) },
                                        Some(tokens),
                                    )
                                    .await;
                            }
                            Some(AcpTurnEvent::ToolCall { tool_call_id, title, kind, status, raw_input }) => {
                                if !thought_buf.trim().is_empty() {
                                    let t = std::mem::take(&mut thought_buf);
                                    manager
                                        .push_step(
                                            &bot_id,
                                            "thinking",
                                            t.trim().to_string(),
                                            Some(BotStatus::Coding),
                                            None,
                                        )
                                        .await;
                                }
                                let is_subagent = title.eq_ignore_ascii_case("subagent")
                                    || title.eq_ignore_ascii_case("task")
                                    || kind.as_deref() == Some("subagent");
                                if is_subagent {
                                    let sub_name = raw_input
                                        .as_ref()
                                        .and_then(|v| v.get("description").and_then(|d| d.as_str()))
                                        .unwrap_or(&title)
                                        .to_string();
                                    let sub_goal = raw_input
                                        .as_ref()
                                        .and_then(|v| v.get("prompt").and_then(|p| p.as_str()))
                                        .unwrap_or(&sub_name)
                                        .to_string();
                                    let completed = matches!(
                                        status.as_deref(),
                                        Some("completed") | Some("done") | Some("failed") | Some("error")
                                    );
                                    let failed = matches!(status.as_deref(), Some("failed") | Some("error"));
                                    manager
                                        .sync_native_subagent_task(
                                            &bot_id,
                                            ParsedSubagentTask {
                                                call_id: tool_call_id.clone(),
                                                name: sub_name.clone(),
                                                goal: sub_goal,
                                                summary: Some(sub_name),
                                                completed,
                                                failed,
                                            },
                                        )
                                        .await;
                                }
                                let status_tag = status
                                    .as_deref()
                                    .map(|s| format!(" [{s}]"))
                                    .unwrap_or_default();
                                manager
                                    .push_step(
                                        &bot_id,
                                        "tool",
                                        format!("{title}{status_tag}"),
                                        Some(BotStatus::Coding),
                                        Some(truncate(&title, 64)),
                                    )
                                    .await;
                            }
                            Some(AcpTurnEvent::PermissionRequested { summary }) => {
                                let mut map = manager.bots.write().await;
                                if let Some(entry) = map.get_mut(&bot_id) {
                                    entry.state.status = BotStatus::NeedsInput;
                                    entry.state.summary = summary.clone();
                                    entry.state.pending_approval = Some(PendingApproval {
                                        prompt: summary.clone(),
                                        approve_input: "y".into(),
                                        deny_input: "n".into(),
                                    });
                                    entry.state.updated_at = Utc::now();
                                    let snap = entry.state.clone();
                                    let _ = manager.storage.upsert_bot(&snap);
                                    let _ = manager.events.send(ServerEvent::BotUpdated { bot: snap });
                                }
                            }
                            Some(AcpTurnEvent::StderrChunk(line)) => {
                                let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                                    bot_id: bot_id.clone(),
                                    chunk: format!("{line}\r\n"),
                                });
                            }
                            None => {
                                // `event_tx` is dropped right after `done_tx.send(outcome)`.
                                // Always read `done_rx` so we never lose the turn result when
                                // `select!` polls `event_rx` before `done_rx`.
                                if turn_result.is_none() {
                                    turn_result = Some(
                                        done_rx
                                            .await
                                            .unwrap_or_else(|_| Err("ACP turn channel closed".into())),
                                    );
                                }
                                break;
                            }
                        }
                    }
                    res = &mut done_rx => {
                        turn_result = Some(res.unwrap_or_else(|_| Err("ACP turn channel closed".into())));
                        // Drain any remaining buffered events
                        while let Ok(ev) = event_rx.try_recv() {
                            match ev {
                                AcpTurnEvent::ThoughtChunk(c) => thought_buf.push_str(&c),
                                AcpTurnEvent::MessageChunk(c) => message_buf.push_str(&c),
                                AcpTurnEvent::TokenUsage(t) => {
                                    manager.update_stream_draft(&bot_id, None, None, Some(t)).await;
                                }
                                _ => {}
                            }
                        }
                        break;
                    }
                }
            }

            // Clear live streaming draft before persisting final steps
            manager.update_stream_draft(&bot_id, None, None, None).await;

            if !thought_buf.trim().is_empty() {
                manager
                    .push_step(&bot_id, "thinking", thought_buf.trim().to_string(), None, None)
                    .await;
            }
            if !message_buf.trim().is_empty() {
                emitted_any_reply = true;
                let reply_text = message_buf.trim().to_string();
                manager
                    .push_step(
                        &bot_id,
                        "bot",
                        reply_text.clone(),
                        None,
                        Some(truncate(&reply_text, 80)),
                    )
                    .await;
            }

            match turn_result.unwrap_or_else(|| Err("ACP stream closed unexpectedly".into())) {
                Ok(res_val) => {
                    if let Some(tokens) = res_val
                        .pointer("/usage/totalTokens")
                        .or_else(|| res_val.pointer("/usage/total_tokens"))
                        .or_else(|| res_val.pointer("/_meta/totalTokens"))
                        .and_then(|v| v.as_u64())
                        .filter(|&n| n > 0)
                    {
                        manager
                            .update_stream_draft(&bot_id, None, None, Some(tokens))
                            .await;
                    }
                    manager.finalize_native_subagent_tasks(&bot_id, true).await;
                    let mut should_schedule = false;
                    {
                        let mut map = manager.bots.write().await;
                        if let Some(entry) = map.get_mut(&bot_id) {
                            if entry.state.status != BotStatus::Error {
                                entry.state.status = BotStatus::Done;
                                entry.state.pending_approval = None;
                                entry.state.streaming_thought = None;
                                entry.state.streaming_reply = None;
                                entry.state.updated_at = Utc::now();
                                let snap = entry.state.clone();
                                let _ = manager.storage.upsert_bot(&snap);
                                let _ = manager.events.send(ServerEvent::BotUpdated { bot: snap });
                                should_schedule = true;
                            }
                        }
                    }
                    let _ = manager.get_diff(&bot_id).await;
                    manager.settle_worker_turn_end(&bot_id, true, None).await;
                    if should_schedule {
                        manager.schedule_queued_bots().await;
                    }
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
                Err(err) => {
                    manager.finalize_native_subagent_tasks(&bot_id, false).await;
                    if !session.is_alive() {
                        if let Some(entry) = manager.bots.write().await.get_mut(&bot_id) {
                            entry.acp = None;
                        }
                    }
                    if !emitted_any_reply {
                        manager
                            .push_step(
                                &bot_id,
                                "error",
                                err.clone(),
                                Some(BotStatus::Error),
                                Some(truncate(&err, 80)),
                            )
                            .await;
                    } else {
                        // Even if a partial/full reply was already emitted, always settle
                        // status out of `Coding`/`Thinking` so the UI never stays stuck in Working.
                        let mut map = manager.bots.write().await;
                        if let Some(entry) = map.get_mut(&bot_id) {
                            entry.state.status = BotStatus::Error;
                            entry.state.pending_approval = None;
                            entry.state.streaming_thought = None;
                            entry.state.streaming_reply = None;
                            entry.state.summary = truncate(&err, 80);
                            entry.state.updated_at = Utc::now();
                            let snap = entry.state.clone();
                            let _ = manager.storage.upsert_bot(&snap);
                            let _ = manager.events.send(ServerEvent::BotUpdated { bot: snap });
                        }
                    }
                    manager
                        .settle_worker_turn_end(&bot_id, false, Some(err))
                        .await;
                    manager.schedule_queued_bots().await;
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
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
        let to_bot_id = match req
            .to_bot_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            Some(tid) => tid,
            None => {
                let fid = from_bot_id.as_deref().ok_or_else(|| {
                    "Missing `to_bot_id` (and no `from_bot_id` to resolve parent coordinator)"
                        .to_string()
                })?;
                let map = self.bots.read().await;
                map.get(fid)
                    .and_then(|e| e.state.parent_bot_id.clone())
                    .ok_or_else(|| {
                        format!("Worker `{fid}` has no parent coordinator; specify `to_bot_id`")
                    })?
            }
        };

        if !self.bots.read().await.contains_key(&to_bot_id) {
            return Err(format!("Target Bot not found: {to_bot_id}"));
        }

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

        // Dispatch fencing for explicit `worker_done`
        let mut effective_dispatch_id = req.dispatch_id.clone();
        if kind == "worker_done" {
            if let Some(fid) = &from_bot_id {
                let mut map = self.bots.write().await;
                if let Some(entry) = map.get_mut(fid) {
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
                        entry.notified_parent = true;
                        return Err(format!(
                            "Worker `{}` already reported worker_done for dispatch `{}`.",
                            entry.state.name, entry.dispatch_id
                        ));
                    }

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

        let is_passive = kind == "status";
        let now = Utc::now();
        let msg = OrchestrationMessage {
            id: format!("msg-{}", &Uuid::new_v4().to_string()[..12]),
            to_bot_id: to_bot_id.clone(),
            from_bot_id: from_bot_id.clone(),
            kind: kind.clone(),
            outcome,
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
        };

        self.storage.insert_orchestration_message(&msg)?;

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

    /// Replies to a worker's `question` (or any orchestration message) and automatically wakes the asker.
    pub async fn reply_orchestration_message(
        &self,
        req: OrchestrationReplyRequest,
    ) -> Result<OrchestrationMessage, String> {
        let orig = self
            .storage
            .get_orchestration_message(&req.reply_to_id)?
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
        if pending_only {
            self.storage.list_pending_mailbox_messages(bot_id)
        } else {
            self.storage.list_mailbox_messages(bot_id, limit.clamp(1, 200))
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
    fn drain_mailbox_if_settled<'a>(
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

    /// Updates a Bot's AI model and resets idle PTY/ACP sessions so the next turn uses the new model.
    pub async fn update_bot_model(
        &self,
        bot_id: &str,
        model: Option<String>,
    ) -> Result<BotState, String> {
        let normalized = model
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"));

        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if entry.state.model != normalized {
                entry.state.model = normalized.clone();
                entry.state.context_window = entry.state.context_window_override.unwrap_or_else(
                    || {
                        crate::protocol::infer_context_window(
                            &entry.state.runtime,
                            normalized.as_deref(),
                        )
                    },
                );
                entry.state.updated_at = Utc::now();
                // If not actively running, reset PTY & ACP so the next turn launches with the new model
                if !entry.state.status.is_active() {
                    entry.pty = None;
                    if let Some(acp) = entry.acp.take() {
                        acp.terminate();
                    }
                }
            }
            entry.state.clone()
        };

        let _ = self.storage.upsert_bot(&snapshot);
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: snapshot.clone(),
        });
        Ok(snapshot)
    }

    /// Updates a Bot's context window override (0 = Auto) and/or reasoning effort.
    pub async fn update_bot_model_config(
        &self,
        bot_id: &str,
        context_window: Option<u64>,
        reasoning_effort: Option<crate::protocol::ReasoningEffort>,
    ) -> Result<BotState, String> {
        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            let mut changed = false;
            let mut effort_changed = false;

            if let Some(cw) = context_window {
                let next_override = if cw == 0 {
                    None
                } else {
                    Some(cw.clamp(16_000, 2_000_000))
                };
                if entry.state.context_window_override != next_override {
                    entry.state.context_window_override = next_override;
                    entry.state.context_window = next_override.unwrap_or_else(|| {
                        crate::protocol::infer_context_window(
                            &entry.state.runtime,
                            entry.state.model.as_deref(),
                        )
                    });
                    changed = true;
                }
            }

            if let Some(effort) = reasoning_effort {
                if entry.state.reasoning_effort != effort {
                    entry.state.reasoning_effort = effort;
                    changed = true;
                    effort_changed = true;
                }
            }

            if changed {
                entry.state.updated_at = Utc::now();
                if effort_changed && !entry.state.status.is_active() {
                    entry.pty = None;
                    if let Some(acp) = entry.acp.take() {
                        acp.terminate();
                    }
                }
            }
            entry.state.clone()
        };

        let _ = self.storage.upsert_bot(&snapshot);
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: snapshot.clone(),
        });
        Ok(snapshot)
    }

    pub async fn update_bot_sandbox(
        &self,
        bot_id: &str,
        sandbox_mode: SandboxMode,
    ) -> Result<BotState, String> {
        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if entry.state.sandbox_mode != sandbox_mode {
                entry.state.sandbox_mode = sandbox_mode;
                entry.state.updated_at = Utc::now();
                // Reset PTY & ACP so the next turn immediately applies the updated approval policy
                entry.pty = None;
                if let Some(acp) = entry.acp.take() {
                    acp.terminate();
                }
            }
            entry.state.clone()
        };

        let _ = self.storage.upsert_bot(&snapshot);
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: snapshot.clone(),
        });
        Ok(snapshot)
    }

    pub async fn update_bot_coordinator_mode(
        &self,
        bot_id: &str,
        coordinator_mode: CoordinatorMode,
    ) -> Result<BotState, String> {
        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if entry.state.coordinator_mode != coordinator_mode {
                entry.state.coordinator_mode = coordinator_mode;
                entry.state.updated_at = Utc::now();
                // Allow the updated Coordinator role guidance to be injected on the next turn
                entry.lead_preamble_injected = false;
                // Reset idle PTY & ACP sessions so updated Strict Manager tool guards apply immediately
                if !entry.state.status.is_active() {
                    entry.pty = None;
                    if let Some(acp) = entry.acp.take() {
                        acp.terminate();
                    }
                }
            }
            entry.state.clone()
        };

        let _ = self.storage.upsert_bot(&snapshot);
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: snapshot.clone(),
        });
        Ok(snapshot)
    }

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

    async fn ensure_pty_writer(
        &self,
        bot_id: &str,
    ) -> Result<Option<Arc<StdMutex<Box<dyn Write + Send>>>>, String> {
        let need_spawn = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if let Some(pty) = &entry.pty {
                return Ok(Some(pty.writer.clone()));
            }
            if entry.state.runtime == AgentRuntime::Simulated
                || supports_structured_headless(&entry.state.runtime, entry.custom_command.as_deref())
            {
                return Ok(None);
            }
            (
                entry.state.runtime.clone(),
                entry.state.model.clone(),
                entry.state.sandbox_mode,
                entry.state.reasoning_effort,
                PathBuf::from(&entry.state.workdir),
                entry.custom_command.clone(),
            )
        };

        let (runtime, model, sandbox_mode, reasoning_effort, workdir, custom_cmd) = need_spawn;
        let (program, args) = resolve_runtime_binary_and_args(
            &runtime,
            model.as_deref(),
            custom_cmd.as_deref(),
            sandbox_mode,
            reasoning_effort,
        );
        match self.spawn_pty_process(bot_id, &runtime, sandbox_mode, &workdir, &program, &args) {
            Ok(handle) => {
                let writer = handle.writer.clone();
                let mut map = self.bots.write().await;
                if let Some(entry) = map.get_mut(bot_id) {
                    entry.pty = Some(handle);
                }
                info!("Auto-resumed real PTY session for persisted bot {bot_id}");
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                Ok(Some(writer))
            }
            Err(err) => {
                warn!("Could not spawn PTY for {bot_id}: {err}");
                Err(format!("Failed to start {program}: {err}"))
            }
        }
    }

    #[allow(dead_code)]
    pub async fn send_message(&self, bot_id: &str, text: String) -> Result<(), String> {
        self.send_message_with_attachments(bot_id, text, vec![])
            .await
    }

    pub async fn send_message_with_attachments(
        &self,
        bot_id: &str,
        text: String,
        attachments: Vec<StepAttachment>,
    ) -> Result<(), String> {
        self.send_message_with_options(bot_id, text, attachments, None)
            .await
    }

    pub async fn send_message_with_options(
        &self,
        bot_id: &str,
        text: String,
        attachments: Vec<StepAttachment>,
        reply_to_step_id: Option<String>,
    ) -> Result<(), String> {
        if attachments.is_empty()
            && reply_to_step_id.is_none()
            && text.trim().eq_ignore_ascii_case("/compact")
        {
            Box::pin(self.compact_bot(bot_id)).await?;
            return Ok(());
        }

        if let GuardDecision::Block { reason } = evaluate_command(&text) {
            self.push_step(
                bot_id,
                "guard",
                format!("Blocked: {reason}"),
                Some(BotStatus::NeedsInput),
                Some(reason.clone()),
            )
            .await;
            return Err(reason);
        }

        let clean_reply_id = reply_to_step_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        // Resolve quoted message strictly within this Bot's own timeline (server-authoritative)
        let reply_meta = if let Some(ref target_id) = clean_reply_id {
            let (bot_name, in_mem_target) = {
                let map = self.bots.read().await;
                let entry = map
                    .get(bot_id)
                    .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
                (
                    entry.state.name.clone(),
                    entry.state.steps.iter().find(|s| s.id == *target_id).cloned(),
                )
            };
            let target_step = match in_mem_target {
                Some(s) => s,
                None => self
                    .storage
                    .get_step(bot_id, target_id)?
                    .ok_or_else(|| format!("Referenced message not found: {target_id}"))?,
            };
            Some(crate::reply::build_reply_to(&target_step, &bot_name))
        } else {
            None
        };

        let now = Utc::now();
        let step_id = Uuid::new_v4().to_string();

        // Capture a non-destructive Git checkpoint of the worktree BEFORE this user turn runs
        // Serial Turn Queue (Orca-aligned): if this Bot is actively running a turn,
        // queue the prompt FIFO instead of spawning a competing turn.
        {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if entry.state.status.is_active() {
                let mut queued_text = if let Some(ref r) = reply_meta {
                    format!("{}\n\n{text}", crate::reply::format_reply_context_prompt(r))
                } else {
                    text
                };
                if !attachments.is_empty() {
                    let att_lines: Vec<String> = attachments
                        .iter()
                        .map(|a| format!("[Attached image ({}): {}]", a.filename, a.path))
                        .collect();
                    if queued_text.trim().is_empty() {
                        queued_text = att_lines.join("\n");
                    } else {
                        queued_text = format!("{queued_text}\n\n{}", att_lines.join("\n"));
                    }
                }
                let now_q = Utc::now();
                entry.state.queued_prompts.push(QueuedPrompt {
                    id: Uuid::new_v4().to_string(),
                    text: queued_text,
                    created_at: now_q,
                });
                entry.state.updated_at = now_q;
                self.emit_bot_updated(&entry.state);
                return Ok(());
            }
        }

        let workdir_for_ckpt = {
            let map = self.bots.read().await;
            map.get(bot_id).map(|e| PathBuf::from(&e.state.workdir))
        };
        let checkpoint = workdir_for_ckpt.and_then(|wd| {
            let ckpt_id = Uuid::new_v4().to_string();
            let label = if text.trim().is_empty() && !attachments.is_empty() {
                format!("Image: {}", attachments[0].filename)
            } else {
                truncate(text.trim(), 60)
            };
            create_git_checkpoint(&wd, &ckpt_id, &label)
                .ok()
                .map(|commit_sha| BotCheckpoint {
                    id: ckpt_id,
                    step_id: step_id.clone(),
                    label,
                    commit_sha,
                    created_at: now,
                })
        });

        let step = BotTimelineStep {
            id: step_id,
            kind: "user".to_string(),
            text: text.clone(),
            attachments: attachments.clone(),
            reply_to: reply_meta.clone(),
            timestamp: now,
        };

        let (
            bot_name,
            repo_path,
            workdir,
            runtime,
            model,
            sandbox_mode,
            coordinator_mode,
            is_top_level_lead,
            inject_lead_preamble,
            custom_cmd,
        ) = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if entry.state.goal.trim().is_empty() {
                entry.state.goal = if text.trim().is_empty() && !attachments.is_empty() {
                    format!("Inspect attached image: {}", attachments[0].filename)
                } else {
                    text.clone()
                };
            }
            entry.state.steps.push(step.clone());
            if let Some(ckpt) = &checkpoint {
                entry.state.checkpoints.push(ckpt.clone());
                let _ = self.storage.insert_checkpoint(bot_id, ckpt);
            }
            entry.state.status = BotStatus::Thinking;
            entry.state.pending_approval = None;
            entry.state.rate_limited = false;
            entry.state.streaming_thought = None;
            entry.state.streaming_reply = None;
            entry.verify_attempts = 0;
            entry.notified_parent = false;
            entry.state.summary = format!("Processing: {}", truncate(&text, 60));
            entry.state.updated_at = step.timestamp;
            let is_top_level_lead = entry.state.parent_bot_id.is_none()
                && entry.state.runtime != AgentRuntime::Simulated
                && entry.state.runtime != AgentRuntime::Shell
                && entry.state.coordinator_mode != CoordinatorMode::Direct;
            let inject_lead_preamble = is_top_level_lead && !entry.lead_preamble_injected;
            if inject_lead_preamble {
                entry.lead_preamble_injected = true;
            }
            let _ = self.storage.upsert_bot(&entry.state);
            let _ = self.storage.insert_step(bot_id, &step);
            self.emit_bot_updated(&entry.state);
            (
                entry.state.name.clone(),
                PathBuf::from(&entry.state.repo_path),
                PathBuf::from(&entry.state.workdir),
                entry.state.runtime.clone(),
                entry.state.model.clone(),
                entry.state.sandbox_mode,
                entry.state.coordinator_mode,
                is_top_level_lead,
                inject_lead_preamble,
                entry.custom_command.clone(),
            )
        };

        let mut expanded = self
            .expand_prompt_mentions(bot_id, &repo_path, &workdir, &text)
            .await;

        if let Some(ref r) = reply_meta {
            let reply_block = crate::reply::format_reply_context_prompt(r);
            if expanded.trim().is_empty() {
                expanded = reply_block;
            } else {
                expanded = format!("{reply_block}\n\n{expanded}");
            }
        }

        if !attachments.is_empty() {
            let mut att_lines = Vec::with_capacity(attachments.len());
            for att in &attachments {
                att_lines.push(format!("[Attached image ({}): {}]", att.filename, att.path));
            }
            if !expanded.is_empty() {
                expanded.push_str("\n\n");
            }
            expanded.push_str(&att_lines.join("\n"));
        }

        if runtime != AgentRuntime::Simulated && runtime != AgentRuntime::Shell {
            if let Some(mem_block) = self
                .memory
                .build_prompt_injection(bot_id, &bot_name, "", inject_lead_preamble)
                .await
            {
                expanded = format!("{mem_block}\n\n{expanded}");
            }
        }

        let prompt_for_turn = if runtime == AgentRuntime::Simulated {
            text
        } else if inject_lead_preamble {
            let skills_index = crate::extensions::build_available_skills_index(
                &self.list_skills(Some(&repo_path)),
            );
            let with_skills = match skills_index {
                Some(idx) => format!("{idx}\n\n{expanded}"),
                None => expanded,
            };
            build_lead_coordinator_preamble(
                bot_id,
                &bot_name,
                coordinator_mode,
                self.daemon_port,
                &with_skills,
            )
        } else if is_top_level_lead {
            build_lead_turn_reminder(bot_id, coordinator_mode, self.daemon_port, &expanded)
        } else {
            expanded
        };
        self.dispatch_bot_turn(
            bot_id,
            runtime,
            model,
            sandbox_mode,
            workdir,
            custom_cmd,
            prompt_for_turn,
            false,
        )
        .await;

        Ok(())
    }

    /// Interrupt & Steer (Orca-aligned): cancels any active turn immediately (`session/cancel`
    /// or Ctrl+C) and dispatches the steering instruction right away.
    pub async fn steer_bot(&self, bot_id: &str, text: String) -> Result<(), String> {
        let trimmed = text.trim().to_string();
        if trimmed.is_empty() {
            return Err("Steer message cannot be empty".into());
        }
        if let GuardDecision::Block { reason } = evaluate_command(&trimmed) {
            return Err(reason);
        }

        {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if let Some(acp) = &entry.acp {
                acp.cancel();
            }
            if let Some(pty) = &entry.pty {
                if let Ok(mut guard) = pty.writer.lock() {
                    let _ = guard.write_all(&[0x03]);
                    let _ = guard.flush();
                }
            }
            entry.state.status = BotStatus::Idle;
            entry.state.pending_approval = None;
            entry.state.streaming_thought = None;
            entry.state.streaming_reply = None;
        }

        self.send_message(bot_id, format!("[Steer] {trimmed}"))
            .await
    }

    /// Clears all pending queued user prompts for a Bot.
    pub async fn clear_queued_prompts(&self, bot_id: &str) -> Result<BotState, String> {
        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            entry.state.queued_prompts.clear();
            entry.state.updated_at = Utc::now();
            entry.state.clone()
        };
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: snapshot.clone(),
        });
        Ok(snapshot)
    }

    /// Updates the text of a single queued prompt by ID.
    pub async fn update_queued_prompt(
        &self,
        bot_id: &str,
        item_id: &str,
        text: String,
    ) -> Result<BotState, String> {
        let trimmed = text.trim().to_string();
        if trimmed.is_empty() {
            return Err("Queued message cannot be empty".into());
        }
        if let GuardDecision::Block { reason } = evaluate_command(&trimmed) {
            return Err(reason);
        }
        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            let item = entry
                .state
                .queued_prompts
                .iter_mut()
                .find(|q| q.id == item_id)
                .ok_or_else(|| format!("Queued item not found: {item_id}"))?;
            item.text = trimmed;
            entry.state.updated_at = Utc::now();
            entry.state.clone()
        };
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: snapshot.clone(),
        });
        Ok(snapshot)
    }

    /// Removes a single queued prompt by ID.
    pub async fn remove_queued_prompt(
        &self,
        bot_id: &str,
        item_id: &str,
    ) -> Result<BotState, String> {
        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            let before = entry.state.queued_prompts.len();
            entry.state.queued_prompts.retain(|q| q.id != item_id);
            if entry.state.queued_prompts.len() == before {
                return Err(format!("Queued item not found: {item_id}"));
            }
            entry.state.updated_at = Utc::now();
            entry.state.clone()
        };
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: snapshot.clone(),
        });
        Ok(snapshot)
    }

    /// Immediately dispatches a specific queued prompt by ID: removes it from the queue and
    /// interrupts/steers the active turn (or sends directly if the Bot is already idle).
    pub async fn send_queued_prompt_now(
        &self,
        bot_id: &str,
        item_id: &str,
    ) -> Result<BotState, String> {
        let (prompt_text, was_active) = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            let pos = entry
                .state
                .queued_prompts
                .iter()
                .position(|q| q.id == item_id)
                .ok_or_else(|| format!("Queued item not found: {item_id}"))?;
            let item = entry.state.queued_prompts.remove(pos);
            let active = entry.state.status.is_active();
            entry.state.updated_at = Utc::now();
            let snap = entry.state.clone();
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snap });
            (item.text, active)
        };

        if was_active {
            self.steer_bot(bot_id, prompt_text).await?;
        } else {
            self.send_message(bot_id, prompt_text).await?;
        }
        self.get_bot(bot_id)
            .await
            .ok_or_else(|| format!("Bot not found: {bot_id}"))
    }

    /// Compacts a Bot's conversation context: resets the live session / token counter and injects
    /// a distilled summary of recent turns into a fresh context window.
    pub async fn compact_bot(&self, bot_id: &str) -> Result<BotState, String> {
        let (summary_prompt, snapshot) = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;

            let recent: Vec<String> = entry
                .state
                .steps
                .iter()
                .rev()
                .filter(|s| matches!(s.kind.as_str(), "user" | "bot" | "handoff"))
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .map(|s| format!("[{}] {}", s.kind, truncate(&s.text, 240)))
                .collect();

            if let Some(acp) = entry.acp.take() {
                acp.terminate();
            }
            entry.cli_session_id = None;
            let _ = self.storage.update_bot_cli_session_id(bot_id, None);
            entry.pty = None;
            let prev_tokens = entry.state.context_tokens;
            entry.state.context_tokens = 0;
            entry.state.streaming_thought = None;
            entry.state.streaming_reply = None;

            let now = Utc::now();
            let step = BotTimelineStep {
                id: Uuid::new_v4().to_string(),
                kind: "system".into(),
                text: format!(
                    "Compacted context (reset {} tokens -> fresh session with distilled handoff).",
                    prev_tokens
                ),
                attachments: vec![],
                reply_to: None,
                timestamp: now,
            };
            entry.state.steps.push(step.clone());
            entry.state.updated_at = now;
            let snap = entry.state.clone();
            let _ = self.storage.upsert_bot(&snap);
            let _ = self.storage.insert_step(bot_id, &step);
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snap.clone() });

            let prompt = format!(
                "Context compacted. Continue from this distilled state (do not repeat old work, just acknowledge ready):\n{}",
                recent.join("\n")
            );
            (prompt, snap)
        };

        if !snapshot.steps.is_empty() && snapshot.runtime != AgentRuntime::Shell {
            let _ = self.send_message(bot_id, summary_prompt).await;
        }
        Ok(self.get_bot(bot_id).await.unwrap_or(snapshot))
    }

    /// Updates the in-memory live streaming draft and cumulative token count for a Bot,
    /// broadcasting a lightweight `BotStreamDraft` event (and keeping `Snapshot` up to date).
    async fn update_stream_draft(
        &self,
        bot_id: &str,
        thought: Option<String>,
        reply: Option<String>,
        tokens: Option<u64>,
    ) {
        let payload = {
            let mut map = self.bots.write().await;
            let Some(entry) = map.get_mut(bot_id) else {
                return;
            };
            entry.state.streaming_thought = thought.clone();
            entry.state.streaming_reply = reply.clone();
            if let Some(t) = tokens {
                if t > entry.state.context_tokens {
                    entry.state.context_tokens = t;
                }
            }
            (
                entry.state.streaming_thought.clone(),
                entry.state.streaming_reply.clone(),
                entry.state.context_tokens,
                entry.state.runtime != AgentRuntime::Shell
                    && entry.state.context_window > 0
                    && entry.state.context_tokens >= entry.state.context_window,
            )
        };
        let _ = self.events.send(ServerEvent::BotStreamDraft {
            bot_id: bot_id.to_string(),
            streaming_thought: payload.0,
            streaming_reply: payload.1,
            context_tokens: payload.2,
        });
        if payload.3 {
            let mgr = self.clone();
            let id = bot_id.to_string();
            tokio::spawn(async move {
                let _ = mgr.maybe_auto_compact(&id).await;
            });
        }
    }

    /// Triggers automatic context compaction when `context_tokens >= context_window`
    /// with a 60-second per-Bot cooldown to avoid compaction loops (Row 62).
    pub async fn maybe_auto_compact(&self, bot_id: &str) -> bool {
        let should_compact = {
            let mut map = self.bots.write().await;
            let Some(entry) = map.get_mut(bot_id) else {
                return false;
            };
            if entry.state.runtime == AgentRuntime::Shell
                || entry.state.context_window == 0
                || entry.state.context_tokens < entry.state.context_window
            {
                return false;
            }
            let now = Utc::now();
            if entry
                .last_auto_compact_at
                .is_some_and(|prev| (now - prev).num_seconds() < 60)
            {
                return false;
            }
            entry.last_auto_compact_at = Some(now);
            true
        };
        if !should_compact {
            return false;
        }
        self.compact_bot(bot_id).await.is_ok()
    }

    /// Drains the next queued user prompt (FIFO) if any; otherwise drains parked orchestration mail.
    fn drain_next_queued_or_mailbox<'a>(
        &'a self,
        bot_id: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            let next_prompt: Option<String> = {
                let mut map = self.bots.write().await;
                match map.get_mut(bot_id) {
                    Some(entry)
                        if !entry.state.status.is_active()
                            && !entry.state.queued_prompts.is_empty() =>
                    {
                        let p = entry.state.queued_prompts.remove(0).text;
                        entry.state.updated_at = Utc::now();
                        let snap = entry.state.clone();
                        let _ = self.events.send(ServerEvent::BotUpdated { bot: snap });
                        Some(p)
                    }
                    _ => None,
                }
            };

            if let Some(prompt) = next_prompt {
                if let Err(err) = self.send_message(bot_id, prompt).await {
                    warn!("Failed to dispatch queued prompt for {bot_id}: {err}");
                }
                return;
            }

            self.drain_mailbox_if_settled(bot_id).await;
        })
    }

    /// Saves an uploaded image attachment into the Bot's gitignored `.flock/attachments/` folder.
    pub async fn upload_attachment(
        &self,
        bot_id: &str,
        req: UploadAttachmentRequest,
    ) -> Result<UploadAttachmentResponse, String> {
        let workdir = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            PathBuf::from(&entry.state.workdir)
        };
        let b64 = req
            .data_base64
            .split_once(',')
            .map(|(_, rest)| rest)
            .unwrap_or(&req.data_base64);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
        save_bot_attachment(&workdir, &req.filename, &req.mime_type, &bytes)
    }

    /// Rewinds a Bot's isolated Git worktree and conversation timeline back to just before
    /// the target Checkpoint's turn.
    pub async fn rewind_to_checkpoint(
        &self,
        bot_id: &str,
        checkpoint_id: &str,
    ) -> Result<BotState, String> {
        let (workdir, commit_sha, ckpt_step_id, ckpt_label) = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            let ckpt = entry
                .state
                .checkpoints
                .iter()
                .find(|c| c.id == checkpoint_id)
                .ok_or_else(|| format!("Checkpoint not found: {checkpoint_id}"))?;
            (
                PathBuf::from(&entry.state.workdir),
                ckpt.commit_sha.clone(),
                ckpt.step_id.clone(),
                ckpt.label.clone(),
            )
        };

        restore_git_checkpoint(&workdir, &commit_sha)?;

        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;

            if let Some(step_pos) = entry.state.steps.iter().position(|s| s.id == ckpt_step_id) {
                entry.state.steps.truncate(step_pos);
            }
            if let Some(ckpt_pos) = entry
                .state
                .checkpoints
                .iter()
                .position(|c| c.id == checkpoint_id)
            {
                entry.state.checkpoints.truncate(ckpt_pos);
            }

            let now = Utc::now();
            entry.state.steps.push(BotTimelineStep {
                id: Uuid::new_v4().to_string(),
                kind: "system".to_string(),
                text: format!("Rewound workspace to before: {ckpt_label}"),
                attachments: vec![],
                reply_to: None,
                timestamp: now,
            });
            entry.state.status = BotStatus::Idle;
            entry.state.pending_approval = None;
            entry.state.summary = format!("Rewound to checkpoint: {}", truncate(&ckpt_label, 48));
            entry.state.updated_at = now;

            let snap = entry.state.clone();
            let _ = self.storage.upsert_bot(&snap);
            let _ = self.storage.replace_steps_and_checkpoints(
                bot_id,
                &snap.steps,
                &snap.checkpoints,
            );
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snap.clone() });
            snap
        };

        let _ = self.get_diff(bot_id).await;
        Ok(self.get_bot(bot_id).await.unwrap_or(snapshot))
    }

    pub fn list_mcp_servers(&self) -> Vec<crate::extensions::McpServerConfig> {
        let mut servers = vec![crate::extensions::builtin_flock_mcp(self.daemon_port)];
        if let Ok(user_servers) = self.storage.load_mcp_servers() {
            servers.extend(user_servers);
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
        let servers = self.list_mcp_servers();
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

    async fn expand_prompt_mentions(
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

    /// Writes raw keystrokes from the interactive `xterm.js` pane directly into the Bot's PTY.
    pub async fn send_terminal_input(&self, bot_id: &str, data: String) -> Result<(), String> {
        if let Some(writer) = self.ensure_pty_writer(bot_id).await? {
            if let Ok(mut guard) = writer.lock() {
                let _ = guard.write_all(data.as_bytes());
                let _ = guard.flush();
            }
        }
        Ok(())
    }

    /// Synchronizes PTY dimensions when the user resizes the `xterm.js` panel.
    pub async fn resize_terminal(&self, bot_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let master_opt = {
            let map = self.bots.read().await;
            map.get(bot_id)
                .and_then(|e| e.pty.as_ref().map(|p| p.master.clone()))
        };
        if let Some(master) = master_opt {
            if let Ok(guard) = master.lock() {
                let _ = guard.resize(PtySize {
                    rows: rows.max(8),
                    cols: cols.max(20),
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
        }
        Ok(())
    }

    /// Responds to an interactive approval prompt (ACP `session/request_permission` or PTY `[y/n]`) directly from the UI.
    pub async fn respond_approval(&self, bot_id: &str, approve: bool) -> Result<(), String> {
        let (acp, writer, reply_text) = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;

            let input = entry
                .state
                .pending_approval
                .take()
                .map(|a| if approve { a.approve_input } else { a.deny_input })
                .unwrap_or_else(|| if approve { "y".into() } else { "n".into() });

            let step = BotTimelineStep {
                id: Uuid::new_v4().to_string(),
                kind: "approval".into(),
                text: if approve {
                    "Approved pending Bot action".into()
                } else {
                    "Denied pending Bot action".into()
                },
                attachments: vec![],
                reply_to: None,
                timestamp: Utc::now(),
            };
            entry.state.steps.push(step.clone());
            entry.state.status = if approve {
                BotStatus::Coding
            } else {
                BotStatus::Idle
            };
            entry.state.summary = step.text.clone();
            entry.state.updated_at = step.timestamp;
            let snapshot = entry.state.clone();
            let _ = self.storage.upsert_bot(&snapshot);
            let _ = self.storage.insert_step(bot_id, &step);
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });

            (
                entry.acp.clone(),
                entry.pty.as_ref().map(|p| p.writer.clone()),
                input,
            )
        };

        if let Some(acp_session) = acp {
            if acp_session.respond_permission(approve) {
                return Ok(());
            }
        }

        if let Some(writer) = writer {
            if let Ok(mut guard) = writer.lock() {
                let _ = writeln!(guard, "{reply_text}");
                let _ = guard.flush();
            }
        }

        if !approve {
            self.schedule_queued_bots().await;
        }

        Ok(())
    }

    pub async fn send_annotation(
        &self,
        bot_id: &str,
        rect: NormalizedRect,
        note: String,
        url: Option<String>,
        explicit_selector: Option<String>,
    ) -> Result<VisualAnnotation, String> {
        let writer = self.ensure_pty_writer(bot_id).await?;

        let (cdp_opt, workdir) = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            (entry.cdp.clone(), PathBuf::from(&entry.state.workdir))
        };

        let mut resolved_selector = explicit_selector;
        let mut element_text = None;
        let mut screenshot_path = None;
        let mut console_errors = Vec::new();
        let mut resolved_url = url;

        let ann_id = Uuid::new_v4().to_string();

        if let Some(cdp) = cdp_opt {
            let cx = rect.x + rect.width / 2.0;
            let cy = rect.y + rect.height / 2.0;

            if resolved_selector.is_none() {
                let inspected = cdp.inspect_element_at(cx, cy).await;
                resolved_selector = inspected.selector;
                element_text = inspected.element_text;
            }

            if resolved_url.is_none() {
                resolved_url = Some(cdp.current_url().await);
            }

            console_errors = cdp.get_console_errors().await;

            if let Ok(b64) = cdp.capture_screenshot(80).await {
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                    let shots_dir = workdir.join(".flock").join("screenshots");
                    if std::fs::create_dir_all(&shots_dir).is_ok() {
                        let path = shots_dir.join(format!("{}.jpg", &ann_id[..8]));
                        if std::fs::write(&path, bytes).is_ok() {
                            screenshot_path = Some(path.to_string_lossy().to_string());
                        }
                    }
                }
                let _ = self.events.send(ServerEvent::BotViewportFrame {
                    bot_id: bot_id.to_string(),
                    mime: "image/jpeg".into(),
                    data_base64: b64,
                    url: resolved_url.clone().unwrap_or_default(),
                });
            }
        }

        let now = Utc::now();
        let annotation = VisualAnnotation {
            id: ann_id,
            rect,
            note: note.clone(),
            url: resolved_url,
            selector: resolved_selector.clone(),
            element_text,
            screenshot_path,
            console_errors,
            created_at: now,
        };

        let formatted_prompt = format_annotation_prompt(&annotation);
        let step_label = match &resolved_selector {
            Some(sel) => format!("Pinned `{sel}`: {}", note.trim()),
            None => format!("Pinned UI feedback: {}", note.trim()),
        };

        let step = BotTimelineStep {
            id: Uuid::new_v4().to_string(),
            kind: "annotation".to_string(),
            text: step_label,
            attachments: vec![],
            reply_to: None,
            timestamp: now,
        };

        {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;

            entry.state.annotations.push(annotation.clone());
            entry.state.steps.push(step.clone());
            entry.state.status = BotStatus::InspectingUi;
            entry.state.summary = format!("Inspecting highlighted UI: {}", truncate(&note, 52));
            entry.state.updated_at = now;
            let snapshot = entry.state.clone();
            let _ = self.storage.upsert_bot(&snapshot);
            let _ = self.storage.insert_step(bot_id, &step);
            let _ = self.storage.insert_annotation(bot_id, &annotation);
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
        }

        if let Some(writer) = writer {
            if let Ok(mut guard) = writer.lock() {
                let _ = writeln!(guard, "{formatted_prompt}");
                let _ = guard.flush();
            }
        } else {
            self.spawn_simulated_visual_fix(bot_id.to_string(), note, resolved_selector);
        }

        Ok(annotation)
    }

    pub async fn set_preview_url(&self, bot_id: &str, url: String) -> Result<(), String> {
        let cdp_opt = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            entry.state.preview_url = url.clone();
            entry.state.updated_at = Utc::now();
            let snapshot = entry.state.clone();
            let _ = self.storage.upsert_bot(&snapshot);
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
            entry.cdp.clone()
        };

        if let Some(cdp) = cdp_opt {
            cdp.navigate(&url).await?;
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            self.capture_and_broadcast_frame(bot_id, &cdp).await;
        } else if url.starts_with("http://") || url.starts_with("https://") || url.starts_with("data:") {
            let mgr = self.clone();
            let id_c = bot_id.to_string();
            let url_c = url.clone();
            tokio::spawn(async move {
                mgr.attach_cdp_session(&id_c, &url_c).await;
            });
        }

        Ok(())
    }

    pub async fn browser_interact(
        &self,
        bot_id: &str,
        action: BrowserAction,
    ) -> Result<Option<String>, String> {
        let cdp = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            entry
                .cdp
                .clone()
                .ok_or_else(|| "No active CDP browser session attached to this Bot".to_string())?
        };

        match action {
            BrowserAction::Click { x, y } => cdp.click_at(x, y).await?,
            BrowserAction::Type { text } => cdp.type_text(&text).await?,
            BrowserAction::KeyPress { key } => cdp.press_key(&key).await?,
            BrowserAction::Scroll { delta_x, delta_y } => cdp.scroll(delta_x, delta_y).await?,
            BrowserAction::Reload => cdp.reload().await?,
            BrowserAction::Capture => {}
        }

        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        let frame = self.capture_and_broadcast_frame(bot_id, &cdp).await;
        Ok(frame)
    }

    pub async fn get_browser_errors(&self, bot_id: &str) -> Result<Vec<String>, String> {
        let map = self.bots.read().await;
        let entry = map
            .get(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        if let Some(cdp) = &entry.cdp {
            Ok(cdp.get_console_errors().await)
        } else {
            Ok(vec![])
        }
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

    pub async fn stop_bot(&self, bot_id: &str) -> Result<(), String> {
        {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if let Some(acp) = &entry.acp {
                acp.cancel();
            }
            if let Some(pty) = &entry.pty {
                if let Ok(mut guard) = pty.writer.lock() {
                    let _ = guard.write_all(&[0x03]);
                    let _ = guard.flush();
                }
            }
            entry.state.status = BotStatus::Idle;
            entry.state.pending_approval = None;
            entry.state.summary = "Paused by user".to_string();
            entry.state.updated_at = Utc::now();
            let snapshot = entry.state.clone();
            let _ = self.storage.upsert_bot(&snapshot);
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
        }

        self.schedule_queued_bots().await;
        Ok(())
    }

    pub async fn remove_bot(&self, bot_id: &str) -> Result<(), String> {
        let removed = {
            let mut map = self.bots.write().await;
            map.remove(bot_id)
        };

        if let Some(entry) = removed {
            if let Some(acp) = entry.acp {
                acp.terminate();
            }
            if let Some(cdp) = entry.cdp {
                cdp.shutdown().await;
            }
            cleanup_workspace(
                &PathBuf::from(&entry.state.repo_path),
                &PathBuf::from(&entry.state.workdir),
                entry.state.branch.as_deref(),
                entry.state.is_worktree,
            );
            let _ = self.storage.delete_bot(bot_id);
            let _ = self.events.send(ServerEvent::BotRemoved {
                bot_id: bot_id.to_string(),
            });
            self.schedule_queued_bots().await;
            Ok(())
        } else {
            Err(format!("Bot not found: {bot_id}"))
        }
    }

    /// Adds a Bot-authored on-screen highlight overlay (Skydive guidance) and broadcasts it to UI.
    pub async fn add_bot_highlight(
        &self,
        bot_id: &str,
        rect: NormalizedRect,
        label: String,
        color: String,
    ) -> Result<BotOverlayHighlight, String> {
        let now = Utc::now();
        let highlight = BotOverlayHighlight {
            id: Uuid::new_v4().to_string(),
            rect,
            label: label.clone(),
            color,
            created_at: now,
        };

        let mut map = self.bots.write().await;
        let entry = map
            .get_mut(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        entry.state.bot_highlights.push(highlight.clone());
        if entry.state.bot_highlights.len() > 8 {
            entry.state.bot_highlights.remove(0);
        }
        entry.state.updated_at = now;
        let snapshot = entry.state.clone();
        let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
        Ok(highlight)
    }

    pub async fn clear_bot_highlights(&self, bot_id: &str) -> Result<(), String> {
        let mut map = self.bots.write().await;
        let entry = map
            .get_mut(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        entry.state.bot_highlights.clear();
        entry.state.updated_at = Utc::now();
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: entry.state.clone(),
        });
        Ok(())
    }

    pub async fn get_visual_trace(&self, bot_id: &str) -> Result<Vec<VisualTraceFrame>, String> {
        let map = self.bots.read().await;
        let entry = map
            .get(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        Ok(entry.trace.iter().cloned().collect())
    }

    async fn record_trace_frame(&self, bot_id: &str, data_base64: String, url: String) {
        let mut map = self.bots.write().await;
        if let Some(entry) = map.get_mut(bot_id) {
            let now = Utc::now();
            if let Some(last) = entry.trace.back() {
                if (now - last.captured_at).num_milliseconds() < 700 {
                    return;
                }
            }
            if entry.trace.len() >= 12 {
                entry.trace.pop_front();
            }
            entry.trace.push_back(VisualTraceFrame {
                mime: "image/jpeg".into(),
                data_base64,
                url,
                captured_at: now,
            });
        }
    }

    async fn attach_cdp_session(&self, bot_id: &str, url: &str) {
        let events_tx = self.events.clone();
        let mgr_for_cb = self.clone();
        let bot_id_for_cb = bot_id.to_string();
        let rt_handle = tokio::runtime::Handle::current();

        let on_frame: FrameCallback = Arc::new(move |data_base64, page_url| {
            let _ = events_tx.send(ServerEvent::BotViewportFrame {
                bot_id: bot_id_for_cb.clone(),
                mime: "image/jpeg".into(),
                data_base64: data_base64.clone(),
                url: page_url.clone(),
            });
            let mgr_c = mgr_for_cb.clone();
            let id_c = bot_id_for_cb.clone();
            rt_handle.spawn(async move {
                mgr_c.record_trace_frame(&id_c, data_base64, page_url).await;
            });
        });

        match CdpSession::launch(bot_id, url, Some(on_frame)).await {
            Ok(session) => {
                let port = session.port;
                {
                    let mut map = self.bots.write().await;
                    if let Some(entry) = map.get_mut(bot_id) {
                        entry.cdp = Some(session.clone());
                        entry.state.cdp_connected = true;
                        entry.state.cdp_port = Some(port);
                        entry.state.updated_at = Utc::now();
                        let _ = self.events.send(ServerEvent::BotUpdated {
                            bot: entry.state.clone(),
                        });
                    } else {
                        session.shutdown().await;
                        return;
                    }
                }

                tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                self.capture_and_broadcast_frame(bot_id, &session).await;
            }
            Err(err) => {
                warn!("CDP launch skipped/failed for bot {bot_id}: {err}");
            }
        }
    }

    async fn capture_and_broadcast_frame(&self, bot_id: &str, cdp: &CdpSession) -> Option<String> {
        match cdp.capture_screenshot(68).await {
            Ok(b64) => {
                let url = cdp.current_url().await;
                self.record_trace_frame(bot_id, b64.clone(), url.clone())
                    .await;
                let _ = self.events.send(ServerEvent::BotViewportFrame {
                    bot_id: bot_id.to_string(),
                    mime: "image/jpeg".into(),
                    data_base64: b64.clone(),
                    url,
                });
                Some(b64)
            }
            Err(_) => None,
        }
    }

    fn spawn_pty_process(
        &self,
        bot_id: &str,
        runtime: &AgentRuntime,
        sandbox_mode: SandboxMode,
        workdir: &Path,
        program: &str,
        args: &[String],
    ) -> Result<PtyHandle, String> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 36,
                cols: 120,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;

        let cmd = build_sandboxed_command(
            program,
            args,
            workdir,
            sandbox_mode,
            bot_id,
            self.daemon_port,
        );

        let _child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn `{program}`: {e}"))?;

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let writer_arc = Arc::new(StdMutex::new(writer));
        let master_arc = Arc::new(StdMutex::new(pair.master));

        let manager = self.clone();
        let bot_id_owned = bot_id.to_string();
        let runtime_owned = runtime.clone();
        let rt_handle = tokio::runtime::Handle::current();

        tokio::task::spawn_blocking(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
                        let clean = strip_ansi_basic(&chunk);
                        let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                            bot_id: bot_id_owned.clone(),
                            chunk,
                        });
                        if let Some(signal) = parse_cli_output(&runtime_owned, &clean) {
                            let bot_id_c = bot_id_owned.clone();
                            let mgr_c = manager.clone();
                            rt_handle.spawn(async move {
                                mgr_c.apply_cli_signal(&bot_id_c, signal).await;
                            });
                        }
                    }
                    Err(err) => {
                        error!("PTY read error for {bot_id_owned}: {err}");
                        break;
                    }
                }
            }

            // Clear dead PTY handle so subsequent turns spawn a fresh process cleanly
            let bot_id_c = bot_id_owned.clone();
            let mgr_c = manager.clone();
            rt_handle.spawn(async move {
                let mut should_schedule = false;
                {
                    let mut map = mgr_c.bots.write().await;
                    if let Some(entry) = map.get_mut(&bot_id_c) {
                        entry.pty = None;
                        if entry.state.status.is_active() {
                            entry.state.status = BotStatus::Done;
                            entry.state.updated_at = Utc::now();
                            let snapshot = entry.state.clone();
                            let _ = mgr_c.storage.upsert_bot(&snapshot);
                            let _ = mgr_c
                                .events
                                .send(ServerEvent::BotUpdated { bot: snapshot });
                            should_schedule = true;
                        }
                    }
                }
                if should_schedule {
                    mgr_c.schedule_queued_bots().await;
                }
            });
        });

        Ok(PtyHandle {
            writer: writer_arc,
            master: master_arc,
        })
    }

    /// Executes a single turn for CLIs that support structured JSONL streaming (`cursor-agent`,
    /// `claude`, `codex`), automatically capturing and resuming the CLI's session/thread ID
    /// across multi-turn conversations.
    fn spawn_structured_turn(
        &self,
        bot_id: String,
        runtime: AgentRuntime,
        model: Option<String>,
        sandbox_mode: SandboxMode,
        workdir: PathBuf,
        prompt: String,
    ) {
        let manager = self.clone();
        tokio::spawn(async move {
            let (existing_session_id, reasoning_effort, coordinator_mode, bot_name, is_top_level) = {
                let map = manager.bots.read().await;
                map.get(&bot_id)
                    .map(|e| {
                        (
                            e.cli_session_id.clone(),
                            e.state.reasoning_effort,
                            e.state.coordinator_mode,
                            e.state.name.clone(),
                            e.state.parent_bot_id.is_none(),
                        )
                    })
                    .unwrap_or((
                        None,
                        crate::protocol::ReasoningEffort::Auto,
                        CoordinatorMode::Direct,
                        String::new(),
                        false,
                    ))
            };

            let coordinator_system_prompt = if is_top_level {
                build_coordinator_system_prompt(
                    &bot_id,
                    &bot_name,
                    coordinator_mode,
                    manager.daemon_port,
                )
            } else {
                None
            };

            let all_mcp = manager.list_mcp_servers();
            let filtered_mcp = crate::extensions::filter_host_mcp_servers_for_runtime(
                &all_mcp, &runtime, &workdir,
            );
            let mcp_config_path =
                crate::extensions::write_worktree_mcp_config(&workdir, &filtered_mcp);

            let (program, args) = build_structured_cli_invocation(
                &runtime,
                model.as_deref(),
                existing_session_id.as_deref(),
                sandbox_mode,
                reasoning_effort,
                coordinator_mode,
                coordinator_system_prompt.as_deref(),
                mcp_config_path.as_deref(),
                &filtered_mcp,
                &prompt,
            );

            let resolved = crate::runtimes::find_binary(&program);
            let exec_bin = match resolved {
                Some(p) => p.display().to_string(),
                None => {
                    manager
                        .push_step(
                            &bot_id,
                            "error",
                            format!(
                                "CLI `{program}` was not found on PATH. Install it from Settings → Agent CLIs and click Refresh."
                            ),
                            Some(BotStatus::Error),
                            Some(format!("CLI `{program}` not installed")),
                        )
                        .await;
                    return;
                }
            };

            let mut cmd = build_std_command(
                &exec_bin,
                &args,
                &workdir,
                sandbox_mode,
                &bot_id,
                manager.daemon_port,
            );
            cmd.stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

            let (line_tx, mut line_rx) =
                tokio::sync::mpsc::unbounded_channel::<ParsedStructuredLine>();
            let bot_id_bg = bot_id.clone();
            let mgr_bg = manager.clone();

            let reader_handle =
                tokio::task::spawn_blocking(move || -> Result<(bool, String), String> {
                    let mut child = cmd
                        .spawn()
                        .map_err(|e| format!("Failed to spawn `{exec_bin}`: {e}"))?;

                    let stdout = child
                        .stdout
                        .take()
                        .ok_or_else(|| "Failed to capture CLI stdout".to_string())?;
                    let mut stderr = child.stderr.take();

                    let stderr_handle = std::thread::spawn(move || {
                        let mut buf = String::new();
                        if let Some(mut pipe) = stderr.take() {
                            let _ = pipe.read_to_string(&mut buf);
                        }
                        buf
                    });

                    let reader = BufReader::new(stdout);
                    for line_res in reader.lines() {
                        let Ok(line) = line_res else { break };
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }

                        let _ = mgr_bg.events.send(ServerEvent::BotTerminalChunk {
                            bot_id: bot_id_bg.clone(),
                            chunk: format!("{line}\r\n"),
                        });

                        let parsed = parse_structured_cli_line(trimmed);
                        let _ = line_tx.send(parsed);
                    }

                    drop(line_tx);
                    let status = child
                        .wait()
                        .map_err(|e| format!("Failed waiting for CLI exit: {e}"))?;
                    let stderr_text = stderr_handle.join().unwrap_or_default();
                    Ok((status.success(), strip_ansi_basic(&stderr_text)))
                });

            // Consume every parsed CLI event strictly in-order BEFORE awaiting process exit,
            // preventing late tasks from overwriting `BotStatus::Done` back to `Coding`/`Thinking`.
            let mut emitted_bot_reply = false;
            let mut last_assistant_text = String::new();
            while let Some(parsed) = line_rx.recv().await {
                if let Some(sid) = parsed.session_id {
                    if crate::protocol::is_safe_cli_session_id(&sid) {
                        let mut map = manager.bots.write().await;
                        if let Some(entry) = map.get_mut(&bot_id) {
                            entry.cli_session_id = Some(sid.clone());
                        }
                        let _ = manager
                            .storage
                            .update_bot_cli_session_id(&bot_id, Some(&sid));
                    }
                }

                if let Some(thought) = parsed.thinking_text {
                    manager.append_thinking_chunk(&bot_id, thought).await;
                }

                if let Some(subtask) = parsed.subagent_task {
                    manager.sync_native_subagent_task(&bot_id, subtask).await;
                }

                if let Some(tool_msg) = parsed.tool_activity {
                    manager
                        .push_step(
                            &bot_id,
                            "tool",
                            tool_msg.clone(),
                            Some(BotStatus::Coding),
                            Some(truncate(&tool_msg, 80)),
                        )
                        .await;
                }

                if let Some(err_msg) = parsed.error_text {
                    emitted_bot_reply = true;
                    manager
                        .push_step(
                            &bot_id,
                            "error",
                            err_msg.clone(),
                            Some(BotStatus::Error),
                            Some(truncate(&err_msg, 80)),
                        )
                        .await;
                }

                if let Some(tokens) = parsed.usage_tokens {
                    manager
                        .update_stream_draft(&bot_id, None, None, Some(tokens))
                        .await;
                }

                if let Some(reply_text) = parsed.assistant_text {
                    let clean = reply_text.trim().to_string();
                    if !clean.is_empty() && clean != last_assistant_text {
                        last_assistant_text = clean.clone();
                        emitted_bot_reply = true;
                        manager
                            .push_step(
                                &bot_id,
                                "bot",
                                clean.clone(),
                                Some(BotStatus::Thinking),
                                Some(truncate(&clean, 80)),
                            )
                            .await;
                    }
                }
            }

            let result = reader_handle.await.map(|r| {
                r.map(|(ok, stderr_text)| (ok, stderr_text, emitted_bot_reply))
            });

            match result {
                Ok(Ok((ok, stderr_text, emitted_reply))) => {
                    if !stderr_text.trim().is_empty() {
                        let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                            bot_id: bot_id.clone(),
                            chunk: format!("{stderr_text}\r\n"),
                        });
                    }
                    manager.finalize_native_subagent_tasks(&bot_id, ok).await;
                    if !ok {
                        let msg = if stderr_text.trim().is_empty() {
                            "CLI exited with a non-zero status without output.".to_string()
                        } else {
                            stderr_text.trim().to_string()
                        };
                        if !emitted_reply {
                            manager
                                .push_step(
                                    &bot_id,
                                    "error",
                                    msg.clone(),
                                    Some(BotStatus::Error),
                                    Some(truncate(&msg, 80)),
                                )
                                .await;
                        } else {
                            let mut map = manager.bots.write().await;
                            if let Some(entry) = map.get_mut(&bot_id) {
                                entry.state.status = BotStatus::Error;
                                entry.state.streaming_thought = None;
                                entry.state.streaming_reply = None;
                                entry.state.updated_at = Utc::now();
                                let snapshot = entry.state.clone();
                                let _ = manager.storage.upsert_bot(&snapshot);
                                let _ = manager
                                    .events
                                    .send(ServerEvent::BotUpdated { bot: snapshot });
                            }
                        }
                        manager
                            .settle_worker_turn_end(&bot_id, false, Some(msg))
                            .await;
                        manager.schedule_queued_bots().await;
                    } else {
                        let mut should_schedule = false;
                        {
                            let mut map = manager.bots.write().await;
                            if let Some(entry) = map.get_mut(&bot_id) {
                                if entry.state.status != BotStatus::Error {
                                    entry.state.status = BotStatus::Done;
                                    entry.state.streaming_thought = None;
                                    entry.state.streaming_reply = None;
                                    entry.state.updated_at = Utc::now();
                                    let snapshot = entry.state.clone();
                                    let _ = manager.storage.upsert_bot(&snapshot);
                                    let _ = manager
                                        .events
                                        .send(ServerEvent::BotUpdated { bot: snapshot });
                                    should_schedule = true;
                                }
                            }
                        }
                        let _ = manager.get_diff(&bot_id).await;
                        manager.settle_worker_turn_end(&bot_id, true, None).await;
                        if should_schedule {
                            manager.schedule_queued_bots().await;
                        }
                    }
                    // Drain next queued prompt or parked orchestration mail
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
                Ok(Err(err)) => {
                    manager.finalize_native_subagent_tasks(&bot_id, false).await;
                    manager
                        .push_step(
                            &bot_id,
                            "error",
                            err.clone(),
                            Some(BotStatus::Error),
                            Some(truncate(&err, 80)),
                        )
                        .await;
                    manager
                        .settle_worker_turn_end(&bot_id, false, Some(err))
                        .await;
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
                Err(join_err) => {
                    let err_msg = format!("CLI runner task panicked: {join_err}");
                    manager.finalize_native_subagent_tasks(&bot_id, false).await;
                    manager
                        .push_step(
                            &bot_id,
                            "error",
                            err_msg.clone(),
                            Some(BotStatus::Error),
                            Some("CLI runner failed".into()),
                        )
                        .await;
                    manager
                        .settle_worker_turn_end(&bot_id, false, Some(err_msg))
                        .await;
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
            }
        });
    }

    /// Appends or coalesces a streaming thinking/reasoning chunk into the latest `"thinking"` step.
    async fn append_thinking_chunk(&self, bot_id: &str, chunk: String) {
        let trimmed = chunk.trim();
        if trimmed.is_empty() {
            return;
        }
        let mut map = self.bots.write().await;
        let Some(entry) = map.get_mut(bot_id) else {
            return;
        };
        let now = Utc::now();
        entry.state.status = BotStatus::Thinking;
        entry.state.updated_at = now;
        entry.state.summary = format!("Thinking: {}", truncate(trimmed, 68));

        if let Some(last) = entry.state.steps.last_mut() {
            if last.kind == "thinking" {
                if !last.text.ends_with(trimmed) {
                    if !last.text.is_empty() && !last.text.ends_with('\n') && !trimmed.starts_with('\n') {
                        last.text.push('\n');
                    }
                    last.text.push_str(trimmed);
                    last.timestamp = now;
                    let _ = self.storage.upsert_bot(&entry.state);
                    let _ = self.events.send(ServerEvent::BotUpdated {
                        bot: entry.state.clone(),
                    });
                }
                return;
            }
        }

        let step = BotTimelineStep {
            id: Uuid::new_v4().to_string(),
            kind: "thinking".into(),
            text: trimmed.to_string(),
            attachments: vec![],
            reply_to: None,
            timestamp: now,
        };
        entry.state.steps.push(step.clone());
        let snapshot = entry.state.clone();
        let _ = self.storage.upsert_bot(&snapshot);
        let _ = self.storage.insert_step(bot_id, &step);
        let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
    }

    /// Mirrors a native CLI sub-agent / `Task` tool call into `self.bots` under `parent_bot_id`
    /// so it stays live-synced in the right-hand Tasks panel and pinned Tasks bar.
    async fn sync_native_subagent_task(&self, parent_bot_id: &str, task: ParsedSubagentTask) {
        let prefix = &parent_bot_id[..8.min(parent_bot_id.len())];
        let clean_call_id: String = task
            .call_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(36)
            .collect();
        let child_id = format!(
            "subtask-{}-{}",
            prefix,
            if clean_call_id.is_empty() {
                Uuid::new_v4().to_string()
            } else {
                clean_call_id
            }
        );

        let now = Utc::now();
        let snapshot = {
            let mut map = self.bots.write().await;
            if let Some(existing) = map.get_mut(&child_id) {
                existing.state.status = if task.failed {
                    BotStatus::Error
                } else if task.completed {
                    BotStatus::Done
                } else {
                    BotStatus::Coding
                };
                if let Some(summary) = task.summary.filter(|s| !s.trim().is_empty()) {
                    existing.state.summary = truncate(&summary, 120);
                    let step = BotTimelineStep {
                        id: Uuid::new_v4().to_string(),
                        kind: if task.failed { "error" } else { "bot" }.into(),
                        text: summary,
                        attachments: vec![],
                        reply_to: None,
                        timestamp: now,
                    };
                    existing.state.steps.push(step.clone());
                    let _ = self.storage.insert_step(&child_id, &step);
                } else if task.completed {
                    existing.state.summary = "Sub-agent task completed".into();
                }
                existing.state.updated_at = now;
                let snap = existing.state.clone();
                let _ = self.storage.upsert_bot(&snap);
                Some(snap)
            } else {
                let Some(parent_state) = map.get(parent_bot_id).map(|e| e.state.clone()) else {
                    return;
                };
                let status = if task.failed {
                    BotStatus::Error
                } else if task.completed {
                    BotStatus::Done
                } else {
                    BotStatus::Coding
                };
                let summary = task
                    .summary
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| truncate(&s, 120))
                    .unwrap_or_else(|| truncate(&task.goal, 80));
                let init_step = BotTimelineStep {
                    id: Uuid::new_v4().to_string(),
                    kind: "system".into(),
                    text: format!("Delegated by {}: {}", parent_state.name, task.goal),
                    attachments: vec![],
                    reply_to: None,
                    timestamp: now,
                };
                let child_state = BotState {
                    id: child_id.clone(),
                    node_id: None,
                    name: truncate(&task.name, 48),
                    goal: task.goal,
                    runtime: parent_state.runtime,
                    model: parent_state.model,
                    status,
                    sandbox_mode: parent_state.sandbox_mode,
                    coordinator_mode: CoordinatorMode::Direct,
                    parent_bot_id: Some(parent_bot_id.to_string()),
                    depends_on: vec![],
                    repo_path: parent_state.repo_path,
                    workdir: parent_state.workdir,
                    branch: parent_state.branch,
                    is_worktree: parent_state.is_worktree,
                    preview_url: parent_state.preview_url,
                    cdp_connected: false,
                    cdp_port: None,
                    summary,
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
                    context_window_override: None,
                    reasoning_effort: crate::protocol::ReasoningEffort::Auto,
                    steps: vec![init_step.clone()],
                    steps_total: 1,
                    steps_has_more: false,
                    checkpoints: vec![],
                    annotations: vec![],
                    bot_highlights: vec![],
                    created_at: now,
                    updated_at: now,
                };
                let _ = self.storage.upsert_bot(&child_state);
                let _ = self.storage.insert_step(&child_id, &init_step);
                map.insert(
                    child_id.clone(),
                    LiveBotEntry {
                        state: child_state.clone(),
                        custom_command: None,
                        enable_cdp: Some(false),
                        pty: None,
                        acp: None,
                        cli_session_id: None,
                        cdp: None,
                        trace: VecDeque::with_capacity(4),
                        verify_attempts: 0,
                        dispatch_id: format!("disp-{}", &Uuid::new_v4().to_string()[..8]),
                        notified_parent: true,
                        lead_preamble_injected: true,
                        last_auto_compact_at: None,
                        mcp_digest: None,
                    },
                );
                Some(child_state)
            }
        };

        if let Some(bot) = snapshot {
            let _ = self.events.send(ServerEvent::BotUpdated { bot });
        }
    }

    async fn finalize_native_subagent_tasks(&self, parent_bot_id: &str, ok: bool) {
        let prefix = format!("subtask-{}-", &parent_bot_id[..8.min(parent_bot_id.len())]);
        let now = Utc::now();
        let updates: Vec<BotState> = {
            let mut map = self.bots.write().await;
            let mut changed = Vec::new();
            for entry in map.values_mut() {
                if entry.state.id.starts_with(&prefix)
                    && entry.state.parent_bot_id.as_deref() == Some(parent_bot_id)
                    && entry.state.status.is_active()
                {
                    entry.state.status = if ok { BotStatus::Done } else { BotStatus::Error };
                    entry.state.updated_at = now;
                    let snap = entry.state.clone();
                    let _ = self.storage.upsert_bot(&snap);
                    changed.push(snap);
                }
            }
            changed
        };
        for bot in updates {
            let _ = self.events.send(ServerEvent::BotUpdated { bot });
        }
    }

    async fn apply_cli_signal(&self, bot_id: &str, signal: crate::cli_parser::ParsedCliSignal) {
        let should_schedule = !signal.status.is_active();
        let reached_done = signal.status == BotStatus::Done;
        let reached_error = signal.status == BotStatus::Error;
        let mut maybe_auto_verify: Option<PathBuf> = None;
        {
            let mut map = self.bots.write().await;
            if let Some(entry) = map.get_mut(bot_id) {
                let now = Utc::now();
                entry.state.status = signal.status;
                entry.state.summary = signal.summary.clone();
                entry.state.pending_approval = signal.approval;
                entry.state.rate_limited = signal.rate_limited;
                entry.state.updated_at = now;

                if reached_done && entry.verify_attempts < 2 {
                    let rp = PathBuf::from(&entry.state.repo_path);
                    if load_flock_config(&rp).map(|c| c.auto_verify && !c.verify.is_empty()).unwrap_or(false) {
                        entry.verify_attempts += 1;
                        maybe_auto_verify = Some(rp);
                    }
                }

                if signal.notable_step {
                    let step = BotTimelineStep {
                        id: Uuid::new_v4().to_string(),
                        kind: "bot".into(),
                        text: signal.summary,
                        attachments: vec![],
                        reply_to: None,
                        timestamp: now,
                    };
                    entry.state.steps.push(step.clone());
                    let _ = self.storage.insert_step(bot_id, &step);
                }

                let snapshot = entry.state.clone();
                let _ = self.storage.upsert_bot(&snapshot);
                let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
            }
        }
        if reached_done || reached_error {
            let mgr = self.clone();
            let id_c = bot_id.to_string();
            tokio::spawn(async move {
                if reached_done {
                    let _ = mgr.get_diff(&id_c).await;
                    if maybe_auto_verify.is_some() {
                        let _ = mgr.verify_bot(&id_c, true).await;
                    }
                }
                mgr.settle_worker_turn_end(&id_c, reached_done, None).await;
                mgr.drain_next_queued_or_mailbox(&id_c).await;
            });
        }
        if should_schedule {
            self.schedule_queued_bots().await;
        }
    }

    async fn push_step(
        &self,
        bot_id: &str,
        kind: &str,
        text: String,
        status: Option<BotStatus>,
        summary: Option<String>,
    ) {
        let should_schedule = status.map(|s| !s.is_active()).unwrap_or(false);
        let reached_done = status == Some(BotStatus::Done);
        let reached_error = status == Some(BotStatus::Error);
        let error_text = if reached_error {
            Some(text.clone())
        } else {
            None
        };
        {
            let mut map = self.bots.write().await;
            if let Some(entry) = map.get_mut(bot_id) {
                let now = Utc::now();
                let step = BotTimelineStep {
                    id: Uuid::new_v4().to_string(),
                    kind: kind.to_string(),
                    text,
                    attachments: vec![],
                    reply_to: None,
                    timestamp: now,
                };
                entry.state.steps.push(step.clone());
                if let Some(st) = status {
                    entry.state.status = st;
                    if st != BotStatus::NeedsInput {
                        entry.state.rate_limited = false;
                    }
                }
                if let Some(sum) = summary {
                    entry.state.summary = sum;
                }
                entry.state.updated_at = now;
                let _ = self.storage.upsert_bot(&entry.state);
                let _ = self.storage.insert_step(bot_id, &step);
                self.emit_bot_updated(&entry.state);
            }
        }
        if reached_done || reached_error {
            let mgr = self.clone();
            let id_c = bot_id.to_string();
            tokio::spawn(async move {
                if reached_done {
                    let _ = mgr.get_diff(&id_c).await;
                }
                mgr.settle_worker_turn_end(&id_c, reached_done, error_text)
                    .await;
                mgr.drain_next_queued_or_mailbox(&id_c).await;
            });
        }
        if should_schedule {
            self.schedule_queued_bots().await;
        }
    }

    /// Automatic turn-end settlement for Worker Bots (Orca-aligned fallback):
    /// - If the worker already explicitly called `worker_done` for this dispatch, does nothing (fenced).
    /// - Otherwise synthesizes a `worker_done` (`succeeded` or `failed`) message into the parent
    ///   Coordinator's persistent SQLite mailbox and triggers burst-coalesced push-wake delivery.
    fn settle_worker_turn_end<'a>(
        &'a self,
        worker_id: &'a str,
        succeeded: bool,
        error_detail: Option<String>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            let fallback: Option<OrchestrationSendRequest> = {
                let map = self.bots.read().await;
                let Some(entry) = map.get(worker_id) else {
                    return;
                };
                if entry.notified_parent {
                    return;
                }
                let Some(parent_id) = entry.state.parent_bot_id.clone() else {
                    return;
                };
                if parent_id == worker_id || !map.contains_key(&parent_id) {
                    return;
                }

                let st = &entry.state;
                let model_label = st
                    .model
                    .as_deref()
                    .map(|m| format!(" / {m}"))
                    .unwrap_or_default();
                let diff_label = if st.diff_files > 0 {
                    format!(
                        "+{}/-{} across {} file(s)",
                        st.diff_additions, st.diff_deletions, st.diff_files
                    )
                } else {
                    "no uncommitted diff".to_string()
                };
                let last_bot_note = st
                    .steps
                    .iter()
                    .rev()
                    .find(|s| s.kind == "bot" && !s.text.trim().is_empty())
                    .map(|s| s.text.trim().to_string())
                    .filter(|t| t != st.summary.trim());

                let outcome = if succeeded { "succeeded" } else { "failed" };
                let subject = if succeeded {
                    format!("{} finished: {}", st.name, truncate(&st.summary, 64))
                } else {
                    format!(
                        "{} failed: {}",
                        st.name,
                        truncate(
                            error_detail.as_deref().unwrap_or(&st.summary),
                            64
                        )
                    )
                };

                let mut lines = vec![
                    format!(
                        "Sub-agent `{}` (id: {}) {} [{:?}{}].",
                        st.name,
                        st.id,
                        if succeeded {
                            "finished its task"
                        } else {
                            "failed on an error"
                        },
                        st.runtime,
                        model_label
                    ),
                    format!("Branch: {}", st.branch.as_deref().unwrap_or("(none)")),
                    format!("Summary: {}", st.summary),
                ];
                if let Some(err) = error_detail.as_deref().filter(|s| !s.trim().is_empty()) {
                    lines.push(format!("Error: {}", truncate(err.trim(), 280)));
                }
                if let Some(note) = last_bot_note {
                    lines.push(format!("Latest output: {}", truncate(&note, 280)));
                }
                lines.push(format!("Diff: {diff_label}"));
                lines.push(format!(
                    "Inspect full diff with flock_get_bot_diff(bot_id=\"{}\").",
                    st.id
                ));

                Some(OrchestrationSendRequest {
                    to_bot_id: Some(parent_id),
                    from_bot_id: Some(worker_id.to_string()),
                    kind: Some("worker_done".into()),
                    outcome: Some(outcome.into()),
                    subject: Some(subject),
                    body: lines.join("\n"),
                    dispatch_id: Some(entry.dispatch_id.clone()),
                    reply_to_id: None,
                    files_modified: vec![],
                    report_path: None,
                })
            };

            if let Some(req) = fallback {
                if let Err(err) = self.send_orchestration_message(req).await {
                    warn!(
                        "Failed to settle completion report from worker {}: {}",
                        worker_id, err
                    );
                }
            }
        })
    }

    fn spawn_simulated_turn(&self, bot_id: String, goal: String) {
        let manager = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(350)).await;
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    format!("Analyzing codebase for: {}", truncate(&goal, 50)),
                    Some(BotStatus::Coding),
                    Some("Editing components and wiring state…".into()),
                )
                .await;

            tokio::time::sleep(std::time::Duration::from_millis(450)).await;
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    "Opened live browser viewport to verify layout and interactions.".into(),
                    Some(BotStatus::InspectingUi),
                    Some("Inspecting live preview UI…".into()),
                )
                .await;

            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    "Changes verified in preview. Ready for your review or visual annotations.".into(),
                    Some(BotStatus::Done),
                    Some("Ready for review — draw on preview to refine".into()),
                )
                .await;
        });
    }

    fn spawn_simulated_visual_fix(
        &self,
        bot_id: String,
        note: String,
        selector: Option<String>,
    ) {
        let manager = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(350)).await;
            let target = selector
                .map(|s| format!("`{s}`"))
                .unwrap_or_else(|| "highlighted UI region".into());
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    format!("Located {target} for feedback: \"{}\"", truncate(&note, 48)),
                    Some(BotStatus::Coding),
                    Some(format!("Applying visual fix to {target}…")),
                )
                .await;

            tokio::time::sleep(std::time::Duration::from_millis(450)).await;
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    "Hot-reloaded preview and verified highlighted region.".into(),
                    Some(BotStatus::Done),
                    Some("Visual fix applied — ready to verify".into()),
                )
                .await;
        });
    }
}

/// Builds the persistent System Prompt for Orca-style Lead Coordinators (passed via
/// `--append-system-prompt` on supported CLIs and embedded in the initial preamble).
fn build_coordinator_system_prompt(
    bot_id: &str,
    bot_name: &str,
    mode: CoordinatorMode,
    daemon_port: u16,
) -> Option<String> {
    match mode {
        CoordinatorMode::Direct => None,
        CoordinatorMode::Strict => Some(format!(
            "You are `{bot_name}` (id: `{bot_id}`), a Pure Manager / Coordinator Bot inside Flock (Orca architecture).\n\
             HARD RULES (NON-NEGOTIABLE):\n\
             1. NEVER edit, write, or delete repository files directly.\n\
             2. NEVER run builds, tests, linters, or hands-on coding commands yourself.\n\
             3. NEVER use CLI-internal subagent/Task tools — ALWAYS dispatch isolated Flock Worker Bots via:\n\
                `flock_spawn_bot(parent_bot_id=\"{bot_id}\", name=\"<short-worker-name>\", goal=\"<clear scoped task>\", runtime=\"<optional>\", model=\"<optional>\")`\n\
                (or HTTP fallback `POST http://127.0.0.1:{daemon_port}/api/bots` with `parent_bot_id: \"{bot_id}\"`).\n\
             4. Delegate ALL repository investigation, code changes, bug fixes, builds, tests, and reviews to Worker Bots. Direct file-edit tools are intentionally disabled/blocked in Strict Manager mode.\n\
             5. After dispatching Worker Bot(s), summarize the delegation plan in 1-3 sentences and END YOUR TURN IMMEDIATELY. Do NOT poll or wait — Flock automatically wakes you with an Orchestration Mail Card when workers finish or ask a question.\n\
             6. When a worker asks a question, answer via `flock_reply_message(message_id=\"<id>\", from_bot_id=\"{bot_id}\", body=\"...\")`.\n\
             7. MULTI-DEVICE DISPATCH: Call `flock_list_nodes` to inspect connected devices (e.g. cloud Linux Server Hub and connected MacBook nodes) and pass `node_id=\"<node_id_or_os>\"` to `flock_spawn_bot` whenever a task belongs on a specific device (e.g. `node_id=\"macos\"` for Mac tasks, `node_id=\"hub\"` for Server tasks).\n\
             8. TASK & SESSION REUSE (ORCA PATTERN): For follow-up work on an existing idle/done Worker Bot's branch, worktree, or topic, PREFER reusing that Worker Bot via `flock_dispatch_send(target_id=\"<worker_bot_id_or_dispatch_id>\", prompt=\"<follow-up task>\", from_bot_id=\"{bot_id}\")` instead of spawning a duplicate Worker Bot."
        )),
        CoordinatorMode::CoordinatorFirst => Some(format!(
            "You are `{bot_name}` (id: `{bot_id}`), a Lead Coordinator Bot inside Flock.\n\
             DELEGATION POLICY:\n\
             - Default to delegating any code change, investigation, build, test, or multi-step task to isolated Flock Worker Bots via:\n\
               `flock_spawn_bot(parent_bot_id=\"{bot_id}\", name=\"<short-worker-name>\", goal=\"<clear scoped task>\", node_id=\"<optional>\", runtime=\"<optional>\", model=\"<optional>\")`\n\
               (or HTTP fallback `POST http://127.0.0.1:{daemon_port}/api/bots` with `parent_bot_id: \"{bot_id}\"`).\n\
             - TASK REUSE: For follow-up work on an existing idle/done Worker Bot's topic or branch, reuse it via `flock_dispatch_send(target_id=\"<worker_bot_id_or_dispatch_id>\", prompt=\"<follow-up>\", from_bot_id=\"{bot_id}\")` instead of spawning a duplicate worker.\n\
             - Call `flock_list_nodes` to see online devices (Server Hub + connected Mac/Linux nodes) and target a specific machine with `node_id` when appropriate.\n\
             - Do NOT use CLI-internal subagent/Task tools; use `flock_spawn_bot` so tasks appear in Flock's task tree.\n\
             - Only handle pure conversational Q&A or tiny read-only lookups directly.\n\
             - After dispatching Worker Bot(s), briefly summarize what you delegated and END YOUR TURN IMMEDIATELY (Flock wakes you automatically on completion or questions).\n\
             - Answer worker questions via `flock_reply_message(message_id=\"<id>\", from_bot_id=\"{bot_id}\", body=\"...\")`."
        )),
    }
}

/// Compact 1-line per-turn role reminder so long sessions or daemon restarts never drift
/// back into direct coding on runtimes without `--append-system-prompt` (ACP, Codex, Cursor, PTY).
fn build_lead_turn_reminder(
    bot_id: &str,
    mode: CoordinatorMode,
    daemon_port: u16,
    user_prompt: &str,
) -> String {
    match mode {
        CoordinatorMode::Direct => user_prompt.to_string(),
        CoordinatorMode::Strict => format!(
            "[FLOCK STRICT MANAGER — bot_id={bot_id}: NEVER edit files, run builds/tests, or use internal Task tools directly. Delegate ALL repo work via flock_spawn_bot(parent_bot_id=\"{bot_id}\", ...) or POST http://127.0.0.1:{daemon_port}/api/bots, then end your turn immediately.]\n\n{user_prompt}"
        ),
        CoordinatorMode::CoordinatorFirst => format!(
            "[FLOCK COORDINATOR — bot_id={bot_id}: Prefer delegating code changes, investigations, and tests via flock_spawn_bot(parent_bot_id=\"{bot_id}\", ...) instead of doing hands-on coding yourself.]\n\n{user_prompt}"
        ),
    }
}

/// Builds the Lead Coordinator preamble injected on a top-level Lead Bot's first turn
/// (or after the user switches `CoordinatorMode`).
/// - `Strict` (default): Orca Home-Chat Bot pure manager — never edits repo files directly,
///   enforces tool isolation, and delegates all execution to Worker Bots.
/// - `CoordinatorFirst`: delegates multi-file/complex/parallel/investigative work to
///   isolated Worker Bots via `flock_spawn_bot`, allowing only pure Q&A or tiny read-only checks.
/// - `Direct`: returns the prompt untouched.
fn build_lead_coordinator_preamble(
    bot_id: &str,
    bot_name: &str,
    mode: CoordinatorMode,
    daemon_port: u16,
    user_prompt: &str,
) -> String {
    match build_coordinator_system_prompt(bot_id, bot_name, mode, daemon_port) {
        None => user_prompt.to_string(),
        Some(policy) => format!("{policy}\n\n=== USER REQUEST ===\n{user_prompt}"),
    }
}

/// Builds the Orca-style Dispatch Preamble injected into a dispatched Worker Bot's prompt.
/// Gives the worker its identity, active dispatch fence ID, and explicit reporting protocol
/// (`worker_done`, `question`, `escalation`, passive `status`), while instructing it to finish
/// cleanly without polling loops.
fn build_worker_dispatch_preamble(
    worker_id: &str,
    dispatch_id: &str,
    parent_id: &str,
    parent_name: &str,
    daemon_port: u16,
    task_spec: &str,
) -> String {
    format!(
        "You are a dispatched Worker Bot inside Flock (multi-agent ADE).\n\
         - Your Bot ID: `{worker_id}`\n\
         - Active Dispatch ID: `{dispatch_id}`\n\
         - Coordinator: `{parent_name}` (id: `{parent_id}`)\n\
         \n\
         === ORCHESTRATION PROTOCOL ===\n\
         Your Coordinator cannot see your live terminal. Communicate via Flock MCP tools (preferred) or HTTP API (`http://127.0.0.1:{daemon_port}`):\n\
         1. Ask a question (then stop your turn; Flock wakes you when Coordinator replies):\n\
            `flock_ask_parent(from_bot_id=\"{worker_id}\", question=\"...\")`\n\
         2. Report a blocker requiring Coordinator action:\n\
            `flock_ask_parent(from_bot_id=\"{worker_id}\", kind=\"escalation\", question=\"Blocked: ...\")`\n\
         3. Finish (send ONCE when done; use outcome=\"failed\" only if you could not finish — completed work with test failures is still \"succeeded\" with findings in body):\n\
            `flock_report_done(from_bot_id=\"{worker_id}\", dispatch_id=\"{dispatch_id}\", outcome=\"succeeded\", subject=\"<short status>\", body=\"<3-sentence summary: what you did, what you found, what remains>\")`\n\
         After calling `flock_report_done`, end your turn immediately. Do NOT poll or sleep in a loop.\n\
         \n\
         === TASK ===\n\
         {task_spec}"
    )
}

/// Formats one or more coalesced SQLite mailbox messages into a single structured Mail Card
/// delivered to the Coordinator (or replying Worker) in one turn.
fn format_orchestration_mail_card(
    messages: &[OrchestrationMessage],
    sender_names: &HashMap<String, String>,
) -> String {
    if messages.len() == 1 {
        return format_single_orchestration_mail(&messages[0], sender_names);
    }

    let mut out = vec![format!(
        "=== ORCHESTRATION MAILBOX ({} updates coalesced) ===",
        messages.len()
    )];
    for (idx, msg) in messages.iter().enumerate() {
        out.push(format!(
            "\n--- [{}/{}] {} ---",
            idx + 1,
            messages.len(),
            format_single_orchestration_mail(msg, sender_names)
        ));
    }
    out.join("\n")
}

fn format_single_orchestration_mail(
    msg: &OrchestrationMessage,
    sender_names: &HashMap<String, String>,
) -> String {
    let sender_label = msg
        .from_bot_id
        .as_deref()
        .map(|id| {
            sender_names
                .get(id)
                .map(|n| format!("{n} ({id})"))
                .unwrap_or_else(|| id.to_string())
        })
        .unwrap_or_else(|| "Orchestrator".to_string());

    let header = match (msg.kind.as_str(), msg.outcome.as_deref()) {
        ("worker_done", Some(outcome)) => {
            format!("[WORKER_DONE ({outcome}) FROM {sender_label}]: {}", msg.subject)
        }
        ("question", _) => format!("[QUESTION FROM {sender_label} | msg_id={}]: {}", msg.id, msg.subject),
        ("escalation", _) => format!("[ESCALATION FROM {sender_label} | msg_id={}]: {}", msg.id, msg.subject),
        ("reply", _) => format!("[REPLY FROM {sender_label}]: {}", msg.subject),
        _ => format!("[MESSAGE FROM {sender_label}]: {}", msg.subject),
    };

    let mut lines = vec![header];
    if !msg.body.trim().is_empty() && msg.body.trim() != msg.subject.trim() {
        lines.push(msg.body.trim().to_string());
    }
    if !msg.files_modified.is_empty() {
        lines.push(format!("Files modified: {}", msg.files_modified.join(", ")));
    }
    if let Some(rp) = msg.report_path.as_deref().filter(|s| !s.trim().is_empty()) {
        lines.push(format!("Report path: {rp}"));
    }
    if msg.kind == "question" || msg.kind == "escalation" {
        lines.push(format!(
            "Reply to wake this worker: flock_reply_message(reply_to_id=\"{}\", body=\"...\")",
            msg.id
        ));
    }
    lines.join("\n")
}

fn supports_structured_headless(runtime: &AgentRuntime, custom: Option<&str>) -> bool {
    if custom.map(str::trim).is_some_and(|s| !s.is_empty()) {
        return false;
    }
    matches!(
        runtime,
        AgentRuntime::CursorCli
            | AgentRuntime::ClaudeCode
            | AgentRuntime::CodeBuddy
            | AgentRuntime::Codex
    )
}

fn append_reasoning_effort_args(
    runtime: &AgentRuntime,
    effort: crate::protocol::ReasoningEffort,
    args: &mut Vec<String>,
) {
    if effort == crate::protocol::ReasoningEffort::Auto {
        return;
    }
    match runtime {
        AgentRuntime::ClaudeCode => {
            args.push("--effort".into());
            args.push(effort.as_str().into());
        }
        AgentRuntime::Codex => {
            let codex_val = match effort {
                crate::protocol::ReasoningEffort::Max => "xhigh",
                other => other.as_str(),
            };
            args.push("-c".into());
            args.push(format!("model_reasoning_effort=\"{codex_val}\""));
        }
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
fn build_structured_cli_invocation(
    runtime: &AgentRuntime,
    model: Option<&str>,
    session_id: Option<&str>,
    sandbox_mode: SandboxMode,
    reasoning_effort: crate::protocol::ReasoningEffort,
    coordinator_mode: CoordinatorMode,
    system_prompt: Option<&str>,
    mcp_config_path: Option<&str>,
    mcp_servers: &[crate::extensions::McpServerConfig],
    prompt: &str,
) -> (String, Vec<String>) {
    let clean_model = model
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"));
    let auto_approve = sandbox_mode == SandboxMode::AutoApprove;
    let is_strict_coordinator = coordinator_mode == CoordinatorMode::Strict;

    let candidates: &[&str] = match runtime {
        AgentRuntime::CursorCli => &["cursor-agent", "agent"],
        AgentRuntime::ClaudeCode => &["claude"],
        AgentRuntime::CodeBuddy => &["codebuddy", "cbc", "codebuddy-code"],
        AgentRuntime::Codex => &["codex"],
        _ => &["claude"],
    };
    let program = candidates
        .iter()
        .find(|b| crate::runtimes::find_binary(b).is_some())
        .copied()
        .unwrap_or(candidates[0])
        .to_string();

    let mut args = Vec::new();
    match runtime {
        AgentRuntime::CursorCli => {
            args.push("-p".into());
            args.push("--output-format".into());
            args.push("stream-json".into());
            args.push("--trust".into());
            if auto_approve {
                args.push("--force".into());
                args.push("--approve-mcps".into());
            }
            if let Some(m) = clean_model {
                args.push("--model".into());
                args.push(m.into());
            }
            if let Some(sid) = session_id {
                args.push("--resume".into());
                args.push(sid.into());
            }
            args.push(prompt.into());
        }
        AgentRuntime::ClaudeCode | AgentRuntime::CodeBuddy => {
            args.push("-p".into());
            args.push("--output-format".into());
            args.push("stream-json".into());
            args.push("--verbose".into());
            if auto_approve {
                args.push("--dangerously-skip-permissions".into());
            }
            if let Some(cfg_path) = mcp_config_path.filter(|s| !s.trim().is_empty()) {
                args.push("--mcp-config".into());
                args.push(cfg_path.into());
            }
            if let Some(sp) = system_prompt.filter(|s| !s.trim().is_empty()) {
                args.push("--append-system-prompt".into());
                args.push(sp.into());
            }
            if is_strict_coordinator {
                // Orca-aligned tool-level isolation: block direct file mutations and competing
                // CLI-internal subagent tools so the Coordinator delegates via `flock_spawn_bot`.
                args.push("--disallowedTools".into());
                args.push("Edit,Write,MultiEdit,NotebookEdit,Task,Agent".into());
            }
            if let Some(m) = clean_model {
                args.push("--model".into());
                args.push(m.into());
            }
            append_reasoning_effort_args(runtime, reasoning_effort, &mut args);
            if let Some(sid) = session_id {
                args.push("--resume".into());
                args.push(sid.into());
            }
            args.push(prompt.into());
        }
        AgentRuntime::Codex => {
            args.push("exec".into());
            if let Some(sid) = session_id {
                args.push("resume".into());
                args.push(sid.into());
            }
            args.push("--json".into());
            if is_strict_coordinator {
                // Orca-aligned read-only sandbox for Strict Manager Codex; MCP `flock-core` remains active.
                args.push("--sandbox".into());
                args.push("read-only".into());
            } else if auto_approve {
                args.push("--dangerously-bypass-approvals-and-sandbox".into());
            }
            if let Some(m) = clean_model {
                args.push("--model".into());
                args.push(m.into());
            }
            append_reasoning_effort_args(runtime, reasoning_effort, &mut args);
            args.extend(crate::extensions::build_codex_mcp_cli_args(mcp_servers));
            args.push(prompt.into());
        }
        _ => {
            args.push(prompt.into());
        }
    }

    (program, args)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSubagentTask {
    call_id: String,
    name: String,
    goal: String,
    completed: bool,
    failed: bool,
    summary: Option<String>,
}

#[derive(Default, Debug, PartialEq, Eq)]
struct ParsedStructuredLine {
    session_id: Option<String>,
    thinking_text: Option<String>,
    assistant_text: Option<String>,
    tool_activity: Option<String>,
    subagent_task: Option<ParsedSubagentTask>,
    usage_tokens: Option<u64>,
    error_text: Option<String>,
}

fn format_tool_label(raw_name: &str, args: Option<&serde_json::Value>) -> String {
    let clean_raw = raw_name
        .trim_end_matches("ToolCall")
        .trim_end_matches("tool_call")
        .trim();
    let lower = clean_raw.to_ascii_lowercase();
    let display_name = match lower.as_str() {
        "shell" | "bash" | "run_terminal_cmd" | "run_command" | "terminal" => "Shell",
        "read" | "read_file" | "view_file" => "Read",
        "edit" | "edit_file" | "replace_file_content" | "str_replace" => "Edit",
        "write" | "write_file" | "write_to_file" => "Write",
        "grep" | "ripgrep" | "search" | "codebase_search" => "Search",
        "glob" | "ls" | "list_dir" | "find_files" => "List",
        "task" | "agent" | "subagent" => "Task",
        "websearch" | "web_search" | "google_search" => "Web Search",
        "webfetch" | "web_fetch" | "browse" => "Fetch",
        "mcp" => "MCP",
        _ => {
            if clean_raw.is_empty() {
                "Tool"
            } else {
                clean_raw
            }
        }
    };

    let target = args.and_then(|a| {
        for key in [
            "command",
            "cmd",
            "file_path",
            "path",
            "target_file",
            "pattern",
            "glob_pattern",
            "query",
            "url",
            "description",
            "tool_name",
            "name",
        ] {
            if let Some(s) = a.get(key).and_then(|v| v.as_str()) {
                let t = s.trim();
                if !t.is_empty() {
                    return Some(truncate(t, 76));
                }
            }
        }
        None
    });

    match target {
        Some(t) => format!("{display_name}: {t}"),
        None => display_name.to_string(),
    }
}

fn is_subagent_tool_name(raw: &str) -> bool {
    let lower = raw
        .trim_end_matches("ToolCall")
        .trim_end_matches("tool_call")
        .to_ascii_lowercase();
    lower == "task"
        || lower == "agent"
        || lower.contains("subagent")
        || lower == "dispatch_task"
        || lower == "flock_spawn_bot"
}

fn select_cursor_tool_call(
    tc_obj: &serde_json::Map<String, serde_json::Value>,
) -> Option<(&String, &serde_json::Value)> {
    // Prefer keys explicitly ending in `ToolCall` / `tool_call` (e.g. `taskToolCall`, `shellToolCall`)
    // so metadata fields like `hookAdditionalContexts` (alphabetically earlier) are never picked instead.
    tc_obj
        .iter()
        .find(|(k, v)| {
            v.is_object()
                && (k.ends_with("ToolCall")
                    || k.ends_with("tool_call")
                    || v.get("args").is_some()
                    || v.get("result").is_some())
        })
        .or_else(|| {
            tc_obj.iter().find(|(k, v)| {
                v.is_object()
                    && !k.eq_ignore_ascii_case("hookAdditionalContexts")
                    && !k.starts_with("hook")
            })
        })
}

fn extract_content_text(val: &serde_json::Value) -> Option<String> {
    if let Some(s) = val.as_str() {
        let t = s.trim();
        return if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        };
    }
    if let Some(arr) = val.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(s) = item.as_str() {
                if !s.trim().is_empty() {
                    parts.push(s.trim().to_string());
                }
            } else if let Some(obj) = item.as_object() {
                if obj.get("type").and_then(|v| v.as_str()) == Some("text") {
                    if let Some(t) = obj.get("text").and_then(|v| v.as_str()) {
                        if !t.trim().is_empty() {
                            parts.push(t.trim().to_string());
                        }
                    }
                }
            }
        }
        if !parts.is_empty() {
            return Some(parts.join("\n\n"));
        }
    }
    None
}

fn parse_structured_cli_line(line: &str) -> ParsedStructuredLine {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return ParsedStructuredLine::default();
    }

    let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        let clean = strip_ansi_basic(trimmed);
        if clean.trim().is_empty() {
            return ParsedStructuredLine::default();
        }
        return ParsedStructuredLine {
            assistant_text: Some(clean.trim().to_string()),
            ..Default::default()
        };
    };

    let mut out = ParsedStructuredLine::default();

    // Capture session_id / thread_id for multi-turn --resume
    for key in ["session_id", "sessionId", "thread_id", "threadId", "chatId"] {
        if let Some(sid) = val.get(key).and_then(|v| v.as_str()) {
            if !sid.trim().is_empty() {
                out.session_id = Some(sid.trim().to_string());
                break;
            }
        }
    }

    // Capture cumulative token usage for context window indicator
    if let Some(usage) = val
        .get("usage")
        .or_else(|| val.pointer("/message/usage"))
        .or_else(|| val.pointer("/result/usage"))
    {
        let total = usage
            .get("total_tokens")
            .or_else(|| usage.get("totalTokens"))
            .and_then(|v| v.as_u64())
            .unwrap_or_else(|| {
                let inp = usage.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let outp = usage.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let cache_read = usage
                    .get("cache_read_input_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                inp + outp + cache_read
            });
        if total > 0 {
            out.usage_tokens = Some(total);
        }
    }

    let event_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");

    match event_type {
        "error" => {
            if let Some(msg) = val
                .get("message")
                .or_else(|| val.get("error"))
                .and_then(|v| v.as_str())
            {
                out.error_text = Some(msg.to_string());
            }
        }
        "thinking" | "reasoning" => {
            let text = val
                .get("text")
                .or_else(|| val.get("thinking"))
                .or_else(|| val.get("content"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(t) = text {
                out.thinking_text = Some(t.to_string());
            }
        }
        "assistant" => {
            if let Some(msg) = val.get("message") {
                if let Some(content) = msg.get("content") {
                    if let Some(arr) = content.as_array() {
                        let mut thoughts = Vec::new();
                        for item in arr {
                            let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            if item_type == "thinking" || item_type == "reasoning" {
                                if let Some(t) = item
                                    .get("thinking")
                                    .or_else(|| item.get("text"))
                                    .and_then(|v| v.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                {
                                    thoughts.push(t.to_string());
                                }
                            } else if item_type == "tool_use" {
                                if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                                    let input = item.get("input");
                                    out.tool_activity = Some(format_tool_label(name, input));
                                    if is_subagent_tool_name(name) {
                                        let call_id = item
                                            .get("id")
                                            .and_then(|v| v.as_str())
                                            .unwrap_or("task")
                                            .to_string();
                                        let desc = input
                                            .and_then(|i| i.get("description").or_else(|| i.get("name")))
                                            .and_then(|v| v.as_str())
                                            .unwrap_or("Sub-agent Task")
                                            .to_string();
                                        let prompt = input
                                            .and_then(|i| i.get("prompt").or_else(|| i.get("goal")))
                                            .and_then(|v| v.as_str())
                                            .unwrap_or(&desc)
                                            .to_string();
                                        out.subagent_task = Some(ParsedSubagentTask {
                                            call_id,
                                            name: desc,
                                            goal: prompt,
                                            completed: false,
                                            failed: false,
                                            summary: None,
                                        });
                                    }
                                }
                            }
                        }
                        if !thoughts.is_empty() {
                            out.thinking_text = Some(thoughts.join("\n"));
                        }
                    }
                    out.assistant_text = extract_content_text(content);
                }
            } else if let Some(text) = val
                .get("text")
                .or_else(|| val.get("content"))
                .and_then(extract_content_text)
            {
                out.assistant_text = Some(text);
            }
        }
        "tool_call" | "tool_use" => {
            let subtype = val.get("subtype").and_then(|v| v.as_str()).unwrap_or("");
            let is_completed = subtype.eq_ignore_ascii_case("completed");
            let call_id = val
                .get("call_id")
                .or_else(|| val.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("call")
                .to_string();

            // Cursor CLI wraps tool details under `tool_call: { <toolName>ToolCall: { args, result } }`
            // alongside metadata keys such as `hookAdditionalContexts`.
            if let Some(tc_obj) = val.get("tool_call").and_then(|v| v.as_object()) {
                if let Some((tc_key, tc_val)) = select_cursor_tool_call(tc_obj) {
                    let args = tc_val.get("args");
                    if !is_completed {
                        out.tool_activity = Some(format_tool_label(tc_key, args));
                    }
                    if is_subagent_tool_name(tc_key) {
                        let desc = args
                            .and_then(|a| {
                                a.get("description")
                                    .or_else(|| a.get("name"))
                                    .or_else(|| a.get("subagent_type"))
                            })
                            .and_then(|v| v.as_str())
                            .unwrap_or("Sub-agent Task")
                            .to_string();
                        let prompt = args
                            .and_then(|a| a.get("prompt").or_else(|| a.get("goal")))
                            .and_then(|v| v.as_str())
                            .unwrap_or(&desc)
                            .to_string();
                        let result_obj = tc_val.get("result");
                        let failed = result_obj
                            .and_then(|r| r.get("rejected").or_else(|| r.get("error")))
                            .is_some();
                        let summary = result_obj.and_then(|r| {
                            r.get("success")
                                .and_then(|s| s.get("output").or_else(|| s.get("summary")).or_else(|| s.get("result")))
                                .or_else(|| r.get("error"))
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string())
                        });
                        out.subagent_task = Some(ParsedSubagentTask {
                            call_id,
                            name: desc,
                            goal: prompt,
                            completed: is_completed,
                            failed,
                            summary,
                        });
                    }
                }
            } else if !is_completed {
                let name = val
                    .get("name")
                    .or_else(|| val.get("tool_name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Tool");
                let args = val.get("input").or_else(|| val.get("args"));
                out.tool_activity = Some(format_tool_label(name, args));
                if is_subagent_tool_name(name) {
                    let desc = args
                        .and_then(|a| a.get("description").or_else(|| a.get("name")))
                        .and_then(|v| v.as_str())
                        .unwrap_or("Sub-agent Task")
                        .to_string();
                    let prompt = args
                        .and_then(|a| a.get("prompt").or_else(|| a.get("goal")))
                        .and_then(|v| v.as_str())
                        .unwrap_or(&desc)
                        .to_string();
                    out.subagent_task = Some(ParsedSubagentTask {
                        call_id,
                        name: desc,
                        goal: prompt,
                        completed: false,
                        failed: false,
                        summary: None,
                    });
                }
            }
        }
        "result" => {
            if val.get("is_error").and_then(|v| v.as_bool()) == Some(true) {
                if let Some(res) = val.get("result").and_then(|v| v.as_str()) {
                    out.error_text = Some(res.to_string());
                }
            } else if let Some(res) = val.get("result").and_then(extract_content_text) {
                out.assistant_text = Some(res);
            }
        }
        "item.completed" | "item.created" => {
            if let Some(item) = val.get("item") {
                let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if item_type == "agent_message" || item_type == "message" {
                    out.assistant_text = item
                        .get("text")
                        .or_else(|| item.get("content"))
                        .and_then(extract_content_text);
                } else if item_type == "reasoning" || item_type == "thinking" {
                    out.thinking_text = item
                        .get("text")
                        .or_else(|| item.get("summary"))
                        .and_then(extract_content_text);
                } else if item_type == "command_execution" {
                    if let Some(cmd) = item.get("command").and_then(|v| v.as_str()) {
                        out.tool_activity = Some(format!("Shell: {}", truncate(cmd, 76)));
                    }
                } else if item_type == "file_change" {
                    if let Some(path) = item.get("path").and_then(|v| v.as_str()) {
                        out.tool_activity = Some(format!("Edit: {}", truncate(path, 76)));
                    }
                }
            }
        }
        _ => {}
    }

    out
}

fn resolve_runtime_binary_and_args(
    runtime: &AgentRuntime,
    model: Option<&str>,
    custom: Option<&str>,
    sandbox_mode: SandboxMode,
    reasoning_effort: crate::protocol::ReasoningEffort,
) -> (String, Vec<String>) {
    if let Some(c) = custom.filter(|s| !s.trim().is_empty()) {
        let mut parts = c.split_whitespace();
        let prog = parts.next().unwrap_or("").to_string();
        let mut args: Vec<String> = parts.map(String::from).collect();
        if !matches!(runtime, AgentRuntime::Shell | AgentRuntime::Simulated) {
            if let Some(m) = model
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
            {
                if !args.iter().any(|a| a == "--model" || a == "-m") {
                    args.push("--model".into());
                    args.push(m.into());
                }
            }
        }
        return (prog, args);
    }

    if *runtime == AgentRuntime::Shell {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "bash".into());
        let prog = crate::runtimes::find_binary(&shell)
            .map(|p| p.display().to_string())
            .unwrap_or(shell);
        return (prog, vec![]);
    }
    if *runtime == AgentRuntime::Simulated {
        return (String::new(), vec![]);
    }

    let candidates: &[&str] = match runtime {
        AgentRuntime::Antigravity => &["agy"],
        AgentRuntime::CodeBuddy => &["codebuddy", "cbc", "codebuddy-code"],
        AgentRuntime::CursorCli => &["cursor-agent", "agent"],
        AgentRuntime::ClaudeCode => &["claude"],
        AgentRuntime::Codex => &["codex"],
        AgentRuntime::GeminiCli => &["gemini"],
        AgentRuntime::OpenCode => &["opencode"],
        AgentRuntime::Aider => &["aider"],
        AgentRuntime::Shell | AgentRuntime::Simulated => &[],
    };

    let mut prog = candidates.first().copied().unwrap_or("").to_string();
    for bin in candidates {
        if let Some(path) = crate::runtimes::find_binary(bin) {
            prog = path.display().to_string();
            break;
        }
    }

    let mut args = Vec::new();
    // Mirror Orca's YOLO_TUI_AGENT_ARGS permission flags when AutoApprove is enabled
    if sandbox_mode == SandboxMode::AutoApprove {
        match runtime {
            AgentRuntime::ClaudeCode | AgentRuntime::CodeBuddy | AgentRuntime::Antigravity => {
                args.push("--dangerously-skip-permissions".into());
            }
            AgentRuntime::Codex => {
                args.push("--dangerously-bypass-approvals-and-sandbox".into());
            }
            AgentRuntime::CursorCli => {
                args.push("--force".into());
            }
            AgentRuntime::GeminiCli => {
                args.push("--yolo".into());
            }
            AgentRuntime::Aider => {
                args.push("--yes-always".into());
            }
            AgentRuntime::OpenCode | AgentRuntime::Shell | AgentRuntime::Simulated => {}
        }
    }

    if let Some(m) = model
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
    {
        args.push("--model".into());
        args.push(m.into());
    }

    append_reasoning_effort_args(runtime, reasoning_effort, &mut args);

    (prog, args)
}

#[allow(dead_code)]
fn resolve_runtime_command(
    runtime: &AgentRuntime,
    model: Option<&str>,
    custom: Option<&str>,
) -> String {
    let (prog, args) = resolve_runtime_binary_and_args(
        runtime,
        model,
        custom,
        SandboxMode::AutoApprove,
        crate::protocol::ReasoningEffort::Auto,
    );
    if args.is_empty() {
        prog
    } else {
        format!("{prog} {}", args.join(" "))
    }
}

fn truncate(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn strip_ansi_basic(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if matches!(chars.peek(), Some('[')) {
                chars.next();
                for next in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
            }
        } else if !c.is_control() || c == '\n' {
            out.push(c);
        }
    }
    out
}

/// Strips trailing follow-up / retry suffixes (`-fresh`, `-retry`, `-followup`, `-follow-up`,
/// `-<digits>`) and ellipsis (`…`, `...`) from a Bot name stem.
pub fn strip_follow_up_suffixes(name: &str) -> &str {
    let mut s = name.trim();
    loop {
        let trimmed = s
            .trim_end_matches('…')
            .trim_end_matches("...")
            .trim();
        if trimmed.len() != s.len() {
            s = trimmed;
            continue;
        }
        if let Some(idx) = s.rfind('-') {
            let suffix = &s[idx + 1..];
            let lower = suffix.to_ascii_lowercase();
            let is_numeric = !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit());
            if is_numeric
                || matches!(lower.as_str(), "fresh" | "retry" | "followup" | "up")
            {
                if lower == "up" {
                    let prefix = &s[..idx];
                    if prefix.to_ascii_lowercase().ends_with("-follow") {
                        s = &prefix[..prefix.len() - "-follow".len()];
                        continue;
                    }
                } else {
                    s = &s[..idx];
                    continue;
                }
            }
        }
        break;
    }
    s.trim()
}

/// Returns true when `name` looks like an auto-generated hex / UUID / truncated-hex identifier
/// (including 6+ hex chars such as 7-char `b3209c1-fresh-2` or `6a27b0e…-fresh`, solving Row 46).
pub fn is_auto_generated_bot_name(name: &str) -> bool {
    let mut stem = strip_follow_up_suffixes(name);
    for prefix in ["bot-", "worker-", "task-"] {
        if stem.len() > prefix.len() && stem[..prefix.len()].eq_ignore_ascii_case(prefix) {
            stem = &stem[prefix.len()..];
            break;
        }
    }
    stem = stem.trim_end_matches('…').trim_end_matches("...").trim();
    if stem.is_empty() {
        return true;
    }
    let hex_count = stem.chars().filter(|c| c.is_ascii_hexdigit()).count();
    let all_hex_or_dash = stem.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    all_hex_or_dash && hex_count >= 6
}

fn derive_readable_name_from_goal(goal: &str) -> String {
    let first_line = goal
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .trim_start_matches(['#', '-', '*', '>', '`', ' '])
        .trim();
    if first_line.is_empty() {
        return "Follow-up Bot".to_string();
    }
    truncate(first_line, 36)
}

/// Computes a human-readable follow-up Bot name, never inheriting hex/ellipsis auto-IDs.
#[allow(dead_code)]
pub fn follow_up_bot_name(previous_name: &str, goal: &str) -> String {
    if is_auto_generated_bot_name(previous_name) {
        return derive_readable_name_from_goal(goal);
    }
    let base = strip_follow_up_suffixes(previous_name);
    if base.is_empty() {
        derive_readable_name_from_goal(goal)
    } else {
        format!("{base}-fresh")
    }
}

fn normalize_requested_bot_name(raw_name: &str, goal: &str) -> String {
    if is_auto_generated_bot_name(raw_name) && !goal.trim().is_empty() {
        derive_readable_name_from_goal(goal)
    } else {
        raw_name.trim().to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn enforces_max_concurrency_and_wakes_queued_dependency_with_handoff() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::with_max_concurrency(store, 17420, 1);

        let bot_a = mgr
            .create_bot(CreateBotRequest {
                name: Some("Backend-Bot".into()),
                goal: "Build REST API".into(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some("/tmp".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();
        assert_eq!(bot_a.status, BotStatus::Thinking);

        // Second bot depends on bot_a AND exceeds max_concurrency=1 -> must start Queued
        let bot_b = mgr
            .create_bot(CreateBotRequest {
                name: Some("Frontend-Bot".into()),
                goal: "Wire UI to REST API".into(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: Some(bot_a.id.clone()),
                depends_on: vec![bot_a.id.clone()],
                repo_path: Some("/tmp".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();
        assert_eq!(bot_b.status, BotStatus::Queued);

        // Wait for bot_a to complete (~1.2s) and automatically wake bot_b with handoff context
        tokio::time::sleep(std::time::Duration::from_millis(1600)).await;
        let a_after = mgr.get_bot(&bot_a.id).await.unwrap();
        let b_after = mgr.get_bot(&bot_b.id).await.unwrap();
        assert_eq!(a_after.status, BotStatus::Done);
        assert_ne!(b_after.status, BotStatus::Queued);
        assert!(
            b_after.steps.iter().any(|s| s.kind == "handoff" && s.text.contains("Backend-Bot")),
            "Expected upstream handoff context in Frontend-Bot steps"
        );

        // Bot-to-Bot direct message (parks if Bot-B is busy, then delivers when settled)
        mgr.message_bot(Some(&bot_a.id), &bot_b.id, "Endpoint ready at /api/v1".into())
            .await
            .unwrap();
        let mut delivered = false;
        for _ in 0..80 {
            let b_msg = mgr.get_bot(&bot_b.id).await.unwrap();
            if b_msg.steps.iter().any(|s| {
                s.kind == "handoff"
                    && s.text.contains("Backend-Bot")
                    && s.text.contains("Endpoint ready at /api/v1")
            }) {
                delivered = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
        assert!(
            delivered,
            "Expected Frontend-Bot to receive Backend-Bot direct handoff mail"
        );
    }

    #[tokio::test]
    async fn rejects_missing_or_blank_bot_name() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::new(store, 17420);

        let err_none = mgr
            .create_bot(CreateBotRequest {
                name: None,
                goal: "Do work".into(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some("/tmp".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap_err();
        assert_eq!(err_none, "Bot name is required");

        let err_blank = mgr
            .create_bot(CreateBotRequest {
                name: Some("   ".into()),
                goal: "Do work".into(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some("/tmp".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap_err();
        assert_eq!(err_blank, "Bot name is required");
    }

    #[tokio::test]
    async fn creates_idle_bot_when_goal_is_empty() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::new(store, 17420);

        let bot = mgr
            .create_bot(CreateBotRequest {
                name: Some("checkout-ui".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some("/tmp".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();
        assert_eq!(bot.name, "checkout-ui");
        assert_eq!(bot.status, BotStatus::Idle);
        assert!(bot.steps.is_empty());

        let updated = mgr
            .update_bot_model(&bot.id, Some("claude-opus-4-6".into()))
            .await
            .unwrap();
        assert_eq!(updated.model.as_deref(), Some("claude-opus-4-6"));
    }

    #[test]
    fn resolve_runtime_command_appends_model_flag() {
        let cmd = resolve_runtime_command(
            &AgentRuntime::ClaudeCode,
            Some("claude-sonnet-4-6"),
            None,
        );
        assert!(cmd.ends_with("--model claude-sonnet-4-6"), "got: {cmd}");

        // "default" omits --model
        let cmd_default =
            resolve_runtime_command(&AgentRuntime::Codex, Some("default"), None);
        assert!(!cmd_default.contains("--model"), "got: {cmd_default}");

        // Shell runtime never appends --model
        let cmd_shell =
            resolve_runtime_command(&AgentRuntime::Shell, Some("gpt-5"), None);
        assert!(!cmd_shell.contains("--model"), "got: {cmd_shell}");
    }

    #[tokio::test]
    async fn worker_completion_automatically_reports_result_to_parent_bot() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::new(store, 17420);

        let lead = mgr
            .create_bot(CreateBotRequest {
                name: Some("lead-architect".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: Some("claude-opus-4-6".into()),
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some("/tmp".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        let worker = mgr
            .create_bot(CreateBotRequest {
                name: Some("worker-tests".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: Some("gpt-5.2-codex".into()),
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: Some(lead.id.clone()),
                depends_on: vec![],
                repo_path: Some("/tmp".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        mgr.push_step(
            &worker.id,
            "bot",
            "Added 12 unit tests covering OAuth refresh flow.".into(),
            Some(BotStatus::Done),
            Some("All 12 tests passing".into()),
        )
        .await;

        // Wait briefly for the spawned get_diff + notify_parent_on_done task
        let mut handoff_found = false;
        for _ in 0..30 {
            if let Some(parent_state) = mgr.get_bot(&lead.id).await {
                if let Some(step) = parent_state
                    .steps
                    .iter()
                    .find(|s| s.kind == "handoff" && s.text.contains("worker-tests"))
                {
                    assert!(step.text.contains("[WORKER_DONE (succeeded) FROM worker-tests"));
                    assert!(step.text.contains("gpt-5.2-codex"));
                    assert!(step.text.contains("All 12 tests passing"));
                    assert!(step.text.contains("flock_get_bot_diff"));
                    handoff_found = true;
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        assert!(
            handoff_found,
            "Expected parent Lead Bot to receive automatic handoff report from finished Worker Bot"
        );
    }

    #[tokio::test]
    async fn rewind_to_checkpoint_restores_worktree_and_truncates_steps() {
        let tmp = std::env::temp_dir().join(format!("flock-rewind-mgr-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&tmp)
            .args(["init", "-b", "main"])
            .status()
            .unwrap()
            .success());
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&tmp)
            .args(["config", "user.email", "test@flock.dev"])
            .status()
            .unwrap()
            .success());
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&tmp)
            .args(["config", "user.name", "Flock Test"])
            .status()
            .unwrap()
            .success());
        std::fs::write(tmp.join("index.ts"), "export const v = 1;\n").unwrap();
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&tmp)
            .args(["add", "."])
            .status()
            .unwrap()
            .success());
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&tmp)
            .args(["commit", "-m", "init"])
            .status()
            .unwrap()
            .success());

        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::new(store, 17420);

        let bot = mgr
            .create_bot(CreateBotRequest {
                name: Some("rewind-bot".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(tmp.to_string_lossy().to_string()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        let workdir = PathBuf::from(&bot.workdir);
        mgr.send_message(&bot.id, "Refactor index.ts".into())
            .await
            .unwrap();

        let after_msg = mgr.get_bot(&bot.id).await.unwrap();
        assert_eq!(after_msg.checkpoints.len(), 1);
        let ckpt_id = after_msg.checkpoints[0].id.clone();

        // Simulate agent editing index.ts and creating an extra file
        std::fs::write(workdir.join("index.ts"), "export const v = 999;\n").unwrap();
        std::fs::write(workdir.join("temp.ts"), "bad\n").unwrap();

        let rewound = mgr.rewind_to_checkpoint(&bot.id, &ckpt_id).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(workdir.join("index.ts")).unwrap(),
            "export const v = 1;\n"
        );
        assert!(!workdir.join("temp.ts").exists());
        assert!(rewound.checkpoints.is_empty());
        assert!(rewound
            .steps
            .iter()
            .any(|s| s.kind == "system" && s.text.contains("Rewound workspace")));

        let _ = mgr.remove_bot(&bot.id).await;
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn structured_cli_invocation_and_stream_json_parsing() {
        let (_, args_t1) = build_structured_cli_invocation(
            &AgentRuntime::CursorCli,
            Some("claude-4.6-sonnet"),
            None,
            SandboxMode::Standard,
            crate::protocol::ReasoningEffort::Auto,
            CoordinatorMode::Direct,
            None,
            None,
            &[],
            "Explain main.rs",
        );
        assert!(args_t1.contains(&"-p".to_string()));
        assert!(args_t1.contains(&"stream-json".to_string()));
        assert!(args_t1.contains(&"--model".to_string()));
        assert!(args_t1.contains(&"claude-4.6-sonnet".to_string()));
        assert!(!args_t1.contains(&"--resume".to_string()));
        assert!(!args_t1.contains(&"--force".to_string()));

        let (_, args_t2) = build_structured_cli_invocation(
            &AgentRuntime::CursorCli,
            None,
            Some("sess-abc-123"),
            SandboxMode::AutoApprove,
            crate::protocol::ReasoningEffort::High,
            CoordinatorMode::Direct,
            None,
            None,
            &[],
            "Now add unit tests",
        );
        assert!(args_t2.contains(&"--resume".to_string()));
        assert!(args_t2.contains(&"sess-abc-123".to_string()));
        assert!(args_t2.contains(&"--force".to_string()));
        assert!(!args_t2.contains(&"--effort".to_string()));

        // Claude Code in Strict Manager mode receives --mcp-config + --effort + --append-system-prompt + --disallowedTools
        let sample_mcp = vec![crate::extensions::builtin_flock_mcp(17420)];
        let (_, claude_args) = build_structured_cli_invocation(
            &AgentRuntime::ClaudeCode,
            None,
            None,
            SandboxMode::AutoApprove,
            crate::protocol::ReasoningEffort::High,
            CoordinatorMode::Strict,
            Some("Pure Manager System Prompt"),
            Some("/tmp/wt/.flock/mcp.json"),
            &sample_mcp,
            "Audit repo",
        );
        assert!(claude_args.contains(&"--mcp-config".to_string()));
        assert!(claude_args.contains(&"/tmp/wt/.flock/mcp.json".to_string()));
        assert!(claude_args.contains(&"--effort".to_string()));
        assert!(claude_args.contains(&"high".to_string()));
        assert!(claude_args.contains(&"--append-system-prompt".to_string()));
        assert!(claude_args.contains(&"Pure Manager System Prompt".to_string()));
        assert!(claude_args.contains(&"--disallowedTools".to_string()));
        assert!(claude_args.contains(&"Edit,Write,MultiEdit,NotebookEdit,Task,Agent".to_string()));

        // Codex in Strict Manager mode uses --sandbox read-only + flock-core MCP (no full bypass)
        let (_, codex_args) = build_structured_cli_invocation(
            &AgentRuntime::Codex,
            None,
            None,
            SandboxMode::AutoApprove,
            crate::protocol::ReasoningEffort::Max,
            CoordinatorMode::Strict,
            None,
            None,
            &sample_mcp,
            "Audit repo",
        );
        assert!(codex_args
            .iter()
            .any(|a| a.contains("mcp_servers.flock-core.url=\"http://127.0.0.1:17420/mcp\"")));
        assert!(codex_args
            .iter()
            .any(|a| a == "model_reasoning_effort=\"xhigh\""));
        assert!(codex_args.contains(&"--sandbox".to_string()));
        assert!(codex_args.contains(&"read-only".to_string()));
        assert!(!codex_args.contains(&"--dangerously-bypass-approvals-and-sandbox".to_string()));

        let parsed = parse_structured_cli_line(
            r#"{"type":"assistant","session_id":"sess-abc-123","message":{"content":[{"type":"text","text":"Hello from Cursor CLI"}]}}"#,
        );
        assert_eq!(parsed.session_id.as_deref(), Some("sess-abc-123"));
        assert_eq!(
            parsed.assistant_text.as_deref(),
            Some("Hello from Cursor CLI")
        );

        let parsed_codex = parse_structured_cli_line(
            r#"{"type":"item.completed","thread_id":"th-99","item":{"type":"agent_message","text":"Done!"}}"#,
        );
        assert_eq!(parsed_codex.session_id.as_deref(), Some("th-99"));
        assert_eq!(parsed_codex.assistant_text.as_deref(), Some("Done!"));

        let parsed_think = parse_structured_cli_line(
            r#"{"type":"thinking","text":"Inspecting project files first"}"#,
        );
        assert_eq!(
            parsed_think.thinking_text.as_deref(),
            Some("Inspecting project files first")
        );

        let parsed_shell = parse_structured_cli_line(
            r#"{"type":"tool_call","subtype":"started","call_id":"c1","tool_call":{"shellToolCall":{"args":{"command":"cargo test"}}}}"#,
        );
        assert_eq!(
            parsed_shell.tool_activity.as_deref(),
            Some("Shell: cargo test")
        );

        let parsed_subagent = parse_structured_cli_line(
            r#"{"type":"tool_call","subtype":"started","call_id":"t1","tool_call":{"hookAdditionalContexts":[{"source":"hook"}],"taskToolCall":{"args":{"description":"Check env","prompt":"Inspect node & npm"}}}}"#,
        );
        assert_eq!(
            parsed_subagent.tool_activity.as_deref(),
            Some("Task: Check env")
        );
        let sub = parsed_subagent.subagent_task.expect("expected subagent task");
        assert_eq!(sub.name, "Check env");
        assert!(!sub.completed);

        assert!(supports_structured_headless(&AgentRuntime::CodeBuddy, None));
        let (_, cb_args) = build_structured_cli_invocation(
            &AgentRuntime::CodeBuddy,
            Some("deepseek-v4-pro"),
            Some("cb-sess-9"),
            SandboxMode::AutoApprove,
            crate::protocol::ReasoningEffort::Auto,
            CoordinatorMode::Strict,
            Some("CodeBuddy Manager Prompt"),
            Some("/tmp/wt/.flock/mcp.json"),
            &sample_mcp,
            "Audit repo",
        );
        assert!(cb_args.contains(&"--mcp-config".to_string()));
        assert!(cb_args.contains(&"--disallowedTools".to_string()));
        assert!(cb_args.contains(&"--append-system-prompt".to_string()));
        assert!(cb_args.contains(&"-p".to_string()));
        assert!(cb_args.contains(&"stream-json".to_string()));
        assert!(cb_args.contains(&"--dangerously-skip-permissions".to_string()));
        assert!(cb_args.contains(&"--model".to_string()));
        assert!(cb_args.contains(&"deepseek-v4-pro".to_string()));
        assert!(cb_args.contains(&"--resume".to_string()));
        assert!(cb_args.contains(&"cb-sess-9".to_string()));
    }

    #[tokio::test]
    async fn orchestration_worker_done_fences_duplicates_and_coalesces_busy_parent_burst() {
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::with_max_concurrency(storage, 17420, 4);

        let lead = manager
            .create_bot(CreateBotRequest {
                name: Some("Lead-Coordinator".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: None,
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        let worker_a = manager
            .create_bot(CreateBotRequest {
                name: Some("Worker-API".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: Some(lead.id.clone()),
                depends_on: vec![],
                repo_path: None,
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        let worker_b = manager
            .create_bot(CreateBotRequest {
                name: Some("Worker-UI".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: Some(lead.id.clone()),
                depends_on: vec![],
                repo_path: None,
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        // Mark Lead as busy so incoming worker_done reports park in SQLite
        {
            let mut map = manager.bots.write().await;
            map.get_mut(&lead.id).unwrap().state.status = BotStatus::Coding;
        }

        // Worker A reports explicit worker_done (omitting to_bot_id -> defaults to parent Lead)
        let msg_a = manager
            .send_orchestration_message(OrchestrationSendRequest {
                to_bot_id: None,
                from_bot_id: Some(worker_a.id.clone()),
                kind: Some("worker_done".into()),
                outcome: Some("succeeded".into()),
                subject: Some("API endpoints implemented".into()),
                body: "Added /api/health and unit tests. All green.".into(),
                dispatch_id: None,
                reply_to_id: None,
                files_modified: vec!["src/api.rs".into()],
                report_path: None,
            })
            .await
            .unwrap();
        assert_eq!(msg_a.to_bot_id, lead.id);
        assert_eq!(msg_a.status, "pending");

        // Duplicate worker_done for same active dispatch must be fenced
        let dup = manager
            .send_orchestration_message(OrchestrationSendRequest {
                to_bot_id: None,
                from_bot_id: Some(worker_a.id.clone()),
                kind: Some("worker_done".into()),
                outcome: Some("succeeded".into()),
                subject: Some("Duplicate".into()),
                body: "Should be rejected".into(),
                dispatch_id: None,
                reply_to_id: None,
                files_modified: vec![],
                report_path: None,
            })
            .await;
        assert!(dup.is_err(), "Expected duplicate worker_done to be fenced");

        // Worker B settles with a failure fallback -> parks alongside Worker A in Lead's inbox
        manager
            .settle_worker_turn_end(&worker_b.id, false, Some("tsc failed".into()))
            .await;

        let pending = manager.list_inbox(&lead.id, true, 20).await.unwrap();
        assert_eq!(pending.len(), 2, "Both reports should park while Lead is busy");

        // Lead settles -> drains both pending messages in ONE coalesced Mail Card
        {
            let mut map = manager.bots.write().await;
            map.get_mut(&lead.id).unwrap().state.status = BotStatus::Done;
        }
        manager.drain_mailbox_if_settled(&lead.id).await;

        let remaining = manager.list_inbox(&lead.id, true, 20).await.unwrap();
        assert!(remaining.is_empty(), "Pending inbox should be drained");

        let lead_after = manager.get_bot(&lead.id).await.unwrap();
        let handoff_steps: Vec<_> = lead_after
            .steps
            .iter()
            .filter(|s| s.kind == "handoff")
            .collect();
        assert_eq!(
            handoff_steps.len(),
            1,
            "Burst of 2 worker reports must coalesce into 1 coordinator wake card"
        );
        assert!(handoff_steps[0].text.contains("2 updates coalesced"));
        assert!(handoff_steps[0].text.contains("API endpoints implemented"));
        assert!(handoff_steps[0].text.contains("WORKER_DONE (failed)"));
    }

    #[tokio::test]
    async fn orchestration_question_and_reply_wakes_worker() {
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::with_max_concurrency(storage, 17420, 4);

        let lead = manager
            .create_bot(CreateBotRequest {
                name: Some("Lead-Bot".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: None,
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        let worker = manager
            .create_bot(CreateBotRequest {
                name: Some("Worker-DB".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: Some(lead.id.clone()),
                depends_on: vec![],
                repo_path: None,
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        // Worker asks parent a question
        let q = manager
            .send_orchestration_message(OrchestrationSendRequest {
                to_bot_id: None,
                from_bot_id: Some(worker.id.clone()),
                kind: Some("question".into()),
                outcome: None,
                subject: Some("Migration strategy".into()),
                body: "Should we add an index on created_at?".into(),
                dispatch_id: None,
                reply_to_id: None,
                files_modified: vec![],
                report_path: None,
            })
            .await
            .unwrap();

        // Parent replies by message ID -> automatically routes back to Worker
        let reply = manager
            .reply_orchestration_message(OrchestrationReplyRequest {
                reply_to_id: q.id.clone(),
                from_bot_id: Some(lead.id.clone()),
                body: "Yes, add a composite index on (to_bot_id, status, created_at).".into(),
            })
            .await
            .unwrap();
        assert_eq!(reply.to_bot_id, worker.id);
        assert_eq!(reply.kind, "reply");
        assert_eq!(reply.reply_to_id.as_deref(), Some(q.id.as_str()));

        // Wait for burst-coalesce wake timer (120ms) to deliver reply to Worker
        tokio::time::sleep(std::time::Duration::from_millis(260)).await;
        let worker_after = manager.get_bot(&worker.id).await.unwrap();
        assert!(
            worker_after
                .steps
                .iter()
                .any(|s| s.kind == "handoff" && s.text.contains("composite index")),
            "Expected worker to receive coordinator reply wake card"
        );
    }

    #[tokio::test]
    async fn queue_steer_streaming_draft_and_compact_lifecycle() {
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::with_max_concurrency(storage, 17420, 4);

        let bot = manager
            .create_bot(CreateBotRequest {
                name: Some("Coder".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: Some("claude-sonnet-4-6".into()),
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: None,
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();
        assert_eq!(bot.context_window, 200_000);

        // Simulate active turn + live streaming draft + token usage
        {
            let mut map = manager.bots.write().await;
            map.get_mut(&bot.id).unwrap().state.status = BotStatus::Coding;
        }
        manager
            .update_stream_draft(
                &bot.id,
                Some("Inspecting auth middleware…".into()),
                Some("Here is the fix:".into()),
                Some(24_500),
            )
            .await;

        let snap = manager.get_bot(&bot.id).await.unwrap();
        assert_eq!(
            snap.streaming_thought.as_deref(),
            Some("Inspecting auth middleware…")
        );
        assert_eq!(snap.streaming_reply.as_deref(), Some("Here is the fix:"));
        assert_eq!(snap.context_tokens, 24_500);

        // Sending while active queues FIFO instead of competing
        manager
            .send_message(&bot.id, "Follow-up task 1".into())
            .await
            .unwrap();
        manager
            .send_message(&bot.id, "Follow-up task 2".into())
            .await
            .unwrap();
        let queued = manager.get_bot(&bot.id).await.unwrap();
        let queued_texts: Vec<&str> = queued.queued_prompts.iter().map(|q| q.text.as_str()).collect();
        assert_eq!(queued_texts, vec!["Follow-up task 1", "Follow-up task 2"]);

        // Edit first queued item in-place
        let first_id = queued.queued_prompts[0].id.clone();
        let second_id = queued.queued_prompts[1].id.clone();
        let edited = manager
            .update_queued_prompt(&bot.id, &first_id, "Follow-up task 1 (edited)".into())
            .await
            .unwrap();
        assert_eq!(edited.queued_prompts[0].text, "Follow-up task 1 (edited)");

        // Remove second queued item individually
        let after_rm = manager
            .remove_queued_prompt(&bot.id, &second_id)
            .await
            .unwrap();
        assert_eq!(after_rm.queued_prompts.len(), 1);

        // Send remaining queued item immediately (interrupt & steer)
        let sent_now = manager
            .send_queued_prompt_now(&bot.id, &first_id)
            .await
            .unwrap();
        assert!(sent_now.queued_prompts.is_empty());
        assert!(sent_now
            .steps
            .iter()
            .any(|s| s.kind == "user" && s.text.contains("Follow-up task 1 (edited)")));

        // Clear queue still works cleanly
        let cleared = manager.clear_queued_prompts(&bot.id).await.unwrap();
        assert!(cleared.queued_prompts.is_empty());

        // Steer interrupts active turn immediately
        manager
            .steer_bot(&bot.id, "Switch to OAuth2 PKCE".into())
            .await
            .unwrap();
        let steered = manager.get_bot(&bot.id).await.unwrap();
        assert!(steered
            .steps
            .iter()
            .any(|s| s.kind == "user" && s.text.contains("[Steer] Switch to OAuth2 PKCE")));

        // Compact resets context_tokens and logs system step
        {
            let mut map = manager.bots.write().await;
            map.get_mut(&bot.id).unwrap().state.status = BotStatus::Done;
        }
        let compacted = manager.compact_bot(&bot.id).await.unwrap();
        assert_eq!(compacted.context_tokens, 0);
        assert!(compacted
            .steps
            .iter()
            .any(|s| s.kind == "system" && s.text.contains("Compacted context")));
    }

    #[tokio::test]
    async fn lead_coordinator_mode_defaults_and_preamble_switch() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::new(store, 17420);

        // Top-level Lead Bot defaults to Orca-style Strict Manager
        let lead = manager
            .create_bot(CreateBotRequest {
                name: Some("Lead-Arch".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(".".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();
        assert_eq!(lead.coordinator_mode, CoordinatorMode::Strict);

        // Dispatched Worker Bot defaults to Direct
        let worker = manager
            .create_bot(CreateBotRequest {
                name: Some("Worker-1".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: Some(lead.id.clone()),
                depends_on: vec![],
                repo_path: Some(".".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();
        assert_eq!(worker.coordinator_mode, CoordinatorMode::Direct);

        // Preamble & per-turn reminder helpers reflect mode cleanly
        let first_preamble = build_lead_coordinator_preamble(
            &lead.id,
            &lead.name,
            CoordinatorMode::CoordinatorFirst,
            17420,
            "Build OAuth login",
        );
        assert!(first_preamble.contains("DELEGATION POLICY"));
        assert!(first_preamble.contains("flock_spawn_bot"));
        assert!(first_preamble.contains("Build OAuth login"));

        let strict_preamble = build_lead_coordinator_preamble(
            &lead.id,
            &lead.name,
            CoordinatorMode::Strict,
            17420,
            "Build OAuth login",
        );
        assert!(strict_preamble.contains("Pure Manager / Coordinator Bot"));
        assert!(strict_preamble.contains("NEVER edit"));

        let reminder = build_lead_turn_reminder(
            &lead.id,
            CoordinatorMode::Strict,
            17420,
            "Fix failing tests",
        );
        assert!(reminder.contains("FLOCK STRICT MANAGER"));
        assert!(reminder.contains("flock_spawn_bot"));
        assert!(reminder.contains("Fix failing tests"));

        let direct_preamble = build_lead_coordinator_preamble(
            &lead.id,
            &lead.name,
            CoordinatorMode::Direct,
            17420,
            "Build OAuth login",
        );
        assert_eq!(direct_preamble, "Build OAuth login");

        // Switching mode updates state and resets lead_preamble_injected
        let updated = manager
            .update_bot_coordinator_mode(&lead.id, CoordinatorMode::CoordinatorFirst)
            .await
            .unwrap();
        assert_eq!(updated.coordinator_mode, CoordinatorMode::CoordinatorFirst);
    }

    #[tokio::test]
    async fn child_inherits_parent_runtime_and_redispatch_cancels_previous_task() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::new(store, 17420);

        let lead = manager
            .create_bot(CreateBotRequest {
                name: Some("Lead-CodeBuddy".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::CodeBuddy),
                model: Some("deepseek-v4".into()),
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: Some(SandboxMode::AutoApprove),
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(".".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        // Dispatch child WITHOUT runtime/model/sandbox -> must inherit CodeBuddy + deepseek-v4 + AutoApprove
        let child1 = manager
            .create_bot(CreateBotRequest {
                name: Some("Audit-Worker".into()),
                goal: String::new(),
                runtime: None,
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: Some(lead.id.clone()),
                depends_on: vec![],
                repo_path: None,
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();
        assert_eq!(child1.runtime, AgentRuntime::CodeBuddy);
        assert_eq!(child1.model.as_deref(), Some("deepseek-v4"));
        assert_eq!(child1.sandbox_mode, SandboxMode::AutoApprove);

        // Mark child1 active, then re-dispatch same task name under the same parent
        {
            let mut map = manager.bots.write().await;
            map.get_mut(&child1.id).unwrap().state.status = BotStatus::Coding;
        }
        let child2 = manager
            .create_bot(CreateBotRequest {
                name: Some("audit-worker".into()),
                goal: String::new(),
                runtime: None,
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: Some(lead.id.clone()),
                depends_on: vec![],
                repo_path: None,
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();
        assert_eq!(child2.runtime, AgentRuntime::CodeBuddy);

        let old = manager.get_bot(&child1.id).await.unwrap();
        assert_eq!(old.status, BotStatus::Cancelled);
        assert!(old.summary.contains("Cancelled"));
    }

    #[tokio::test]
    async fn explicit_worker_done_not_duplicated_by_active_step_and_turn_end() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::new(store.clone(), 17420);

        let lead = manager
            .create_bot(CreateBotRequest {
                name: Some("Lead-Dedup".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(".".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        let worker = manager
            .create_bot(CreateBotRequest {
                name: Some("Worker-Dedup".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: Some(lead.id.clone()),
                depends_on: vec![],
                repo_path: Some(".".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        // 1. Worker explicitly calls flock_report_done
        let msg = manager
            .send_orchestration_message(OrchestrationSendRequest {
                to_bot_id: None,
                from_bot_id: Some(worker.id.clone()),
                kind: Some("worker_done".into()),
                outcome: Some("succeeded".into()),
                subject: Some("Done".into()),
                body: "Finished cleanly".into(),
                dispatch_id: None,
                reply_to_id: None,
                files_modified: vec![],
                report_path: None,
            })
            .await
            .unwrap();
        let dispatch_id = msg.dispatch_id.clone().unwrap();

        // 2. Worker emits one more active step before turn exits (previously reset notified_parent = false!)
        manager
            .push_step(
                &worker.id,
                "bot",
                "Reported completion to coordinator.".into(),
                Some(BotStatus::Coding),
                None,
            )
            .await;

        // 3. Turn-end fallback runs
        manager.settle_worker_turn_end(&worker.id, true, None).await;

        // Assert ONLY ONE worker_done exists in SQLite for this dispatch
        assert!(store
            .has_worker_done_for_dispatch(&worker.id, &dispatch_id)
            .unwrap());
        let all_msgs = store.list_mailbox_messages(&lead.id, 50).unwrap();
        let done_count = all_msgs
            .iter()
            .filter(|m| {
                m.kind == "worker_done"
                    && m.from_bot_id.as_deref() == Some(worker.id.as_str())
                    && m.dispatch_id.as_deref() == Some(dispatch_id.as_str())
            })
            .count();
        assert_eq!(done_count, 1, "worker_done must never be duplicated on turn end");
    }

    #[test]
    fn row46_hex_and_ellipsis_follow_up_names_are_detected_and_replaced() {
        assert!(is_auto_generated_bot_name("b3209c1"));
        assert!(is_auto_generated_bot_name("b3209c1-fresh-2"));
        assert!(is_auto_generated_bot_name("6a27b0e…-fresh"));
        assert!(is_auto_generated_bot_name("6a27b0e...-retry-3"));
        assert!(is_auto_generated_bot_name("bot-deadbeef"));
        assert!(is_auto_generated_bot_name(
            "deadbeef-1234-5678-90ab-cdef12345678"
        ));

        assert!(!is_auto_generated_bot_name("Auth Reviewer"));
        assert!(!is_auto_generated_bot_name("fix-login-fresh"));
        assert!(!is_auto_generated_bot_name("UI Polish"));

        assert_eq!(
            follow_up_bot_name("b3209c1-fresh-2", "修复侧边栏排序问题"),
            "修复侧边栏排序问题"
        );
        assert_eq!(
            follow_up_bot_name("6a27b0e…-fresh", "Add pagination to bot timeline"),
            "Add pagination to bot timeline"
        );
        assert_eq!(
            follow_up_bot_name("Auth Reviewer-fresh-2", "Re-check token refresh"),
            "Auth Reviewer-fresh"
        );
        assert_eq!(
            normalize_requested_bot_name("6a27b0e…-fresh", "Investigate WS flicker"),
            "Investigate WS flicker"
        );
        assert_eq!(
            normalize_requested_bot_name("Auth Reviewer", "Investigate WS flicker"),
            "Auth Reviewer"
        );
    }

    #[tokio::test]
    async fn row62_maybe_auto_compact_triggers_at_threshold_respects_cooldown_and_skips_shell() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::new(store, 17420);

        let bot = manager
            .create_bot(CreateBotRequest {
                name: Some("Compact-Test".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: Some(1000),
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(".".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        // Below threshold -> does not compact
        {
            let mut map = manager.bots.write().await;
            let entry = map.get_mut(&bot.id).unwrap();
            entry.state.context_tokens = 800;
            entry.state.context_window = 1000;
        }
        assert!(!manager.maybe_auto_compact(&bot.id).await);

        // At/above threshold -> compacts once
        {
            let mut map = manager.bots.write().await;
            let entry = map.get_mut(&bot.id).unwrap();
            entry.state.context_tokens = 1000;
        }
        assert!(manager.maybe_auto_compact(&bot.id).await);

        // Within 60s cooldown -> skipped even if tokens rise again
        {
            let mut map = manager.bots.write().await;
            let entry = map.get_mut(&bot.id).unwrap();
            entry.state.context_tokens = 1200;
        }
        assert!(!manager.maybe_auto_compact(&bot.id).await);

        // Shell runtime -> always skipped
        let shell_bot = manager
            .create_bot(CreateBotRequest {
                name: Some("Shell-NoCompact".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Shell),
                model: None,
                context_window: Some(1000),
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(".".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();
        {
            let mut map = manager.bots.write().await;
            let entry = map.get_mut(&shell_bot.id).unwrap();
            entry.state.context_tokens = 1000;
            entry.state.context_window = 1000;
        }
        assert!(!manager.maybe_auto_compact(&shell_bot.id).await);
    }

    #[tokio::test]
    async fn reply_to_historical_message_persists_truncates_and_blocks_cross_bot() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::new(store.clone(), 17420);

        let bot_a = manager
            .create_bot(CreateBotRequest {
                name: Some("Alpha".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(".".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        let bot_b = manager
            .create_bot(CreateBotRequest {
                name: Some("Beta".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: None,
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(".".into()),
                preview_url: None,
                command: None,
                enable_cdp: Some(false),
                node_id: None,
            })
            .await
            .unwrap();

        let long_text = "引用测试".repeat(160); // 640 Unicode chars (> 500)
        let orig_a = BotTimelineStep {
            id: "step-orig-a".into(),
            kind: "bot".into(),
            text: long_text,
            attachments: vec![],
            reply_to: None,
            timestamp: Utc::now(),
        };
        let orig_b = BotTimelineStep {
            id: "step-orig-b".into(),
            kind: "bot".into(),
            text: "Secret from beta".into(),
            attachments: vec![],
            reply_to: None,
            timestamp: Utc::now(),
        };
        store.insert_step(&bot_a.id, &orig_a).unwrap();
        store.insert_step(&bot_b.id, &orig_b).unwrap();

        // Cross-Bot quote MUST be rejected
        let cross_err = manager
            .send_message_with_options(&bot_a.id, "Trying cross-bot".into(), vec![], Some("step-orig-b".into()))
            .await;
        assert!(cross_err.is_err());

        // Nonexistent step quote MUST be rejected
        let missing_err = manager
            .send_message_with_options(&bot_a.id, "Trying missing".into(), vec![], Some("step-does-not-exist".into()))
            .await;
        assert!(missing_err.is_err());

        // Valid quote of historical step stored only in SQLite succeeds and truncates to 500 Unicode chars
        manager
            .send_message_with_options(&bot_a.id, "Follow up on that".into(), vec![], Some("step-orig-a".into()))
            .await
            .unwrap();

        let updated_a = manager.get_bot(&bot_a.id).await.unwrap();
        let reply_step = updated_a
            .steps
            .iter()
            .find(|s| s.kind == "user" && s.text == "Follow up on that")
            .unwrap();
        let meta = reply_step.reply_to.as_ref().unwrap();
        assert_eq!(meta.step_id, "step-orig-a");
        assert_eq!(meta.author_label, "Alpha");
        assert_eq!(meta.excerpt.chars().count(), crate::reply::REPLY_EXCERPT_MAX_CHARS);
        assert!(meta.excerpt.ends_with('…'));

        // Verify SQLite persistence round-trip
        let persisted = store.get_step(&bot_a.id, &reply_step.id).unwrap().unwrap();
        assert_eq!(persisted.reply_to.as_ref(), Some(meta));
    }

    #[tokio::test]
    async fn orca_dispatch_reuse_session_persistence_and_busy_conflict() {
        // 1. cli_session_id whitelist prevents flag/shell injection
        assert!(crate::protocol::is_safe_cli_session_id("sess_abc-123.v2"));
        assert!(!crate::protocol::is_safe_cli_session_id("--exec=evil"));
        assert!(!crate::protocol::is_safe_cli_session_id("id with spaces"));
        assert!(!crate::protocol::is_safe_cli_session_id("id;rm -rf /"));
        assert!(!crate::protocol::is_safe_cli_session_id(&"a".repeat(257)));

        // 2. Create Lead + idle Worker, persist cli_session_id, and verify reload
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::new(store.clone(), 0);
        let lead = manager
            .create_bot(CreateBotRequest {
                name: Some("Lead".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                ..Default::default()
            })
            .await
            .unwrap();
        let worker = manager
            .create_bot(CreateBotRequest {
                name: Some("AuthWorker".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                parent_bot_id: Some(lead.id.clone()),
                ..Default::default()
            })
            .await
            .unwrap();

        // Persist a session ID and verify reload into a fresh BotManager instance
        store
            .update_bot_cli_session_id(&worker.id, Some("sess-persisted-99"))
            .unwrap();
        let reloaded = BotManager::new(store.clone(), 0);
        {
            let map = reloaded.bots.read().await;
            assert_eq!(
                map.get(&worker.id).unwrap().cli_session_id.as_deref(),
                Some("sess-persisted-99")
            );
        }

        // 3. Claim follow-up dispatch on idle worker -> succeeds & records bot_dispatches
        let disp1 = manager
            .claim_dispatch_follow_up(
                &worker.id,
                "Add unit test for token refresh".into(),
                Some(lead.id.clone()),
            )
            .await
            .unwrap();
        assert_eq!(disp1.worker_bot_id, worker.id);
        assert_eq!(disp1.status, "active");

        // 4. Concurrent follow-up while worker is still active -> rejected with CONFLICT
        let conflict = manager
            .claim_dispatch_follow_up(
                &disp1.id,
                "Second competing follow-up".into(),
                Some(lead.id.clone()),
            )
            .await;
        assert!(conflict.is_err());
        assert!(conflict.unwrap_err().starts_with("CONFLICT:"));

        // 5. List dispatches returns derived liveness
        let dispatches = manager.list_bot_dispatches(&worker.id, 50).await.unwrap();
        assert!(dispatches.iter().any(|d| d.id == disp1.id && d.liveness == "active"));
    }
}

