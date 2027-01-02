mod acp_pool;
mod acp_session;
mod bot_manager;
mod bot_memory;
mod cdp;
mod cli;
mod cli_parser;
mod extensions;
mod files;
mod guard;
mod hooks;
mod channels;
mod imessage;
mod jobs;
mod mcp;
mod node_client;
mod node_hub;
mod protocol;
mod reply;
mod routes;
use routes::*;
mod runtimes;
mod sandbox;
mod scheduler;
mod steps_window;
mod storage;
mod usage;
mod vision;
mod workspace;

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        FromRef, Path, Query, Request, State,
    },
    http::{header, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tower_http::{
    cors::CorsLayer,
    services::{ServeDir, ServeFile},
};
use tracing::{info, warn};

use crate::bot_manager::BotManager;
use crate::channels::ChannelService;
use crate::jobs::JobService;
use crate::mcp::{handle_mcp_request, McpRequest};
use crate::node_hub::NodeHub;
use crate::protocol::{
    BrowserAction, ClientCommand, CreateBotRequest, CreatePrRequest, CreateRoutineRequest,
    DiffCommentRequest, OrchestrationReplyRequest, OrchestrationSendRequest, ServerEvent,
    VerifyBotRequest,
};
use crate::scheduler::RoutineScheduler;
use crate::storage::Storage;
use crate::usage::UsageService;

#[derive(Clone)]
pub struct AppState {
    pub manager: BotManager,
    pub scheduler: RoutineScheduler,
    pub hub: NodeHub,
    pub usage: UsageService,
    pub jobs: JobService,
    pub channels: ChannelService,
    pub auth_token: Option<String>,
    pub web_dir: Option<PathBuf>,
}

impl FromRef<AppState> for ChannelService {
    fn from_ref(state: &AppState) -> Self {
        state.channels.clone()
    }
}

impl FromRef<AppState> for BotManager {
    fn from_ref(state: &AppState) -> Self {
        state.manager.clone()
    }
}

impl FromRef<AppState> for RoutineScheduler {
    fn from_ref(state: &AppState) -> Self {
        state.scheduler.clone()
    }
}

impl FromRef<AppState> for NodeHub {
    fn from_ref(state: &AppState) -> Self {
        state.hub.clone()
    }
}

impl FromRef<AppState> for UsageService {
    fn from_ref(state: &AppState) -> Self {
        state.usage.clone()
    }
}

impl FromRef<AppState> for JobService {
    fn from_ref(state: &AppState) -> Self {
        state.jobs.clone()
    }
}

#[tokio::main]
async fn main() {
    let mut host: String = std::env::var("FLOCK_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let mut port: u16 = std::env::var("FLOCK_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(17420);
    let mut auth_token: Option<String> = std::env::var("FLOCK_AUTH_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut web_dir: Option<PathBuf> = std::env::var("FLOCK_WEB_DIR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let mut hub_url: Option<String> = std::env::var("FLOCK_HUB_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut hub_token: Option<String> = std::env::var("FLOCK_HUB_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut node_name: Option<String> = std::env::var("FLOCK_NODE_NAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut node_id: Option<String> = std::env::var("FLOCK_NODE_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut node_workdir: Option<String> = None;

    // Lightweight CLI mode so Lead Bots or developers can orchestrate directly from shell:
    //   flock-daemon serve [--host 0.0.0.0] [--port 17420] [--token <secret>] [--web-dir <path>] [--hub <url>] [--name <name>]
    //   flock-daemon node --hub <url> [--token <secret>] [--name <name>] [--node-id <id>] [--workdir <path>]
    //   flock-daemon ls | spawn <goal> --name <n> [--parent <id>] [--after <id>] | msg <bot_id> <text> | diff <bot_id> | merge <bot_id>
    let args: Vec<String> = std::env::args().skip(1).collect();
    let is_node_mode = args.first().map(|s| s.as_str()) == Some("node");
    if !args.is_empty() && args[0] != "serve" && !is_node_mode && !args[0].starts_with("--") {
        if let Err(err) = cli::run_cli_subcommand(port, auth_token.as_deref(), &args).await {
            eprintln!("flock cli error: {err}");
            std::process::exit(1);
        }
        return;
    }

    // Parse optional serve / node flags
    let mut i = if matches!(args.first().map(|s| s.as_str()), Some("serve" | "node")) {
        1
    } else {
        0
    };
    while i < args.len() {
        match args[i].as_str() {
            "--host" if i + 1 < args.len() => {
                host = args[i + 1].clone();
                i += 2;
            }
            "--port" if i + 1 < args.len() => {
                if let Ok(p) = args[i + 1].parse::<u16>() {
                    port = p;
                }
                i += 2;
            }
            "--token" if i + 1 < args.len() => {
                let t = args[i + 1].trim().to_string();
                auth_token = if t.is_empty() { None } else { Some(t) };
                i += 2;
            }
            "--web-dir" if i + 1 < args.len() => {
                let d = args[i + 1].trim().to_string();
                web_dir = if d.is_empty() {
                    None
                } else {
                    Some(PathBuf::from(d))
                };
                i += 2;
            }
            "--hub" if i + 1 < args.len() => {
                let h = args[i + 1].trim().to_string();
                hub_url = if h.is_empty() { None } else { Some(h) };
                i += 2;
            }
            "--hub-token" if i + 1 < args.len() => {
                let t = args[i + 1].trim().to_string();
                hub_token = if t.is_empty() { None } else { Some(t) };
                i += 2;
            }
            "--name" | "--node-name" if i + 1 < args.len() => {
                let n = args[i + 1].trim().to_string();
                node_name = if n.is_empty() { None } else { Some(n) };
                i += 2;
            }
            "--node-id" if i + 1 < args.len() => {
                let id = args[i + 1].trim().to_string();
                node_id = if id.is_empty() { None } else { Some(id) };
                i += 2;
            }
            "--workdir" if i + 1 < args.len() => {
                let w = args[i + 1].trim().to_string();
                node_workdir = if w.is_empty() { None } else { Some(w) };
                i += 2;
            }
            _ => i += 1,
        }
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "flock_daemon=info".into()),
        )
        .init();

    let storage = Arc::new(
        Storage::open_default().expect("Failed to initialize SQLite storage"),
    );
    let manager = BotManager::new(storage.clone(), port);

    let effective_hub_token = hub_token.clone().or_else(|| auth_token.clone());

    if is_node_mode {
        let Some(target_hub) = hub_url else {
            eprintln!("Usage: flock-daemon node --hub <https://your-server> [--token <secret>] [--name <macbook>] [--workdir <path>]");
            std::process::exit(1);
        };
        let cfg = node_client::NodeClientConfig {
            hub_url: target_hub,
            auth_token: effective_hub_token,
            node_id: node_id.unwrap_or_else(node_client::default_node_id),
            name: node_name.unwrap_or_else(node_client::default_node_display_name),
            default_workdir: node_client::resolve_node_workdir(node_workdir),
        };
        node_client::run_node_client_loop(cfg, manager).await;
        return;
    }

    // Optional hybrid mode: `flock-daemon serve --hub <url>` runs local Flock Desktop daemon
    // AND simultaneously registers this machine (e.g. Mac) as a remote DeviceNode on the cloud Hub.
    // It also attaches an UpstreamHubClient so local agents can discover sibling devices and
    // dispatch/message Bots on the Hub or other connected nodes via MCP.
    let mut hub = NodeHub::new(node_name.clone());
    if let Some(target_hub) = hub_url {
        let resolved_node_id = node_id.unwrap_or_else(node_client::default_node_id);
        let resolved_node_name = node_name
            .clone()
            .unwrap_or_else(node_client::default_node_display_name);
        let cfg = node_client::NodeClientConfig {
            hub_url: target_hub.clone(),
            auth_token: effective_hub_token.clone(),
            node_id: resolved_node_id.clone(),
            name: resolved_node_name.clone(),
            default_workdir: node_client::resolve_node_workdir(node_workdir),
        };
        hub = hub.with_upstream(crate::node_hub::UpstreamHubClient::new(
            target_hub,
            effective_hub_token,
            resolved_node_id,
            resolved_node_name,
        ));
        let node_mgr = manager.clone();
        tokio::spawn(async move {
            node_client::run_node_client_loop(cfg, node_mgr).await;
        });
    }

    manager.set_orchestration_relay(Arc::new(hub.clone())).await;
    manager.set_daemon_auth_token(auth_token.clone());
    {
        let outbox_mgr = manager.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(5));
            loop {
                ticker.tick().await;
                outbox_mgr.flush_orchestration_outbox_once().await;
            }
        });
    }

    let jobs = JobService::new(storage.clone());
    let channels = ChannelService::new(storage.clone(), manager.clone());
    channels.spawn_outbound_relay();
    imessage::spawn_imessage_bridge_loop(channels.clone());
    let scheduler = RoutineScheduler::new(storage, manager.clone());
    scheduler.clone().spawn_background_loop();
    manager.spawn_memory_tidy_scheduler();
    manager.spawn_idle_hibernation_loop();
    let usage = UsageService::new(manager.clone(), manager.events_sender());
    usage.spawn_background_poller();

    let resolved_web_dir = web_dir.filter(|p| p.is_dir());
    let app = build_router(AppState {
        manager,
        scheduler,
        hub,
        usage,
        jobs,
        channels,
        auth_token: auth_token.clone(),
        web_dir: resolved_web_dir.clone(),
    });

    let ip: IpAddr = host
        .parse()
        .unwrap_or_else(|_| IpAddr::from([127, 0, 0, 1]));
    let addr = SocketAddr::from((ip, port));
    info!(
        "flock-daemon v{} listening on http://{addr} (ws://{addr}/ws, mcp: http://{addr}/mcp, auth: {}, web_ui: {})",
        env!("CARGO_PKG_VERSION"),
        if auth_token.is_some() { "enabled" } else { "disabled" },
        resolved_web_dir
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "none".into())
    );

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind flock-daemon address");

    axum::serve(listener, app)
        .await
        .expect("flock-daemon server error");
}

