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

mod cli_driver;
mod browser;
mod extensions_api;
mod git_ops;
pub mod orchestration;
mod prompts;
#[cfg(test)]
mod tests;

use cli_driver::*;
use prompts::*;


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
    IsolatedWorkspace,
};

struct PtyHandle {
    writer: Arc<StdMutex<Box<dyn Write + Send>>>,
    master: Arc<StdMutex<Box<dyn MasterPty + Send>>>,
}

struct LiveBotEntry {
    state: BotState,
    /// Whether all historical `bot_steps` rows from SQLite have been loaded into `state.steps`.
    /// False for cold-booted historical Bots until hydrated on demand.
    steps_loaded: bool,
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
    /// Cached parent Bot display name (forwarded by Hub for cross-node workers).
    parent_name: Option<String>,
}

impl LiveBotEntry {
    pub(super) fn push_step(&mut self, step: BotTimelineStep) {
        self.state.steps.push(step);
        self.state.steps_total = (self.state.steps_total + 1).max(self.state.steps.len());
        self.state.steps_has_more = self.state.steps_total > self.state.steps.len();
    }
}

#[derive(Clone)]
pub struct BotManager {
    bots: Arc<RwLock<HashMap<String, LiveBotEntry>>>,
    events: broadcast::Sender<ServerEvent>,
    storage: Arc<Storage>,
    daemon_port: u16,
    max_concurrency: Arc<AtomicUsize>,
    /// Minutes an idle, settled Bot retains its live ACP/PTY subprocess (default 30, 0 = never).
    /// Matches Orca's `DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES = 30`.
    idle_hibernate_minutes: Arc<AtomicUsize>,
    /// Seconds an active ACP turn may produce no streaming output before watchdog termination (default 600, clamped 60..=3600).
    acp_idle_timeout_secs: Arc<AtomicUsize>,
    /// Optional Hub access token injected into built-in `flock-core` MCP calls (never returned via REST).
    daemon_auth_token: Arc<StdMutex<Option<String>>>,
    /// Lease-counted shared ACP server pool (Orca-aligned, 60s idle stop).
    acp_pool: crate::acp_pool::AcpSharedServerPool,
    /// Bounded warm sidecar pool for short tool-free tasks (max 2 workers, 5m idle, circuit breaker).
    warm_sidecar_pool: crate::acp_pool::AcpWarmSidecarPool,
    /// Reference counts of WebSocket clients currently viewing each Bot ID.
    viewed_counts: Arc<StdMutex<HashMap<String, usize>>>,
    /// Coalesces simultaneous incoming mailbox wakes per recipient Bot ID.
    pending_wakes: Arc<StdMutex<HashSet<String>>>,
    /// Per-Bot Markdown memory manager (SOUL.md, USER.md, MEMORY.md, memory/*.md).
    memory: crate::bot_memory::BotMemoryManager,
    /// Optional cross-node orchestration relay (backed by `NodeHub` in server/hybrid mode).
    relay: Arc<RwLock<Option<Arc<dyn orchestration::OrchestrationRelay>>>>,
}