async fn require_auth_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let Some(expected) = state.auth_token.as_deref() else {
        return next.run(req).await;
    };

    // Allow CORS preflight requests to pass through
    if req.method() == axum::http::Method::OPTIONS {
        return next.run(req).await;
    }

    // Check `Authorization: Bearer <token>` header
    if let Some(auth_header) = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(bearer) = auth_header.strip_prefix("Bearer ") {
            if bearer.trim() == expected {
                return next.run(req).await;
            }
        }
    }

    // Check `?token=<token>` query param (used by browser WebSocket connections)
    if let Some(query) = req.uri().query() {
        for pair in query.split('&') {
            if let Some(val) = pair.strip_prefix("token=") {
                if val == expected {
                    return next.run(req).await;
                }
            }
        }
    }

    (
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({
            "error": "Unauthorized: invalid or missing Flock access token"
        })),
    )
        .into_response()
}

pub fn build_router(state: AppState) -> Router {
    let web_dir = state.web_dir.clone();

    let protected = Router::new()
        .route("/mcp", post(mcp_handler))
        .route("/api/bots", get(list_bots_handler).post(create_bot_handler))
        .route("/api/bots/{id}/steps", get(list_bot_steps_handler))
        .route("/api/bots/{id}/steps/{step_id}", get(get_bot_step_handler))
        .route("/api/bots/{id}/model", patch(update_bot_model_handler))
        .route(
            "/api/bots/{id}/model-config",
            patch(update_bot_model_config_handler),
        )
        .route("/api/bots/{id}/sandbox", patch(update_bot_sandbox_handler))
        .route(
            "/api/bots/{id}/coordinator-mode",
            patch(update_bot_coordinator_mode_handler),
        )
        .route("/api/bots/{id}/branches", get(list_bot_branches_handler))
        .route("/api/bots/{id}/branch", post(checkout_bot_branch_handler))
        .route("/api/bots/{id}/message", post(message_bot_handler))
        .route("/api/bots/{id}/steer", post(steer_bot_handler))
        .route("/api/bots/{id}/compact", post(compact_bot_handler))
        .route("/api/bots/{id}/hibernate", post(hibernate_bot_handler))
        .route("/api/bots/{id}/prewarm", post(prewarm_bot_handler))
        .route("/api/bots/{id}/dispatches", get(list_bot_dispatches_handler))
        .route("/api/dispatches/{id}/send", post(send_dispatch_follow_up_handler))
        .route(
            "/api/bots/{id}/queue",
            axum::routing::delete(clear_queue_handler),
        )
        .route(
            "/api/bots/{id}/queue/{item_id}",
            patch(update_queued_prompt_handler).delete(remove_queued_prompt_handler),
        )
        .route(
            "/api/bots/{id}/queue/{item_id}/send",
            post(send_queued_prompt_now_handler),
        )
        .route("/api/orchestration/send", post(orchestration_send_handler))
        .route("/api/orchestration/reply", post(orchestration_reply_handler))
        .route(
            "/api/orchestration/deliver",
            post(orchestration_deliver_handler),
        )
        .route(
            "/api/orchestration/messages/{id}",
            get(orchestration_get_message_handler),
        )
        .route(
            "/api/orchestration/inbox/{id}",
            get(orchestration_inbox_handler),
        )
        .route(
            "/api/bots/{id}/attachments",
            post(upload_attachment_handler)
                .layer(axum::extract::DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
        .route(
            "/api/bots/{id}/checkpoints/{checkpoint_id}/rewind",
            post(rewind_checkpoint_handler),
        )
        .route("/api/bots/{id}/diff", get(diff_bot_handler))
        .route("/api/bots/{id}/diff/comment", post(diff_comment_handler))
        .route("/api/bots/{id}/merge", post(merge_bot_handler))
        .route("/api/bots/{id}/pr", post(create_pr_handler))
        .route("/api/bots/{id}/verify", post(verify_bot_handler))
        .route("/api/bots/{id}/trace", get(visual_trace_handler))
        .route(
            "/api/bots/{id}/highlights",
            post(add_highlight_handler).delete(clear_highlights_handler),
        )
        .route("/api/bots/{id}/files", get(list_files_handler))
        .route(
            "/api/bots/{id}/files/content",
            get(read_file_handler)
                .put(write_file_handler)
                .delete(delete_file_handler),
        )
        .route("/api/bots/{id}/files/rename", post(rename_file_handler))
        .route("/api/bots/{id}/files/mkdir", post(mkdir_handler))
        .route("/api/bots/{id}/files/search", get(search_files_handler))
        .route("/api/bots/{id}/memory", get(get_bot_memory_handler))
        .route(
            "/api/bots/{id}/memory/file",
            axum::routing::put(write_bot_memory_file_handler)
                .delete(delete_bot_memory_file_handler),
        )
        .route("/api/bots/{id}/memory/tidy", post(tidy_bot_memory_handler))
        .route(
            "/api/bots/{id}/memory/history",
            get(list_bot_memory_history_handler),
        )
        .route("/api/bots/{id}/memory/undo", post(undo_bot_memory_handler))
        .route("/api/bots/{id}/browser/navigate", post(browser_navigate_handler))
        .route("/api/bots/{id}/browser/interact", post(browser_interact_handler))
        .route("/api/bots/{id}/browser/errors", get(browser_errors_handler))
        .route(
            "/api/routines",
            get(list_routines_handler).post(create_routine_handler),
        )
        .route(
            "/api/routines/{id}",
            patch(update_routine_handler).delete(delete_routine_handler),
        )
        .route("/api/routines/{id}/run", post(run_routine_handler))
        .route("/api/routines/{id}/runs", get(list_routine_runs_handler))
        .route(
            "/api/jobs",
            get(list_jobs_handler).post(create_job_handler),
        )
        .route(
            "/api/jobs/{id}",
            patch(update_job_handler).delete(delete_job_handler),
        )
        .route("/api/jobs/{id}/dispatch", post(dispatch_job_handler))
        .route(
            "/api/job-sources",
            get(list_job_sources_handler).post(create_job_source_handler),
        )
        .route(
            "/api/job-sources/{id}",
            patch(update_job_source_handler).delete(delete_job_source_handler),
        )
        .route(
            "/api/mcp-servers",
            get(list_mcp_servers_handler).post(create_mcp_server_handler),
        )
        .route(
            "/api/mcp-servers/json",
            get(get_mcp_json_handler).put(put_mcp_json_handler),
        )
        .route(
            "/api/mcp-servers/{id}",
            patch(update_mcp_server_handler).delete(delete_mcp_server_handler),
        )
        .route("/api/mcp-servers/{id}/probe", post(probe_mcp_server_handler))
        .route(
            "/api/skills",
            get(list_skills_handler).post(create_skill_handler),
        )
        .route(
            "/api/skills/{id}",
            patch(update_skill_handler).delete(delete_skill_handler),
        )
        .route(
            "/api/settings",
            get(get_settings_handler).patch(update_settings_handler),
        )
        .route("/api/runtimes", get(list_runtimes_handler))
        .route("/api/usage", get(get_usage_handler))
        .route("/api/usage/refresh", post(refresh_usage_handler))
        .route("/api/nodes", get(list_nodes_handler))
        .route(
            "/api/channels",
            get(list_channels_handler).post(create_channel_handler),
        )
        .route(
            "/api/channels/{id}",
            patch(update_channel_handler).delete(delete_channel_handler),
        )
        .route(
            "/api/channels/{id}/bindings",
            get(list_channel_bindings_handler),
        )
        .route(
            "/api/channels/{id}/bindings/{chat_id}",
            axum::routing::delete(delete_channel_binding_handler),
        )
        .route("/api/fs/dirs", get(list_dirs_handler))
        .route("/api/workspace/info", get(workspace_info_handler))
        .route("/ws", get(ws_handler))
        .route("/ws/node", get(ws_node_handler))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_auth_middleware,
        ));

    let mut router = Router::new()
        .route("/health", get(health_handler))
        .route("/api/health", get(health_handler))
        .route("/api/channels/{id}/inbound", post(webhook_inbound_handler))
        .route(
            "/api/channels/{id}/wecom",
            get(wecom_verify_handler).post(wecom_inbound_handler),
        )
        .merge(protected);

    if let Some(dir) = web_dir {
        let index = dir.join("index.html");
        router = router.fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)));
    }

    router.layer(CorsLayer::permissive()).with_state(state)
}

#[derive(Deserialize)]
struct RuntimesQuery {
    refresh: Option<bool>,
}

async fn list_runtimes_handler(Query(q): Query<RuntimesQuery>) -> impl IntoResponse {
    let force_refresh = q.refresh.unwrap_or(false);
    let list = tokio::task::spawn_blocking(move || {
        runtimes::detect_runtimes_with_refresh(force_refresh)
    })
    .await
    .unwrap_or_default();
    Json(list)
}

#[derive(Deserialize)]
struct WorkspaceInfoQuery {
    path: Option<String>,
}

async fn workspace_info_handler(Query(q): Query<WorkspaceInfoQuery>) -> impl IntoResponse {
    let info = tokio::task::spawn_blocking(move || {
        workspace::inspect_workspace_git_info(q.path.as_deref())
    })
    .await
    .unwrap_or_else(|_| crate::protocol::WorkspaceGitInfo {
        path: ".".into(),
        folder_name: ".".into(),
        is_git_repo: false,
        branch: None,
    });
    Json(info)
}

#[derive(Deserialize)]
struct UpdateSettingsBody {
    max_concurrency: Option<usize>,
    idle_hibernate_minutes: Option<usize>,
    acp_idle_timeout_secs: Option<usize>,
}

async fn get_settings_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(serde_json::json!({
        "max_concurrency": state.manager.max_concurrency(),
        "idle_hibernate_minutes": state.manager.idle_hibernate_minutes(),
        "acp_idle_timeout_secs": state.manager.acp_idle_timeout_secs(),
        "acp_pool": state.manager.pool_stats(),
        "chrome_available": cdp::find_chrome_binary().is_some(),
        "version": env!("CARGO_PKG_VERSION"),
        "auth_required": state.auth_token.is_some(),
        "web_ui_served": state.web_dir.is_some(),
    }))
}

async fn update_settings_handler(
    State(state): State<AppState>,
    Json(body): Json<UpdateSettingsBody>,
) -> impl IntoResponse {
    if let Some(limit) = body.max_concurrency {
        state.manager.set_max_concurrency(limit).await;
    }
    if let Some(mins) = body.idle_hibernate_minutes {
        state.manager.set_idle_hibernate_minutes(mins);
    }
    if let Some(secs) = body.acp_idle_timeout_secs {
        state.manager.set_acp_idle_timeout_secs(secs);
    }
    Json(serde_json::json!({
        "max_concurrency": state.manager.max_concurrency(),
        "idle_hibernate_minutes": state.manager.idle_hibernate_minutes(),
        "acp_idle_timeout_secs": state.manager.acp_idle_timeout_secs(),
        "acp_pool": state.manager.pool_stats(),
        "chrome_available": cdp::find_chrome_binary().is_some(),
        "version": env!("CARGO_PKG_VERSION"),
        "auth_required": state.auth_token.is_some(),
        "web_ui_served": state.web_dir.is_some(),
    }))
}

async fn health_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "service": "flock-daemon",
        "version": env!("CARGO_PKG_VERSION"),
        "chrome_available": cdp::find_chrome_binary().is_some(),
        "max_concurrency": state.manager.max_concurrency(),
        "idle_hibernate_minutes": state.manager.idle_hibernate_minutes(),
        "acp_idle_timeout_secs": state.manager.acp_idle_timeout_secs(),
        "acp_pool": state.manager.pool_stats(),
        "mcp_endpoint": "/mcp",
        "auth_required": state.auth_token.is_some(),
        "web_ui_served": state.web_dir.is_some(),
    }))
}

async fn mcp_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Json(req): Json<McpRequest>,
) -> impl IntoResponse {
    Json(handle_mcp_request(&manager, &hub, req).await)
}

async fn list_nodes_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
) -> impl IntoResponse {
    let local_count = manager.list_bots().await.len();
    Json(hub.list_nodes(local_count).await)
}

async fn list_bots_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
) -> impl IntoResponse {
    let mut bots = manager
        .list_bots_windowed(steps_window::DEFAULT_STEPS_WINDOW_LIMIT)
        .await;
    bots.extend(hub.list_remote_bots().await);
    bots.sort_by_key(|b| std::cmp::Reverse(b.created_at));
    Json(bots)
}

#[derive(Deserialize)]
struct BotStepsQuery {
    before: Option<String>,
    limit: Option<usize>,
}