impl BotManager {
    pub fn new(storage: Arc<Storage>, daemon_port: u16) -> Self {
        let persisted_concurrency = storage
            .get_app_setting("max_concurrency")
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .filter(|&n| n >= 1);
        let max_concurrency = persisted_concurrency
            .or_else(|| {
                std::env::var("FLOCK_MAX_CONCURRENCY")
                    .ok()
                    .and_then(|v| v.parse::<usize>().ok())
                    .filter(|&n| n >= 1)
            })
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
        let mut latest_dispatches = storage.load_latest_dispatch_ids().unwrap_or_default();
        match storage.load_all_bots_summary() {
            Ok(persisted) => {
                info!(
                    "Restored {} persisted Bot(s) metadata from SQLite (max_concurrency={})",
                    persisted.len(),
                    max_concurrency
                );
                for mut bot in persisted {
                    let already_done = bot.status == BotStatus::Done;
                    let had_steps = bot.steps_total > 0;
                    let restored_sid = persisted_sids.get(&bot.id).cloned();
                    bot.hibernated = restored_sid
                        .as_deref()
                        .is_some_and(crate::protocol::is_safe_cli_session_id)
                        && Self::is_resumable_runtime(&bot.runtime)
                        && matches!(bot.status, BotStatus::Done | BotStatus::Idle);
                    bot.resuming = false;
                    let restored_dispatch_id = latest_dispatches
                        .remove(&bot.id)
                        .unwrap_or_else(|| format!("disp-{}", &Uuid::new_v4().to_string()[..8]));
                    initial_map.insert(
                        bot.id.clone(),
                        LiveBotEntry {
                            state: bot,
                            steps_loaded: !had_steps,
                            custom_command: None,
                            enable_cdp: None,
                            pty: None,
                            acp: None,
                            cli_session_id: restored_sid,
                            cdp: None,
                            trace: VecDeque::with_capacity(12),
                            verify_attempts: 0,
                            dispatch_id: restored_dispatch_id,
                            notified_parent: already_done,
                            lead_preamble_injected: had_steps,
                            last_auto_compact_at: None,
                            mcp_digest: None,
                            parent_name: None,
                        },
                    );
                }
            }
            Err(err) => warn!("Failed to load persisted bots: {err}"),
        }

        let persisted_idle = storage
            .get_app_setting("idle_hibernate_minutes")
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<usize>().ok());
        let idle_hibernate_minutes = persisted_idle
            .or_else(|| {
                std::env::var("FLOCK_HIBERNATE_IDLE_MINUTES")
                    .ok()
                    .and_then(|v| v.trim().parse::<usize>().ok())
            })
            .unwrap_or(Self::DEFAULT_IDLE_HIBERNATE_MINUTES);
        let persisted_acp_timeout = storage
            .get_app_setting("acp_idle_timeout_secs")
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<usize>().ok());
        let acp_idle_timeout_secs = persisted_acp_timeout
            .or_else(|| {
                std::env::var("FLOCK_ACP_IDLE_TIMEOUT_SECS")
                    .ok()
                    .and_then(|v| v.trim().parse::<usize>().ok())
            })
            .unwrap_or(Self::DEFAULT_ACP_IDLE_TIMEOUT_SECS)
            .clamp(Self::MIN_ACP_IDLE_TIMEOUT_SECS, Self::MAX_ACP_IDLE_TIMEOUT_SECS);
        let memory = crate::bot_memory::BotMemoryManager::new(storage.clone(), events.clone());
        Self {
            bots: Arc::new(RwLock::new(initial_map)),
            events,
            storage,
            daemon_port,
            max_concurrency: Arc::new(AtomicUsize::new(max_concurrency.max(1))),
            idle_hibernate_minutes: Arc::new(AtomicUsize::new(idle_hibernate_minutes)),
            acp_idle_timeout_secs: Arc::new(AtomicUsize::new(acp_idle_timeout_secs)),
            daemon_auth_token: Arc::new(StdMutex::new(None)),
            acp_pool: crate::acp_pool::AcpSharedServerPool::default(),
            warm_sidecar_pool: crate::acp_pool::AcpWarmSidecarPool::default(),
            viewed_counts: Arc::new(StdMutex::new(HashMap::new())),
            pending_wakes: Arc::new(StdMutex::new(HashSet::new())),
            memory,
            relay: Arc::new(RwLock::new(None)),
        }
    }

    pub const DEFAULT_ACP_IDLE_TIMEOUT_SECS: usize = 600;
    pub const MIN_ACP_IDLE_TIMEOUT_SECS: usize = 60;
    pub const MAX_ACP_IDLE_TIMEOUT_SECS: usize = 3600;

    pub fn set_daemon_auth_token(&self, token: Option<String>) {
        let normalized = token.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
        if let Ok(mut guard) = self.daemon_auth_token.lock() {
            *guard = normalized;
        }
    }

    pub fn acp_idle_timeout_secs(&self) -> usize {
        self.acp_idle_timeout_secs.load(Ordering::Relaxed)
    }

    pub fn set_acp_idle_timeout_secs(&self, secs: usize) {
        let clamped = secs.clamp(Self::MIN_ACP_IDLE_TIMEOUT_SECS, Self::MAX_ACP_IDLE_TIMEOUT_SECS);
        self.acp_idle_timeout_secs.store(clamped, Ordering::Relaxed);
        let _ = self
            .storage
            .set_app_setting("acp_idle_timeout_secs", &clamped.to_string());
    }

    pub async fn set_orchestration_relay(
        &self,
        relay: Arc<dyn orchestration::OrchestrationRelay>,
    ) {
        *self.relay.write().await = Some(relay);
    }

    pub async fn orchestration_relay(&self) -> Option<Arc<dyn orchestration::OrchestrationRelay>> {
        self.relay.read().await.clone()
    }

    pub fn memory(&self) -> &crate::bot_memory::BotMemoryManager {
        &self.memory
    }

    pub fn storage(&self) -> Arc<Storage> {
        self.storage.clone()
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
                    if bot.parent_bot_id.is_some()
                        || bot.runtime == AgentRuntime::Simulated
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


    pub fn max_concurrency(&self) -> usize {
        self.max_concurrency.load(Ordering::Relaxed)
    }

    pub async fn set_max_concurrency(&self, limit: usize) {
        let clamped = limit.clamp(1, 16);
        self.max_concurrency.store(clamped, Ordering::Relaxed);
        let _ = self
            .storage
            .set_app_setting("max_concurrency", &clamped.to_string());
        self.schedule_queued_bots().await;
    }

    pub fn mark_bot_viewed(&self, bot_id: &str) {
        if let Ok(mut map) = self.viewed_counts.lock() {
            *map.entry(bot_id.to_string()).or_insert(0) += 1;
        }
    }

    pub fn mark_bot_unviewed(&self, bot_id: &str) {
        if let Ok(mut map) = self.viewed_counts.lock() {
            if let Some(count) = map.get_mut(bot_id) {
                if *count <= 1 {
                    map.remove(bot_id);
                } else {
                    *count -= 1;
                }
            }
        }
    }

    pub fn is_bot_viewed(&self, bot_id: &str) -> bool {
        self.viewed_counts
            .lock()
            .map(|m| m.get(bot_id).copied().unwrap_or(0) > 0)
            .unwrap_or(false)
    }

    pub fn has_any_viewed_bots(&self) -> bool {
        self.viewed_counts
            .lock()
            .map(|m| !m.is_empty())
            .unwrap_or(false)
    }

    pub fn pool_stats(&self) -> crate::acp_pool::AcpPoolStats {
        let (shared_servers, active_leases) = self.acp_pool.stats();
        let (warm_sidecar_workers, warm_sidecar_open_breakers) =
            self.warm_sidecar_pool.stats(std::time::Instant::now());
        crate::acp_pool::AcpPoolStats {
            shared_servers,
            active_leases,
            warm_sidecar_workers,
            warm_sidecar_max_workers: self.warm_sidecar_pool.config().max_workers,
            warm_sidecar_open_breakers,
        }
    }

    /// Quietly warms up a hibernated Bot's ACP session in the background (e.g. on composer focus)
    /// so the user's next message avoids cold-start latency.
    pub async fn prewarm_bot(&self, bot_id: &str) -> Result<bool, String> {
        let (runtime, model, sandbox_mode, coordinator_mode, workdir, resume_sid, model_params) = {
            let mut map = self.bots.write().await;
            let Some(entry) = map.get_mut(bot_id) else {
                return Err(format!("Bot '{bot_id}' not found"));
            };
            if entry.acp.as_ref().is_some_and(|s| s.is_alive())
                || entry.state.status.is_active()
                || entry.state.resuming
                || crate::acp_session::resolve_transport(
                    &entry.state.runtime,
                    entry.custom_command.as_deref(),
                ) != crate::acp_session::AgentTransportKind::Acp
            {
                return Ok(false);
            }
            let Some(sid) = entry
                .cli_session_id
                .clone()
                .filter(|s| crate::protocol::is_safe_cli_session_id(s))
            else {
                return Ok(false);
            };
            entry.state.resuming = true;
            self.emit_bot_updated(&entry.state);
            let params = crate::acp_session::AcpModelParams {
                context_window_override: entry.state.context_window_override,
                reasoning_effort: entry.state.reasoning_effort,
                config_options: entry.state.model_config_values.clone(),
            };
            (
                entry.state.runtime.clone(),
                entry.state.model.clone(),
                entry.state.sandbox_mode,
                entry.state.coordinator_mode,
                PathBuf::from(&entry.state.workdir),
                sid,
                params,
            )
        };

        let all_mcp = self.list_mcp_servers_for_runtime();
        let filtered_mcp = crate::extensions::filter_host_mcp_servers_for_runtime(
            &all_mcp, &runtime, &workdir,
        );
        let mcp_digest = crate::extensions::compute_mcp_digest(&filtered_mcp);

        let result = AcpSession::connect(
            bot_id,
            runtime,
            model.as_deref(),
            model_params,
            sandbox_mode,
            coordinator_mode,
            &workdir,
            self.daemon_port,
            &filtered_mcp,
            Some(&resume_sid),
        )
        .await;

        let mut ok = false;
        let new_sid_to_persist = {
            let mut map = self.bots.write().await;
            if let Some(entry) = map.get_mut(bot_id) {
                entry.state.resuming = false;
                match result {
                    Ok(s) => {
                        let new_sid = s.session_id.clone();
                        let valid = crate::protocol::is_safe_cli_session_id(&new_sid);
                        entry.acp = Some(s);
                        entry.mcp_digest = Some(mcp_digest);
                        entry.state.hibernated = false;
                        if valid {
                            entry.cli_session_id = Some(new_sid.clone());
                        }
                        ok = true;
                        self.emit_bot_updated(&entry.state);
                        if valid { Some(new_sid) } else { None }
                    }
                    Err(err) => {
                        warn!("ACP prewarm failed for bot {}: {}", bot_id, err);
                        self.emit_bot_updated(&entry.state);
                        None
                    }
                }
            } else {
                None
            }
        };
        if let Some(sid) = new_sid_to_persist {
            let _ = self.storage.update_bot_cli_session_id(bot_id, Some(&sid));
        }
        Ok(ok)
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

    /// Cold-start / WS snapshot fast path: returns metadata-only (`steps: []`) for all Bots
    /// except the single `active_bot_id` (or newest Bot if omitted/missing), which is hydrated
    /// with up to `limit` latest steps (reading directly from SQLite if not yet in memory).
    pub async fn list_bots_for_snapshot(
        &self,
        active_bot_id: Option<&str>,
        limit: usize,
    ) -> Vec<BotState> {
        let (mut list, target_needs_db_page) = {
            let map = self.bots.read().await;
            let mut list: Vec<BotState> = map
                .values()
                .map(|e| crate::steps_window::window_bot_state(&e.state, 0))
                .collect();
            list.sort_by_key(|a| std::cmp::Reverse(a.created_at));

            let target_idx = active_bot_id
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .and_then(|id| list.iter().position(|b| b.id == id))
                .or(if list.is_empty() { None } else { Some(0) });

            let mut needs_db: Option<(usize, String)> = None;
            if let Some(idx) = target_idx {
                if limit > 0 && list[idx].steps_total > 0 {
                    let target_id = list[idx].id.clone();
                    if let Some(entry) = map.get(&target_id) {
                        if entry.steps_loaded {
                            list[idx] = crate::steps_window::window_bot_state(&entry.state, limit);
                        } else {
                            needs_db = Some((idx, target_id));
                        }
                    }
                }
            }
            (list, needs_db)
        };

        if let Some((idx, target_id)) = target_needs_db_page {
            if let Ok(page) = self.storage.load_bot_steps_page(&target_id, None, limit) {
                list[idx].steps = page.steps;
                list[idx].steps_total = page.total;
                list[idx].steps_has_more = page.has_more;
            }
        }

        list
    }

    /// Hydrates all historical `bot_steps` from SQLite into memory for a Bot when an operation
    /// requires the full timeline (such as `/compact` or checkpoint rewind).
    async fn ensure_bot_steps_loaded(&self, bot_id: &str) -> Result<(), String> {
        {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if entry.steps_loaded {
                return Ok(());
            }
        }
        let db_steps = self.storage.load_all_steps_for_bot(bot_id)?;
        let mut map = self.bots.write().await;
        let entry = map
            .get_mut(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        if !entry.steps_loaded {
            if entry.state.steps.is_empty() {
                entry.state.steps = db_steps;
            } else {
                let mut existing_ids: std::collections::HashSet<String> =
                    db_steps.iter().map(|s| s.id.clone()).collect();
                let mut merged = db_steps;
                for s in entry.state.steps.drain(..) {
                    if existing_ids.insert(s.id.clone()) {
                        merged.push(s);
                    }
                }
                entry.state.steps = merged;
            }
            entry.state.steps_total = entry.state.steps.len();
            entry.state.steps_has_more = false;
            entry.steps_loaded = true;
        }
        Ok(())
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
        {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if entry.steps_loaded {
                return Ok(crate::steps_window::paginate_steps(
                    &entry.state.steps,
                    before_step_id,
                    limit,
                ));
            }
        }
        self.storage.load_bot_steps_page(bot_id, before_step_id, limit)
    }

    /// Returns a single full timeline step (including unstripped attachment `data_url`) for
    /// on-demand Lightbox hydration.
    pub async fn get_bot_step(
        &self,
        bot_id: &str,
        step_id: &str,
    ) -> Result<BotTimelineStep, String> {
        let steps_loaded = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if let Some(found) = entry.state.steps.iter().find(|s| s.id == step_id) {
                return Ok(found.clone());
            }
            entry.steps_loaded
        };
        if !steps_loaded {
            if let Some(step) = self.storage.get_step(bot_id, step_id)? {
                return Ok(step);
            }
        }
        Err(format!("Step not found: {step_id}"))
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
}

/// Picks an installed real (non-Simulated, non-Shell) CLI runtime on the current host,
/// preferring CodeBuddy when available.
pub fn pick_installed_real_runtime() -> Option<AgentRuntime> {
    let runtimes = crate::runtimes::detect_runtimes_with_refresh(false);
    if runtimes
        .iter()
        .any(|r| r.installed && r.id == AgentRuntime::CodeBuddy)
    {
        return Some(AgentRuntime::CodeBuddy);
    }
    runtimes
        .into_iter()
        .find(|r| r.installed && !matches!(r.id, AgentRuntime::Simulated | AgentRuntime::Shell))
        .map(|r| r.id)
}

impl BotManager {
    /// Enriches a `CreateBotRequest` on the Hub before forwarding to a remote node so that
    /// child tasks inherit their Hub-resident parent Bot's runtime, model, context window,
    /// reasoning effort, and sandbox mode instead of falling back to `Simulated`.
    pub async fn enrich_remote_create_request(&self, req: &mut CreateBotRequest) {
        if let Some(pid) = req
            .parent_bot_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let map = self.bots.read().await;
            if let Some(parent) = map.get(pid) {
                let p = &parent.state;
                if req
                    .parent_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .is_none()
                {
                    req.parent_name = Some(p.name.clone());
                }
                if req.parent_runtime.is_none() && p.runtime != AgentRuntime::Simulated {
                    req.parent_runtime = Some(p.runtime.clone());
                }
                if req.runtime.is_none() && p.runtime != AgentRuntime::Simulated {
                    req.runtime = Some(p.runtime.clone());
                }
                let same_runtime = req
                    .runtime
                    .as_ref()
                    .is_some_and(|rt| *rt == p.runtime);
                if req
                    .model
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
                    .is_none()
                    && same_runtime
                {
                    req.model = p.model.clone();
                }
                if req.context_window.is_none() {
                    req.context_window = p.context_window_override;
                }
                if req.reasoning_effort.is_none() {
                    req.reasoning_effort = Some(p.reasoning_effort);
                }
                if req.sandbox_mode.is_none() {
                    req.sandbox_mode = Some(p.sandbox_mode);
                }
            }
        }

        if req.runtime.is_none() && !req.allow_simulated.unwrap_or(false) {
            if let Some(inferred) = pick_installed_real_runtime() {
                warn!(
                    "Remote create_bot request had no runtime after parent lookup; inferred {:?}",
                    inferred
                );
                req.runtime = Some(inferred);
            }
        }
    }
}

impl BotManager {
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
                    old_entry.push_step(cancel_step.clone());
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
            .or_else(|| {
                req.parent_runtime
                    .filter(|rt| *rt != AgentRuntime::Simulated)
            })
            .unwrap_or_default();
        if runtime == AgentRuntime::Simulated && !req.allow_simulated.unwrap_or(false) {
            return Err(
                "Real runtime required; specify runtime explicitly (or pass allow_simulated=true for testing)"
                    .to_string(),
            );
        }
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
        let use_main_worktree = req.use_main_worktree.unwrap_or(false);
        if use_main_worktree && sandbox_mode != SandboxMode::AutoApprove {
            return Err(
                "use_main_worktree=true requires sandbox_mode=auto_approve".to_string(),
            );
        }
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

        let isolated = if use_main_worktree {
            IsolatedWorkspace {
                workdir: PathBuf::from(&repo_path),
                branch: None,
                is_worktree: false,
            }
        } else {
            provision_workspace(&PathBuf::from(&repo_path), &bot_id)
        };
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
            model_config_values: Default::default(),
            steps: initial_step.iter().cloned().collect(),
            steps_total: usize::from(initial_step.is_some()),
            steps_has_more: false,
            hibernated: false,
            resuming: false,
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
                    steps_loaded: true,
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
                    parent_name: req
                        .parent_name
                        .clone()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty()),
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
                .and_then(|e| {
                    e.state.parent_bot_id.clone().map(|pid| {
                        let name = map
                            .get(&pid)
                            .map(|p| p.state.name.clone())
                            .or_else(|| e.parent_name.clone())
                            .unwrap_or_else(|| pid.clone());
                        (pid, name)
                    })
                });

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
                entry.push_step(step.clone());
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

        // Sync enabled MCP servers into worktree `.flock/mcp.json` (never write auth tokens to disk)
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
            // Only root/main Bots own independent memory; dispatched sub-tasks run purely from the parent's prompt.
            let memory_block = if parent_info.is_none() {
                self.memory
                    .build_prompt_injection(bot_id, &bot_name, &goal, true)
                    .await
            } else {
                None
            };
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
            // 0. Resolve Orca-aligned anti-shadowed MCP servers and compute digest.
            // Keep `.flock/mcp.json` on disk secret-free; inject auth token only in-memory for ACP.
            let disk_mcp = manager.list_mcp_servers();
            let disk_filtered = crate::extensions::filter_host_mcp_servers_for_runtime(
                &disk_mcp, &runtime, &workdir,
            );
            let _ = crate::extensions::write_worktree_mcp_config(&workdir, &disk_filtered);
            let all_mcp = manager.list_mcp_servers_for_runtime();
            let filtered_mcp = crate::extensions::filter_host_mcp_servers_for_runtime(
                &all_mcp, &runtime, &workdir,
            );
            let current_mcp_digest = crate::extensions::compute_mcp_digest(&filtered_mcp);

            // 0.5 If a background prewarm_bot is already connecting this Bot's ACP session,
            //     wait for it to finish so we never race duplicate `session/load` on the same ID.
            for _ in 0..54 {
                let still_resuming = {
                    let map = manager.bots.read().await;
                    map.get(&bot_id).is_some_and(|e| e.state.resuming)
                };
                if !still_resuming {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            }

            // 1. Reuse existing live persistent ACP session if alive AND MCP digest unchanged
            let (existing, coordinator_mode, model_params, resume_sid) = {
                let mut map = manager.bots.write().await;
                if let Some(entry) = map.get_mut(&bot_id) {
                    let mode = entry.state.coordinator_mode;
                    let params = crate::acp_session::AcpModelParams {
                        context_window_override: entry.state.context_window_override,
                        reasoning_effort: entry.state.reasoning_effort,
                        config_options: entry.state.model_config_values.clone(),
                    };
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
                    let resume_sid = entry.cli_session_id.clone();
                    if live.is_none() && resume_sid.is_some() {
                        entry.state.resuming = true;
                        manager.emit_bot_updated(&entry.state);
                    }
                    (live, mode, params, resume_sid)
                } else {
                    (
                        None,
                        CoordinatorMode::Direct,
                        crate::acp_session::AcpModelParams::default(),
                        None,
                    )
                }
            };

            let session = match existing {
                Some(s) => s,
                None => match AcpSession::connect(
                    &bot_id,
                    runtime.clone(),
                    model.as_deref(),
                    model_params,
                    sandbox_mode,
                    coordinator_mode,
                    &workdir,
                    manager.daemon_port,
                    &filtered_mcp,
                    resume_sid.as_deref(),
                )
                .await
                {
                    Ok(s) => {
                        let new_sid = s.session_id.clone();
                        let should_persist_sid =
                            crate::protocol::is_safe_cli_session_id(&new_sid);
                        if let Some(entry) = manager.bots.write().await.get_mut(&bot_id) {
                            entry.acp = Some(s.clone());
                            entry.mcp_digest = Some(current_mcp_digest);
                            entry.state.hibernated = false;
                            entry.state.resuming = false;
                            if should_persist_sid {
                                entry.cli_session_id = Some(new_sid.clone());
                            }
                        }
                        if should_persist_sid {
                            let _ = manager
                                .storage
                                .update_bot_cli_session_id(&bot_id, Some(&new_sid));
                        }
                        s
                    }
                    Err(err) => {
                        {
                            let mut map = manager.bots.write().await;
                            if let Some(entry) = map.get_mut(&bot_id) {
                                entry.state.resuming = false;
                            }
                        }
                        if err.starts_with("ACP_MODEL_ERROR:") {
                            let clean = err.trim_start_matches("ACP_MODEL_ERROR:").trim();
                            let queued_count = {
                                let map = manager.bots.read().await;
                                map.get(&bot_id)
                                    .map(|e| e.state.queued_prompts.len())
                                    .unwrap_or(0)
                            };
                            warn!(
                                "ACP model selection rejected for {:?} (bot {}, queued={}): {}",
                                runtime, bot_id, queued_count, clean
                            );
                            let queue_note = if queued_count > 0 {
                                format!(" ({queued_count} queued message(s) remain paused — switch to a supported model and resend or clear queue)")
                            } else {
                                String::new()
                            };
                            manager
                                .push_step(
                                    &bot_id,
                                    "error",
                                    format!("Model switch rejected by ACP: {clean}{queue_note}"),
                                    Some(BotStatus::Error),
                                    Some(format!("Model error: {}", truncate(clean, 80))),
                                )
                                .await;
                            return;
                        }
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
            let acp_idle_timeout =
                std::time::Duration::from_secs(manager.acp_idle_timeout_secs() as u64);
            let idle_sleep = tokio::time::sleep(acp_idle_timeout);
            tokio::pin!(idle_sleep);

            loop {
                tokio::select! {
                    maybe_ev = event_rx.recv() => {
                        idle_sleep.as_mut().reset(tokio::time::Instant::now() + acp_idle_timeout);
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
                    _ = &mut idle_sleep => {
                        let waiting_for_user = {
                            let map = manager.bots.read().await;
                            map.get(&bot_id)
                                .is_some_and(|e| e.state.status == BotStatus::NeedsInput)
                        };
                        if waiting_for_user {
                            idle_sleep.as_mut().reset(tokio::time::Instant::now() + acp_idle_timeout);
                            continue;
                        }
                        warn!("ACP session stalled for {}s on bot {bot_id}; terminating", acp_idle_timeout.as_secs());
                        if let Some(entry) = manager.bots.write().await.get_mut(&bot_id) {
                            if let Some(stale) = entry.acp.take() {
                                stale.terminate();
                            }
                        }
                        turn_result = Some(Err(format!(
                            "ACP session stalled (no output for {}s) — terminated",
                            acp_idle_timeout.as_secs()
                        )));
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


    /// Updates a Bot's AI model. If an ACP session is currently alive, notifies it via
    /// `session/set_model` and fails loudly if rejected; otherwise resets idle PTY/ACP sessions.
    pub async fn update_bot_model(
        &self,
        bot_id: &str,
        model: Option<String>,
    ) -> Result<BotState, String> {
        let normalized = model
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"));

        let live_acp = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if entry.state.model != normalized {
                entry.acp.clone().filter(|s| s.is_alive())
            } else {
                None
            }
        };

        if let (Some(acp), Some(model_id)) = (live_acp, normalized.as_deref()) {
            acp.set_model(model_id)
                .await
                .map_err(|e| format!("ACP_MODEL_ERROR: session/set_model('{model_id}') failed: {e}"))?;
        }

        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            if entry.state.model != normalized {
                entry.state.model = normalized.clone();
                entry.state.model_config_values.clear();
                entry.state.context_window = entry.state.context_window_override.unwrap_or_else(
                    || {
                        crate::protocol::infer_context_window(
                            &entry.state.runtime,
                            normalized.as_deref(),
                        )
                    },
                );
                entry.state.updated_at = Utc::now();
                // If not actively running, reset PTY & ACP so the next turn launches cleanly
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

    /// Updates a Bot's context window override (0 = Auto), reasoning effort, and/or dynamic ACP
    /// `configOptions` (e.g. `context`, `reasoning_effort`, `reasoning`, `fast`, `optimize_for`).
    /// For live ACP sessions, pushes `session/set_config_option` and fails loudly if rejected.
    pub async fn update_bot_model_config(
        &self,
        bot_id: &str,
        context_window: Option<u64>,
        reasoning_effort: Option<crate::protocol::ReasoningEffort>,
        config_options: Option<std::collections::BTreeMap<String, String>>,
    ) -> Result<BotState, String> {
        let mut applied_options: std::collections::BTreeMap<String, String> =
            std::collections::BTreeMap::new();

        if let Some(opts) = config_options {
            let live_acp = {
                let map = self.bots.read().await;
                let entry = map
                    .get(bot_id)
                    .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
                entry.acp.clone().filter(|s| s.is_alive())
            };

            for (config_id, value) in opts {
                let cid = config_id.trim().to_string();
                let val = value.trim().to_string();
                if cid.is_empty() || val.is_empty() {
                    continue;
                }
                let mut effective_val = val.clone();
                if let Some(ref acp) = live_acp {
                    let res = acp.set_config_option(&cid, &val).await.map_err(|e| {
                        format!(
                            "ACP_MODEL_ERROR: session/set_config_option('{cid}'='{val}') failed: {e}"
                        )
                    })?;
                    if let Some(current) = extract_current_config_option_value(&res, &cid) {
                        effective_val = current;
                    }
                }
                applied_options.insert(cid, effective_val);
            }
        }

        let snapshot = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            let mut changed = false;
            let mut acp_params_changed = false;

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
                    acp_params_changed = true;
                }
            }

            if let Some(effort) = reasoning_effort {
                if entry.state.reasoning_effort != effort {
                    entry.state.reasoning_effort = effort;
                    changed = true;
                    acp_params_changed = true;
                }
            }

            if !applied_options.is_empty() {
                for (cid, val) in applied_options {
                    if entry.state.model_config_values.get(&cid) != Some(&val) {
                        if cid == "context" {
                            if let Some(parsed_cw) = parse_context_option_tokens(&val) {
                                entry.state.context_window = parsed_cw;
                            }
                        }
                        entry.state.model_config_values.insert(cid, val);
                        changed = true;
                        acp_params_changed = true;
                    }
                }
            }

            if changed {
                entry.state.updated_at = Utc::now();
                // Only recycle idle sessions when there wasn't an active ACP session updated live
                if acp_params_changed
                    && !entry.state.status.is_active()
                    && entry.acp.as_ref().is_none_or(|s| !s.is_alive())
                {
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
        self.send_message_internal(bot_id, text, attachments, reply_to_step_id, false)
            .await
    }

    async fn send_message_internal(
        &self,
        bot_id: &str,
        text: String,
        attachments: Vec<StepAttachment>,
        reply_to_step_id: Option<String>,
        skip_active_queue: bool,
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
        if !skip_active_queue {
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
                let _ = self.storage.upsert_bot(&entry.state);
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
            entry.push_step(step.clone());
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

        if is_top_level_lead
            && runtime != AgentRuntime::Simulated
            && coordinator_mode != CoordinatorMode::Direct
        {
            if let Some(reusable_block) = self.build_reusable_workers_context(bot_id).await {
                expanded = format!("{reusable_block}\n\n{expanded}");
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
        let _ = self.storage.upsert_bot(&snapshot);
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
        let _ = self.storage.upsert_bot(&snapshot);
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
        let _ = self.storage.upsert_bot(&snapshot);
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
            let _ = self.storage.upsert_bot(&snap);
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
        self.ensure_bot_steps_loaded(bot_id).await?;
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
            entry.push_step(step.clone());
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
            let changed = entry.state.streaming_thought != thought
                || entry.state.streaming_reply != reply
                || tokens.is_some_and(|t| t > entry.state.context_tokens);
            entry.state.streaming_thought = thought;
            entry.state.streaming_reply = reply;
            if let Some(t) = tokens {
                if t > entry.state.context_tokens {
                    entry.state.context_tokens = t;
                }
            }
            if !changed {
                return;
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
                        let _ = self.storage.upsert_bot(&snap);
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
        self.ensure_bot_steps_loaded(bot_id).await?;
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
                entry.state.steps_total = entry.state.steps.len();
                entry.state.steps_has_more = false;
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
            entry.push_step(BotTimelineStep {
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
            entry.push_step(step.clone());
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
            entry.state.streaming_thought = None;
            entry.state.streaming_reply = None;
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
        let removed_entries = {
            let mut map = self.bots.write().await;
            if !map.contains_key(bot_id) {
                return Err(format!("Bot not found: {bot_id}"));
            }

            // Collect bot_id and all recursive descendants via parent_bot_id (cycle-safe BFS).
            let mut to_remove: Vec<String> = vec![bot_id.to_string()];
            let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
            seen.insert(bot_id.to_string());
            let mut idx = 0;
            while idx < to_remove.len() {
                let parent_id = to_remove[idx].clone();
                idx += 1;
                let children: Vec<String> = map
                    .iter()
                    .filter(|(id, entry)| {
                        !seen.contains(*id)
                            && entry.state.parent_bot_id.as_deref() == Some(parent_id.as_str())
                    })
                    .map(|(id, _)| id.clone())
                    .collect();
                for child_id in children {
                    if seen.insert(child_id.clone()) {
                        to_remove.push(child_id);
                    }
                }
            }

            // Remove children first, root last.
            let mut entries = Vec::with_capacity(to_remove.len());
            for id in to_remove.into_iter().rev() {
                if let Some(entry) = map.remove(&id) {
                    entries.push((id, entry));
                }
            }
            entries
        };

        for (id, entry) in removed_entries {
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
            let _ = self.storage.delete_bot(&id);
            let _ = self.events.send(ServerEvent::BotRemoved { bot_id: id });
        }

        self.schedule_queued_bots().await;
        Ok(())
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
        entry.push_step(step.clone());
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
                    existing.push_step(step.clone());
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
                    model_config_values: Default::default(),
                    steps: vec![init_step.clone()],
                    steps_total: 1,
                    steps_has_more: false,
                    hibernated: false,
                    resuming: false,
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
                        steps_loaded: true,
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
                        parent_name: None,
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
                    entry.push_step(step.clone());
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
                entry.push_step(step.clone());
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
        if reached_done {
            let _ = self.storage.complete_local_jobs_for_bot(bot_id);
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
                if parent_id == worker_id {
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
                    "[Simulated] 未执行真实 CLI — 仅用于 UI 演示".into(),
                    Some(BotStatus::Done),
                    Some("[Simulated] 未执行真实 CLI — 仅用于 UI 演示".into()),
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

/// Extracts the authoritative `currentValue` returned by `session/set_config_option`
/// (either directly at top-level or inside `configOptions` array matching `config_id`).
pub(crate) fn extract_current_config_option_value(
    res: &serde_json::Value,
    config_id: &str,
) -> Option<String> {
    if let Some(s) = res.get("currentValue").and_then(|v| v.as_str()) {
        return Some(s.to_string());
    }
    if let Some(arr) = res.get("configOptions").and_then(|v| v.as_array()) {
        for opt in arr {
            if opt.get("id").and_then(|v| v.as_str()) == Some(config_id) {
                if let Some(s) = opt.get("currentValue").and_then(|v| v.as_str()) {
                    return Some(s.to_string());
                }
            }
        }
    }
    None
}

/// Parses context window tokens from strings like `"300k"`, `"256K"`, `"1m"`, `"1M"`.
pub(crate) fn parse_context_option_tokens(raw: &str) -> Option<u64> {
    let s = raw.trim().to_ascii_lowercase();
    if let Some(num) = s.strip_suffix('k') {
        let val: f64 = num.trim().parse().ok()?;
        Some((val * 1_000.0).round() as u64)
    } else if let Some(num) = s.strip_suffix('m') {
        let val: f64 = num.trim().parse().ok()?;
        Some((val * 1_000_000.0).round() as u64)
    } else {
        s.parse::<u64>().ok()
    }
}