async fn list_bot_steps_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(id): Path<String>,
    Query(query): Query<BotStepsQuery>,
) -> impl IntoResponse {
    let limit = query.limit.unwrap_or(60);
    if let Some(node_id) = hub.find_bot_node(&id).await {
        return match hub
            .rpc(
                &node_id,
                "list_bot_steps",
                serde_json::json!({ "bot_id": id, "before": query.before, "limit": limit }),
            )
            .await
        {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }
    match manager
        .list_bot_steps(&id, query.before.as_deref(), limit)
        .await
    {
        Ok(page) => (StatusCode::OK, Json(serde_json::to_value(page).unwrap())).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn get_bot_step_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path((id, step_id)): Path<(String, String)>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&id).await {
        return match hub
            .rpc(
                &node_id,
                "get_bot_step",
                serde_json::json!({ "bot_id": id, "step_id": step_id }),
            )
            .await
        {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }
    match manager.get_bot_step(&id, &step_id).await {
        Ok(step) => (StatusCode::OK, Json(serde_json::to_value(step).unwrap())).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn create_bot_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Json(mut req): Json<CreateBotRequest>,
) -> impl IntoResponse {
    match hub.resolve_target_node(req.node_id.as_deref()).await {
        Ok(Some(remote_node_id)) => {
            manager.enrich_remote_create_request(&mut req).await;
            let payload = serde_json::to_value(&req).unwrap_or(serde_json::Value::Null);
            match hub.rpc(&remote_node_id, "create_bot", payload).await {
                Ok(mut val) => {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("node_id".into(), serde_json::json!(remote_node_id));
                    }
                    (StatusCode::CREATED, Json(val)).into_response()
                }
                Err(err) => (
                    StatusCode::BAD_GATEWAY,
                    Json(serde_json::json!({ "error": err })),
                )
                    .into_response(),
            }
        }
        Ok(None) => match manager.create_bot(req).await {
            Ok(bot) => (
                StatusCode::CREATED,
                Json(
                    serde_json::to_value(steps_window::window_bot_state(
                        &bot,
                        steps_window::DEFAULT_STEPS_WINDOW_LIMIT,
                    ))
                    .unwrap(),
                ),
            )
                .into_response(),
            Err(err) => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        },
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct UpdateBotModelBody {
    model: Option<String>,
}

async fn update_bot_model_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<UpdateBotModelBody>,
) -> impl IntoResponse {
    match manager.update_bot_model(&bot_id, body.model).await {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct UpdateBotModelConfigBody {
    /// 0 clears override (back to Auto); positive value sets explicit context window.
    #[serde(default)]
    context_window: Option<u64>,
    #[serde(default)]
    reasoning_effort: Option<crate::protocol::ReasoningEffort>,
    /// Dynamic ACP `session/set_config_option` values (e.g. `{"context":"1m","reasoning_effort":"medium","fast":"true"}`).
    #[serde(default)]
    config_options: Option<std::collections::BTreeMap<String, String>>,
}

async fn update_bot_model_config_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<UpdateBotModelConfigBody>,
) -> impl IntoResponse {
    match manager
        .update_bot_model_config(
            &bot_id,
            body.context_window,
            body.reasoning_effort,
            body.config_options,
        )
        .await
    {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => {
            let status = if err.starts_with("Bot not found:") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            (status, Json(serde_json::json!({ "error": err }))).into_response()
        }
    }
}

#[derive(Deserialize)]
struct UpdateBotSandboxBody {
    sandbox_mode: crate::protocol::SandboxMode,
}

async fn update_bot_sandbox_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<UpdateBotSandboxBody>,
) -> impl IntoResponse {
    match manager.update_bot_sandbox(&bot_id, body.sandbox_mode).await {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct UpdateBotCoordinatorModeBody {
    coordinator_mode: crate::protocol::CoordinatorMode,
}

async fn update_bot_coordinator_mode_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<UpdateBotCoordinatorModeBody>,
) -> impl IntoResponse {
    match manager
        .update_bot_coordinator_mode(&bot_id, body.coordinator_mode)
        .await
    {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn list_bot_branches_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    match manager.list_bot_branches(&bot_id).await {
        Ok(branches) => {
            (StatusCode::OK, Json(serde_json::json!({ "branches": branches }))).into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct CheckoutBranchBody {
    branch: String,
    #[serde(default)]
    create: bool,
}

async fn checkout_bot_branch_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<CheckoutBranchBody>,
) -> impl IntoResponse {
    match manager
        .checkout_bot_branch(&bot_id, body.branch, body.create)
        .await
    {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct MessageBotBody {
    from_bot_id: Option<String>,
    text: String,
    #[serde(default)]
    reply_to_step_id: Option<String>,
}

async fn message_bot_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Json(body): Json<MessageBotBody>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "send_message",
                serde_json::json!({
                    "bot_id": bot_id,
                    "text": body.text,
                    "reply_to_step_id": body.reply_to_step_id,
                }),
            )
            .await
        {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }
    let result = if body.from_bot_id.is_none() && body.reply_to_step_id.is_some() {
        manager
            .send_message_with_options(&bot_id, body.text, vec![], body.reply_to_step_id)
            .await
    } else {
        manager
            .message_bot(body.from_bot_id.as_deref(), &bot_id, body.text)
            .await
    };
    match result {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct SteerBotBody {
    text: String,
}

async fn steer_bot_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Json(body): Json<SteerBotBody>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "steer_bot",
                serde_json::json!({ "bot_id": bot_id, "text": body.text }),
            )
            .await
        {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }
    match manager.steer_bot(&bot_id, body.text).await {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn compact_bot_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "compact_bot",
                serde_json::json!({ "bot_id": bot_id }),
            )
            .await
        {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }
    match manager.compact_bot(&bot_id).await {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn clear_queue_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    match manager.clear_queued_prompts(&bot_id).await {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct UpdateQueuedPromptBody {
    text: String,
}

async fn update_queued_prompt_handler(
    State(manager): State<BotManager>,
    Path((bot_id, item_id)): Path<(String, String)>,
    Json(body): Json<UpdateQueuedPromptBody>,
) -> impl IntoResponse {
    match manager
        .update_queued_prompt(&bot_id, &item_id, body.text)
        .await
    {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn remove_queued_prompt_handler(
    State(manager): State<BotManager>,
    Path((bot_id, item_id)): Path<(String, String)>,
) -> impl IntoResponse {
    match manager.remove_queued_prompt(&bot_id, &item_id).await {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn send_queued_prompt_now_handler(
    State(manager): State<BotManager>,
    Path((bot_id, item_id)): Path<(String, String)>,
) -> impl IntoResponse {
    match manager.send_queued_prompt_now(&bot_id, &item_id).await {
        Ok(bot) => (StatusCode::OK, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn orchestration_send_handler(
    State(manager): State<BotManager>,
    Json(req): Json<OrchestrationSendRequest>,
) -> impl IntoResponse {
    match manager.send_orchestration_message(req).await {
        Ok(msg) => (StatusCode::OK, Json(serde_json::to_value(msg).unwrap())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn orchestration_reply_handler(
    State(manager): State<BotManager>,
    Json(req): Json<OrchestrationReplyRequest>,
) -> impl IntoResponse {
    match manager.reply_orchestration_message(req).await {
        Ok(msg) => (StatusCode::OK, Json(serde_json::to_value(msg).unwrap())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct InboxQuery {
    pending_only: Option<bool>,
    limit: Option<usize>,
}

async fn orchestration_inbox_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Query(query): Query<InboxQuery>,
) -> impl IntoResponse {
    let pending_only = query.pending_only.unwrap_or(false);
    let limit = query.limit.unwrap_or(50);
    match manager.list_inbox(&bot_id, pending_only, limit).await {
        Ok(messages) => (
            StatusCode::OK,
            Json(serde_json::json!({ "messages": messages })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn orchestration_deliver_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Json(msg): Json<protocol::OrchestrationMessage>,
) -> impl IntoResponse {
    if manager.get_bot(&msg.to_bot_id).await.is_some() {
        return match manager.deliver_incoming_orchestration_message(msg).await {
            Ok(inserted) => (
                StatusCode::OK,
                Json(serde_json::json!({ "ok": true, "inserted": inserted })),
            )
                .into_response(),
            Err(err) => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }
    if let Some(target_node) = hub.find_bot_node(&msg.to_bot_id).await {
        let payload = serde_json::to_value(&msg).unwrap_or(serde_json::Value::Null);
        return match hub.rpc(&target_node, "orchestration_deliver", payload).await {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }
    (
        StatusCode::NOT_FOUND,
        Json(serde_json::json!({ "error": format!("Target Bot not found: {}", msg.to_bot_id) })),
    )
        .into_response()
}

async fn orchestration_get_message_handler(
    State(manager): State<BotManager>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match manager.storage().get_orchestration_message(&id) {
        Ok(Some(msg)) => (StatusCode::OK, Json(serde_json::to_value(msg).unwrap())).into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Orchestration message not found: {id}") })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn upload_attachment_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Json(req): Json<protocol::UploadAttachmentRequest>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "upload_attachment",
                serde_json::json!({
                    "bot_id": bot_id,
                    "filename": req.filename,
                    "mime_type": req.mime_type,
                    "data_base64": req.data_base64,
                }),
            )
            .await
        {
            Ok(res) => (StatusCode::CREATED, Json(res)).into_response(),
            Err(err) if err.contains("not found") => (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }

    match manager.upload_attachment(&bot_id, req).await {
        Ok(res) => (StatusCode::CREATED, Json(res)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn rewind_checkpoint_handler(
    State(manager): State<BotManager>,
    Path((bot_id, checkpoint_id)): Path<(String, String)>,
) -> impl IntoResponse {
    match manager.rewind_to_checkpoint(&bot_id, &checkpoint_id).await {
        Ok(bot) => (StatusCode::OK, Json(bot)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn diff_bot_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(&node_id, "get_diff", serde_json::json!({ "bot_id": bot_id }))
            .await
        {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }
    match manager.get_diff(&bot_id).await {
        Ok(diff) => (StatusCode::OK, Json(diff)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn diff_comment_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(req): Json<DiffCommentRequest>,
) -> impl IntoResponse {
    match manager.send_diff_comment(&bot_id, req).await {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn list_routines_handler(State(scheduler): State<RoutineScheduler>) -> impl IntoResponse {
    match scheduler.list() {
        Ok(list) => (StatusCode::OK, Json(list)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn create_routine_handler(
    State(scheduler): State<RoutineScheduler>,
    Json(req): Json<CreateRoutineRequest>,
) -> impl IntoResponse {
    match scheduler.create(req) {
        Ok(r) => (StatusCode::CREATED, Json(r)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn update_routine_handler(
    State(scheduler): State<RoutineScheduler>,
    Path(id): Path<String>,
    Json(body): Json<protocol::UpdateRoutineRequest>,
) -> impl IntoResponse {
    match scheduler.update(&id, body) {
        Ok(r) => (StatusCode::OK, Json(r)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn delete_routine_handler(
    State(scheduler): State<RoutineScheduler>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match scheduler.delete(&id) {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn run_routine_handler(
    State(scheduler): State<RoutineScheduler>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match scheduler.run_now(&id).await {
        Ok(run) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "ok": true,
                "bot_id": run.bot_id,
                "run": run,
            })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn list_routine_runs_handler(
    State(scheduler): State<RoutineScheduler>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match scheduler.list_runs(&id) {
        Ok(runs) => (StatusCode::OK, Json(runs)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}


async fn merge_bot_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    match manager.merge_bot(&bot_id).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn create_pr_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    body: Option<Json<CreatePrRequest>>,
) -> impl IntoResponse {
    let req = body.map(|b| b.0).unwrap_or_default();
    match manager.create_pr(&bot_id, req).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn verify_bot_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    body: Option<Json<VerifyBotRequest>>,
) -> impl IntoResponse {
    let auto_fix = body.map(|b| b.0.auto_fix).unwrap_or(true);
    match manager.verify_bot(&bot_id, auto_fix).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn visual_trace_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    match manager.get_visual_trace(&bot_id).await {
        Ok(frames) => (StatusCode::OK, Json(frames)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct HighlightBody {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    label: String,
    color: Option<String>,
}

async fn add_highlight_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<HighlightBody>,
) -> impl IntoResponse {
    let rect = crate::protocol::NormalizedRect {
        x: body.x,
        y: body.y,
        width: body.width,
        height: body.height,
    };
    match manager
        .add_bot_highlight(
            &bot_id,
            rect,
            body.label,
            body.color.unwrap_or_else(|| "emerald".into()),
        )
        .await
    {
        Ok(hl) => (StatusCode::OK, Json(hl)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn clear_highlights_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    match manager.clear_bot_highlights(&bot_id).await {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct NavigateBody {
    url: String,
}

async fn browser_navigate_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<NavigateBody>,
) -> impl IntoResponse {
    match manager.set_preview_url(&bot_id, body.url).await {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn browser_interact_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(action): Json<BrowserAction>,
) -> impl IntoResponse {
    match manager.browser_interact(&bot_id, action).await {
        Ok(frame) => (
            StatusCode::OK,
            Json(serde_json::json!({ "ok": true, "frame_base64": frame })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn browser_errors_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    match manager.get_browser_errors(&bot_id).await {
        Ok(errors) => (StatusCode::OK, Json(serde_json::json!({ "errors": errors }))).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct WsQuery {
    active_bot_id: Option<String>,
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(query): Query<WsQuery>,
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, manager, hub, query.active_bot_id))
}

async fn ws_node_handler(
    ws: WebSocketUpgrade,
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
) -> impl IntoResponse {
    ws.max_message_size(32 * 1024 * 1024)
        .max_frame_size(32 * 1024 * 1024)
        .on_upgrade(move |socket| async move {
            hub.handle_node_socket(socket, manager).await;
        })
}

/// Returns true if `event` should be forwarded to a WS client whose active subscription
/// is `subscribed_bot_id` (`None` = no filter set yet, forward everything for compatibility).
fn should_forward_ws_event(event: &ServerEvent, subscribed_bot_id: Option<&str>) -> bool {
    let Some(target) = subscribed_bot_id else {
        return true;
    };
    match event {
        ServerEvent::BotStreamDraft { bot_id, .. }
        | ServerEvent::BotTerminalChunk { bot_id, .. }
        | ServerEvent::BotViewportFrame { bot_id, .. } => bot_id == target,
        _ => true,
    }
}

async fn handle_socket(
    socket: WebSocket,
    manager: BotManager,
    hub: NodeHub,
    active_bot_id: Option<String>,
) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = manager.subscribe();

    let mut all_bots = manager
        .list_bots_for_snapshot(active_bot_id.as_deref(), steps_window::DEFAULT_STEPS_WINDOW_LIMIT)
        .await;
    let local_count = all_bots.len();
    let remote_bots = hub.list_remote_bots().await;
    all_bots.extend(remote_bots.into_iter().map(|b| {
        let keep = match active_bot_id.as_deref() {
            Some(aid) if aid == b.id => steps_window::DEFAULT_STEPS_WINDOW_LIMIT,
            Some(_) => 0,
            None => steps_window::DEFAULT_STEPS_WINDOW_LIMIT,
        };
        steps_window::window_bot_state(&b, keep)
    }));
    all_bots.sort_by_key(|b| std::cmp::Reverse(b.created_at));

    let snapshot = ServerEvent::Snapshot {
        bots: all_bots,
        nodes: hub.list_nodes(local_count).await,
    };
    if let Ok(json) = serde_json::to_string(&snapshot) {
        let _ = sender.send(Message::Text(json.into())).await;
    }

    // Opt-in subscription filter: `None` means client has not sent `subscribe` yet (legacy mode).
    // Once client sends `{ "type": "subscribe", "bot_id": "..." }`, high-frequency stream events
    // are filtered to that Bot ID, and `viewed_counts` tracks it for early unviewed idle release.
    let sub_bot: std::sync::Arc<std::sync::Mutex<Option<String>>> =
        std::sync::Arc::new(std::sync::Mutex::new(None));
    let sub_bot_send = sub_bot.clone();
    let (direct_tx, mut direct_rx) = tokio::sync::mpsc::unbounded_channel::<ServerEvent>();

    let send_task = tokio::spawn(async move {
        loop {
            let event = tokio::select! {
                Some(direct) = direct_rx.recv() => direct,
                res = rx.recv() => match res {
                    Ok(ev) => ev,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                        warn!("WebSocket client lagged by {skipped} broadcast events; continuing");
                        continue;
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            };
            let active_filter = sub_bot_send.lock().ok().and_then(|g| g.clone());
            if !should_forward_ws_event(&event, active_filter.as_deref()) {
                continue;
            }
            let wire_event = match event {
                ServerEvent::BotUpdated { bot } => {
                    let is_background = active_filter
                        .as_deref()
                        .is_some_and(|aid| aid != bot.id);
                    if is_background && !bot.steps.is_empty() {
                        ServerEvent::BotUpdated {
                            bot: steps_window::window_bot_state(&bot, 0),
                        }
                    } else if bot.steps.len() > steps_window::DEFAULT_STEPS_WINDOW_LIMIT {
                        ServerEvent::BotUpdated {
                            bot: steps_window::window_bot_state(
                                &bot,
                                steps_window::DEFAULT_STEPS_WINDOW_LIMIT,
                            ),
                        }
                    } else {
                        ServerEvent::BotUpdated { bot }
                    }
                }
                other => other,
            };
            if let Ok(json) = serde_json::to_string(&wire_event) {
                if sender.send(Message::Text(json.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        if let Message::Text(text) = msg {
            match serde_json::from_str::<ClientCommand>(&text) {
                Ok(ClientCommand::Subscribe { bot_id }) => {
                    let prev = sub_bot
                        .lock()
                        .ok()
                        .and_then(|mut g| std::mem::replace(&mut *g, bot_id.clone()));
                    if let Some(old_id) = prev {
                        manager.mark_bot_unviewed(&old_id);
                    }
                    if let Some(new_id) = bot_id {
                        manager.mark_bot_viewed(&new_id);
                    }
                }
                Ok(cmd) => {
                    let cmd_name = serde_json::from_str::<serde_json::Value>(&text)
                        .ok()
                        .and_then(|v| v.get("type").and_then(|t| t.as_str()).map(String::from))
                        .unwrap_or_else(|| "command".into());
                    if let Err(err) = dispatch_command(&manager, &hub, cmd).await {
                        warn!("Command error ({cmd_name}): {err}");
                        let _ = direct_tx.send(ServerEvent::CommandError {
                            command: cmd_name,
                            error: err,
                        });
                    }
                }
                Err(err) => {
                    warn!("Invalid client command payload: {err}");
                    let _ = direct_tx.send(ServerEvent::CommandError {
                        command: "invalid".into(),
                        error: format!("Invalid command payload: {err}"),
                    });
                }
            }
        }
    }

    if let Some(old_id) = sub_bot.lock().ok().and_then(|mut g| g.take()) {
        manager.mark_bot_unviewed(&old_id);
    }
    send_task.abort();
}

async fn dispatch_command(
    manager: &BotManager,
    hub: &NodeHub,
    cmd: ClientCommand,
) -> Result<(), String> {
    match cmd {
        ClientCommand::Ping => Ok(()),
        ClientCommand::Subscribe { .. } => Ok(()),
        ClientCommand::CreateBot { request } => {
            if let Some(remote_node_id) = hub.resolve_target_node(request.node_id.as_deref()).await?
            {
                let payload = serde_json::to_value(&request).map_err(|e| e.to_string())?;
                hub.rpc(&remote_node_id, "create_bot", payload).await?;
                Ok(())
            } else {
                manager.create_bot(request).await?;
                Ok(())
            }
        }
        ClientCommand::SendMessage {
            bot_id,
            text,
            attachments,
            reply_to_step_id,
        } => {
            if let Some(node_id) = hub.find_bot_node(&bot_id).await {
                hub.rpc(
                    &node_id,
                    "send_message",
                    serde_json::json!({
                        "bot_id": bot_id,
                        "text": text,
                        "attachments": attachments,
                        "reply_to_step_id": reply_to_step_id,
                    }),
                )
                .await?;
                return Ok(());
            }
            manager
                .send_message_with_options(&bot_id, text, attachments, reply_to_step_id)
                .await
        }
        ClientCommand::SendTerminalInput { bot_id, data } => {
            if let Some(node_id) = hub.find_bot_node(&bot_id).await {
                hub.rpc(
                    &node_id,
                    "send_terminal_input",
                    serde_json::json!({ "bot_id": bot_id, "data": data }),
                )
                .await?;
                return Ok(());
            }
            manager.send_terminal_input(&bot_id, data).await
        }
        ClientCommand::ResizeTerminal { bot_id, cols, rows } => {
            if let Some(node_id) = hub.find_bot_node(&bot_id).await {
                hub.rpc(
                    &node_id,
                    "resize_terminal",
                    serde_json::json!({ "bot_id": bot_id, "cols": cols, "rows": rows }),
                )
                .await?;
                return Ok(());
            }
            manager.resize_terminal(&bot_id, cols, rows).await
        }
        ClientCommand::RespondApproval { bot_id, approve } => {
            if let Some(node_id) = hub.find_bot_node(&bot_id).await {
                hub.rpc(
                    &node_id,
                    "respond_approval",
                    serde_json::json!({ "bot_id": bot_id, "approve": approve }),
                )
                .await?;
                return Ok(());
            }
            manager.respond_approval(&bot_id, approve).await
        }
        ClientCommand::SendAnnotation {
            bot_id,
            rect,
            note,
            url,
            selector,
        } => {
            manager
                .send_annotation(&bot_id, rect, note, url, selector)
                .await?;
            Ok(())
        }
        ClientCommand::SetPreviewUrl { bot_id, url } => {
            manager.set_preview_url(&bot_id, url).await
        }
        ClientCommand::BrowserInteract {
            bot_id,
            interaction,
        } => {
            manager.browser_interact(&bot_id, interaction).await?;
            Ok(())
        }
        ClientCommand::StopBot { bot_id } => {
            if let Some(node_id) = hub.find_bot_node(&bot_id).await {
                hub.rpc(&node_id, "stop_bot", serde_json::json!({ "bot_id": bot_id }))
                    .await?;
                return Ok(());
            }
            manager.stop_bot(&bot_id).await
        }
        ClientCommand::SteerBot { bot_id, text } => {
            if let Some(node_id) = hub.find_bot_node(&bot_id).await {
                hub.rpc(
                    &node_id,
                    "steer_bot",
                    serde_json::json!({ "bot_id": bot_id, "text": text }),
                )
                .await?;
                return Ok(());
            }
            manager.steer_bot(&bot_id, text).await
        }
        ClientCommand::CompactBot { bot_id } => {
            if let Some(node_id) = hub.find_bot_node(&bot_id).await {
                hub.rpc(
                    &node_id,
                    "compact_bot",
                    serde_json::json!({ "bot_id": bot_id }),
                )
                .await?;
                return Ok(());
            }
            manager.compact_bot(&bot_id).await?;
            Ok(())
        }
        ClientCommand::RemoveBot { bot_id } => {
            if let Some(node_id) = hub.find_bot_node(&bot_id).await {
                hub.rpc(
                    &node_id,
                    "remove_bot",
                    serde_json::json!({ "bot_id": bot_id }),
                )
                .await?;
                return Ok(());
            }
            manager.remove_bot(&bot_id).await
        }
    }
}

async fn get_usage_handler(State(usage): State<UsageService>) -> impl IntoResponse {
    let snap = usage.get_or_fetch().await;
    (StatusCode::OK, Json(snap))
}

async fn refresh_usage_handler(State(usage): State<UsageService>) -> impl IntoResponse {
    let snap = usage.refresh(true).await;
    (StatusCode::OK, Json(snap))
}

#[derive(Deserialize)]
struct ListDispatchesQuery {
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct DispatchFollowUpBody {
    prompt: String,
    from_bot_id: Option<String>,
}

async fn hibernate_bot_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    match manager.hibernate_bot(&bot_id).await {
        Ok(hibernated) => (
            StatusCode::OK,
            Json(serde_json::json!({ "ok": true, "hibernated": hibernated })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn prewarm_bot_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    match manager.prewarm_bot(&bot_id).await {
        Ok(warmed) => (
            StatusCode::OK,
            Json(serde_json::json!({ "ok": true, "warmed": warmed })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn list_bot_dispatches_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Query(query): Query<ListDispatchesQuery>,
) -> impl IntoResponse {
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    match manager.list_bot_dispatches(&bot_id, limit).await {
        Ok(dispatches) => (
            StatusCode::OK,
            Json(serde_json::json!({ "dispatches": dispatches })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn send_dispatch_follow_up_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(target_id): Path<String>,
    Json(body): Json<DispatchFollowUpBody>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&target_id).await {
        return match hub
            .rpc(
                &node_id,
                "dispatch_send",
                serde_json::json!({
                    "target_id": target_id,
                    "prompt": body.prompt,
                    "from_bot_id": body.from_bot_id,
                }),
            )
            .await
        {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) if err.starts_with("CONFLICT:") => (
                StatusCode::CONFLICT,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
            Err(err) if err.contains("not found") => (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }

    match manager
        .claim_dispatch_follow_up(&target_id, body.prompt, body.from_bot_id)
        .await
    {
        Ok(dispatch) => (StatusCode::OK, Json(dispatch)).into_response(),
        Err(err) if err.starts_with("CONFLICT:") => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
        Err(err) if err.contains("not found") => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn server_auth_protects_api_and_allows_bearer_and_query_token() {
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::new(storage.clone(), 0);
        let jobs = JobService::new(storage.clone());
        let scheduler = RoutineScheduler::new(storage, manager.clone());
        let usage = UsageService::new(manager.clone(), manager.events_sender());
        let app = build_router(AppState {
            manager: manager.clone(),
            scheduler,
            hub: NodeHub::new(Some("Test Hub".into())),
            usage,
            jobs,
            channels: ChannelService::new(Arc::new(Storage::open_in_memory().unwrap()), manager.clone()),
            auth_token: Some("super-secret-token".into()),
            web_dir: None,
        });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        // /api/health is public and advertises auth_required: true
        let health: serde_json::Value = client
            .get(format!("{base}/api/health"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(health["auth_required"], serde_json::json!(true));

        // Unauthenticated /api/bots -> 401
        let unauth = client
            .get(format!("{base}/api/bots"))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // Bearer token -> 200
        let bearer = client
            .get(format!("{base}/api/bots"))
            .header(header::AUTHORIZATION, "Bearer super-secret-token")
            .send()
            .await
            .unwrap();
        assert_eq!(bearer.status(), StatusCode::OK);

        // Query ?token= -> 200
        let query = client
            .get(format!("{base}/api/bots?token=super-secret-token"))
            .send()
            .await
            .unwrap();
        assert_eq!(query.status(), StatusCode::OK);

        server.abort();
    }

    #[tokio::test]
    async fn hub_and_remote_node_reverse_tunnel_end_to_end() {
        // 1. Start Cloud Server Hub
        let hub_storage = Arc::new(Storage::open_in_memory().unwrap());
        let hub_manager = BotManager::new(hub_storage.clone(), 0);
        let hub_scheduler = RoutineScheduler::new(hub_storage.clone(), hub_manager.clone());
        let hub_usage = UsageService::new(hub_manager.clone(), hub_manager.events_sender());
        let hub = NodeHub::new(Some("Cloud Server".into()));
        let app = build_router(AppState {
            manager: hub_manager.clone(),
            scheduler: hub_scheduler,
            hub: hub.clone(),
            usage: hub_usage,
            jobs: JobService::new(hub_storage.clone()),
            channels: ChannelService::new(hub_storage.clone(), hub_manager.clone()),
            auth_token: Some("hub-secret".into()),
            web_dir: None,
        });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        // 2. Connect a simulated remote MacBook Pro DeviceNode over /ws/node
        let mac_storage = Arc::new(Storage::open_in_memory().unwrap());
        let mac_manager = BotManager::new(mac_storage, 0);
        let ws_url = node_client::build_node_ws_url(&format!("http://{addr}"), Some("hub-secret"));
        let mac_cfg = node_client::NodeClientConfig {
            hub_url: format!("http://{addr}"),
            auth_token: Some("hub-secret".into()),
            node_id: "macbook-pro".into(),
            name: "MacBook Pro".into(),
            default_workdir: Some("/tmp".into()),
        };
        let mac_mgr_clone = mac_manager.clone();
        let node_task = tokio::spawn(async move {
            let _ = node_client::run_node_session_once(&ws_url, &mac_cfg, mac_mgr_clone).await;
        });

        // Wait until remote node registers on the Hub
        let client = reqwest::Client::new();
        let base = format!("http://{addr}");
        let mut connected_nodes = Vec::new();
        for _ in 0..40 {
            let res: Vec<crate::protocol::DeviceNode> = client
                .get(format!("{base}/api/nodes"))
                .header(header::AUTHORIZATION, "Bearer hub-secret")
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            if res.len() >= 2 {
                connected_nodes = res;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert_eq!(connected_nodes.len(), 2, "Hub + remote MacBook Pro should both be listed");
        assert!(connected_nodes.iter().any(|n| n.id == "hub" && n.is_local));
        assert!(connected_nodes.iter().any(|n| n.id == "macbook-pro" && !n.is_local && n.online));

        // 3. Spawn a Bot on the remote MacBook Pro via Hub REST API (as iPhone would)
        let created: serde_json::Value = client
            .post(format!("{base}/api/bots"))
            .header(header::AUTHORIZATION, "Bearer hub-secret")
            .json(&serde_json::json!({
                "name": "Mac-Worker",
                "goal": "",
                "node_id": "macbook-pro",
                "runtime": "simulated",
                "allow_simulated": true,
                "repo_path": "/tmp",
                "enable_cdp": false
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let remote_bot_id = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["node_id"].as_str(), Some("macbook-pro"));
        assert_eq!(mac_manager.list_bots().await.len(), 1);
        assert_eq!(hub_manager.list_bots().await.len(), 0);

        // Wait for mirrored BotUpdated to appear in Hub's merged /api/bots
        let mut mirrored = false;
        for _ in 0..30 {
            let all_bots: Vec<serde_json::Value> = client
                .get(format!("{base}/api/bots"))
                .header(header::AUTHORIZATION, "Bearer hub-secret")
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            if all_bots
                .iter()
                .any(|b| b["id"].as_str() == Some(remote_bot_id.as_str()) && b["node_id"].as_str() == Some("macbook-pro"))
            {
                mirrored = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(mirrored, "Remote bot should be mirrored into Hub /api/bots");

        // 4. Verify MCP flock_list_nodes sees both devices
        let mcp_nodes: serde_json::Value = client
            .post(format!("{base}/mcp"))
            .header(header::AUTHORIZATION, "Bearer hub-secret")
            .json(&serde_json::json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": { "name": "flock_list_nodes", "arguments": {} }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let nodes_text = mcp_nodes
            .pointer("/result/content/0/text")
            .and_then(|v| v.as_str())
            .unwrap();
        assert!(nodes_text.contains("macbook-pro"));
        assert!(nodes_text.contains("Cloud Server"));

        // 5. Verify Hub transparently routes /api/bots/{id}/message to the remote MacBook node
        let msg_res = client
            .post(format!("{base}/api/bots/{remote_bot_id}/message"))
            .header(header::AUTHORIZATION, "Bearer hub-secret")
            .json(&serde_json::json!({ "text": "Run iOS unit tests" }))
            .send()
            .await
            .unwrap();
        assert_eq!(msg_res.status(), StatusCode::OK);

        node_task.abort();
        server.abort();
    }

    #[tokio::test]
    async fn t8_3_coordinator_mode_default_patch_switch_and_acp_guard_contract() {
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::new(storage.clone(), 17420);
        let scheduler = RoutineScheduler::new(storage, manager.clone());
        let usage = UsageService::new(manager.clone(), manager.events_sender());
        let hub = NodeHub::new(Some("Contract Hub".into()));
        let app = build_router(AppState {
            manager: manager.clone(),
            scheduler,
            hub,
            usage,
            jobs: JobService::new(Arc::new(Storage::open_in_memory().unwrap())),
            channels: ChannelService::new(Arc::new(Storage::open_in_memory().unwrap()), manager.clone()),
            auth_token: Some("contract-secret".into()),
            web_dir: None,
        });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let base = format!("http://{addr}");

        // 1. Default Lead Bot on origin/main must default to CoordinatorMode::Strict
        let created: serde_json::Value = client
            .post(format!("{base}/api/bots"))
            .header(header::AUTHORIZATION, "Bearer contract-secret")
            .json(&serde_json::json!({
                "name": "Lead-Contract",
                "goal": "",
                "runtime": "simulated",
                "allow_simulated": true,
                "repo_path": "/tmp",
                "enable_cdp": false
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let bot_id = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["coordinator_mode"].as_str(), Some("strict"));
        assert_eq!(
            crate::protocol::CoordinatorMode::from_str("unknown_mode"),
            crate::protocol::CoordinatorMode::Strict
        );

        // 2. PATCH /api/bots/{id}/coordinator-mode switches cleanly across all 3 modes
        for target_mode in ["direct", "coordinator_first", "strict"] {
            let res = client
                .patch(format!("{base}/api/bots/{bot_id}/coordinator-mode"))
                .header(header::AUTHORIZATION, "Bearer contract-secret")
                .json(&serde_json::json!({ "coordinator_mode": target_mode }))
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let bots: Vec<serde_json::Value> = client
                .get(format!("{base}/api/bots"))
                .header(header::AUTHORIZATION, "Bearer contract-secret")
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            let found = bots
                .iter()
                .find(|b| b["id"].as_str() == Some(bot_id.as_str()))
                .unwrap();
            assert_eq!(found["coordinator_mode"].as_str(), Some(target_mode));
        }

        // 3. ACP Strict Manager guard always allows Flock orchestration MCP tools & blocks edits/builds/internal subagents
        for allowed in [
            serde_json::json!({ "toolCall": { "title": "flock_spawn_bot", "kind": "mcp" } }),
            serde_json::json!({ "toolCall": { "title": "flock_list_nodes", "kind": "mcp" } }),
            serde_json::json!({ "toolCall": { "title": "mcp__flock__flock_reply_message", "kind": "mcp" } }),
            serde_json::json!({ "toolCall": { "title": "flock-core", "kind": "mcp" } }),
        ] {
            assert!(
                crate::acp_session::is_strict_coordinator_blocked_tool(Some(&allowed)).is_none(),
                "Flock orchestration MCP tool must never be blocked: {allowed}"
            );
        }

        for blocked in [
            serde_json::json!({ "toolCall": { "title": "Edit src/main.rs", "kind": "edit" } }),
            serde_json::json!({ "toolCall": { "title": "apply_patch", "kind": "other" } }),
            serde_json::json!({ "toolCall": { "title": "Task subagent", "kind": "other" } }),
        ] {
            assert!(
                crate::acp_session::is_strict_coordinator_blocked_tool(Some(&blocked)).is_some(),
                "Direct edit/patch/internal subagent must be blocked in Strict mode: {blocked}"
            );
        }

        server.abort();
    }

    #[tokio::test]
    async fn cross_node_dispatch_send_conflict_and_offline_degrade() {
        let hub_storage = Arc::new(Storage::open_in_memory().unwrap());
        let hub_manager = BotManager::new(hub_storage.clone(), 0);
        let hub_scheduler = RoutineScheduler::new(hub_storage.clone(), hub_manager.clone());
        let hub_usage = UsageService::new(hub_manager.clone(), hub_manager.events_sender());
        let hub_jobs = JobService::new(hub_storage.clone());
        let hub = NodeHub::new(Some("Hub".into()));
        let app = build_router(AppState {
            manager: hub_manager.clone(),
            scheduler: hub_scheduler,
            hub: hub.clone(),
            usage: hub_usage,
            jobs: hub_jobs.clone(),
            channels: ChannelService::new(hub_storage.clone(), hub_manager.clone()),
            auth_token: Some("hub-secret".into()),
            web_dir: None,
        });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mac_storage = Arc::new(Storage::open_in_memory().unwrap());
        let mac_manager = BotManager::new(mac_storage, 0);
        let ws_url = node_client::build_node_ws_url(&format!("http://{addr}"), Some("hub-secret"));
        let mac_cfg = node_client::NodeClientConfig {
            hub_url: format!("http://{addr}"),
            auth_token: Some("hub-secret".into()),
            node_id: "mac-worker-node".into(),
            name: "Mac Worker".into(),
            default_workdir: Some("/tmp".into()),
        };
        let mac_mgr_clone = mac_manager.clone();
        let node_task = tokio::spawn(async move {
            let _ = node_client::run_node_session_once(&ws_url, &mac_cfg, mac_mgr_clone).await;
        });

        let client = reqwest::Client::new();
        let base = format!("http://{addr}");
        let mut online = false;
        for _ in 0..40 {
            let nodes: Vec<crate::protocol::DeviceNode> = client
                .get(format!("{base}/api/nodes"))
                .header(header::AUTHORIZATION, "Bearer hub-secret")
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            if nodes.iter().any(|n| n.id == "mac-worker-node" && n.online) {
                online = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        assert!(online, "remote node must register online");

        // 1. Create an idle Simulated worker on the remote node
        let remote_worker: serde_json::Value = client
            .post(format!("{base}/api/bots"))
            .header(header::AUTHORIZATION, "Bearer hub-secret")
            .json(&serde_json::json!({
                "name": "RemoteWorker",
                "goal": "",
                "runtime": "simulated",
                "allow_simulated": true,
                "node_id": "mac-worker-node",
                "repo_path": "/tmp",
                "enable_cdp": false
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let worker_id = remote_worker["id"].as_str().unwrap().to_string();

        // Wait for Hub bot cache to reflect remote worker
        let mut found_on_hub = false;
        for _ in 0..40 {
            if hub.find_bot_node(&worker_id).await.as_deref() == Some("mac-worker-node") {
                found_on_hub = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        assert!(found_on_hub, "hub must route remote worker id to mac-worker-node");

        // 2. Forward follow-up dispatch over Hub -> Node RPC
        let disp_res = client
            .post(format!("{base}/api/dispatches/{worker_id}/send"))
            .header(header::AUTHORIZATION, "Bearer hub-secret")
            .json(&serde_json::json!({ "prompt": "Run cross-node follow-up" }))
            .send()
            .await
            .unwrap();
        assert_eq!(disp_res.status(), StatusCode::OK);

        // 3. Competing follow-up while remote worker is active must return 409 CONFLICT
        let conflict_res = client
            .post(format!("{base}/api/dispatches/{worker_id}/send"))
            .header(header::AUTHORIZATION, "Bearer hub-secret")
            .json(&serde_json::json!({ "prompt": "Competing follow-up" }))
            .send()
            .await
            .unwrap();
        assert_eq!(conflict_res.status(), StatusCode::CONFLICT);

        // Wait for remote Simulated worker to finish cleanly
        let mut settled = false;
        for _ in 0..80 {
            if let Some(b) = mac_manager.get_bot(&worker_id).await {
                if !b.status.is_active() {
                    settled = true;
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(settled, "remote worker must complete cross-node follow-up without hanging");

        // 3b. Uploading a pasted image attachment via Hub forwards to remote node
        let tiny_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let att_res = client
            .post(format!("{base}/api/bots/{worker_id}/attachments"))
            .header(header::AUTHORIZATION, "Bearer hub-secret")
            .json(&serde_json::json!({
                "filename": "pasted.png",
                "mime_type": "image/png",
                "data_base64": tiny_png_b64
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(att_res.status(), StatusCode::CREATED);
        let att_body: serde_json::Value = att_res.json().await.unwrap();
        let saved_path = att_body["path"].as_str().unwrap_or("");
        assert!(
            std::path::Path::new(saved_path).is_file(),
            "attachment must be persisted on the owning remote node: {saved_path}"
        );

        // 4. Create a local Job and dispatch it to reuse the settled remote worker
        let job = hub_jobs
            .create_local_job(crate::jobs::CreateJobRequest {
                source_id: Some("local".into()),
                title: "Fix remote issue".into(),
                description: "Reuse RemoteWorker".into(),
                priority: Some("high".into()),
                labels: vec![],
            })
            .unwrap();
        let job_disp = client
            .post(format!("{base}/api/jobs/{}/dispatch", job.id))
            .header(header::AUTHORIZATION, "Bearer hub-secret")
            .json(&serde_json::json!({ "target_bot_id": worker_id }))
            .send()
            .await
            .unwrap();
        assert_eq!(job_disp.status(), StatusCode::OK);
        let job_body: serde_json::Value = job_disp.json().await.unwrap();
        assert_eq!(job_body["reused_bot_id"].as_str(), Some(worker_id.as_str()));
        assert_eq!(job_body["job"]["status"].as_str(), Some("in_progress"));
        assert_eq!(job_body["job"]["linked_bot_id"].as_str(), Some(worker_id.as_str()));

        // 5. Drop remote node connection and verify Hub stops routing to the offline worker
        node_task.abort();
        let mut detached = false;
        for _ in 0..40 {
            if hub.find_bot_node(&worker_id).await.is_none() {
                detached = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        assert!(detached, "offline node worker must no longer resolve as routable on Hub");

        server.abort();
    }
}
