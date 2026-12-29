mod acp_session;
mod bot_manager;
mod bot_memory;
mod cdp;
mod cli_parser;
mod extensions;
mod files;
mod guard;
mod hooks;
mod mcp;
mod node_client;
mod node_hub;
mod protocol;
mod reply;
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
    pub auth_token: Option<String>,
    pub web_dir: Option<PathBuf>,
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
        if let Err(err) = run_cli_subcommand(port, auth_token.as_deref(), &args).await {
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

async fn run_cli_subcommand(
    port: u16,
    auth_token: Option<&str>,
    args: &[String],
) -> Result<(), String> {
    let base = format!("http://127.0.0.1:{port}");
    let mut default_headers = reqwest::header::HeaderMap::new();
    if let Some(tok) = auth_token {
        if let Ok(val) = reqwest::header::HeaderValue::from_str(&format!("Bearer {tok}")) {
            default_headers.insert(reqwest::header::AUTHORIZATION, val);
        }
    }
    let client = reqwest::Client::builder()
        .default_headers(default_headers)
        .build()
        .map_err(|e| e.to_string())?;

    match args[0].as_str() {
        "ls" => {
            let txt = client
                .get(format!("{base}/api/bots"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "spawn" => {
            let goal = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon spawn <goal> --name <n> [--runtime <rt>] [--model <m>] [--repo <path>] [--parent <id>] [--after <id>]".to_string())?;
            let mut name: Option<String> = None;
            let mut runtime: Option<String> = None;
            let mut model: Option<String> = None;
            let mut repo_path: Option<String> = None;
            let mut parent_bot_id: Option<String> = std::env::var("FLOCK_BOT_ID").ok();
            let mut depends_on: Vec<String> = Vec::new();
            let mut i = 2;
            while i < args.len() {
                match args[i].as_str() {
                    "--name" if i + 1 < args.len() => {
                        name = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--runtime" | "-r" if i + 1 < args.len() => {
                        runtime = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--model" | "-m" if i + 1 < args.len() => {
                        model = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--repo" if i + 1 < args.len() => {
                        repo_path = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--parent" if i + 1 < args.len() => {
                        parent_bot_id = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--after" if i + 1 < args.len() => {
                        depends_on.push(args[i + 1].clone());
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            let name = name
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty())
                .ok_or_else(|| {
                    "Bot name is required. Usage: flock-daemon spawn <goal> --name <n> [--runtime <rt>] [--model <m>] [--repo <path>] [--parent <id>] [--after <id>]".to_string()
                })?;
            let body = serde_json::json!({
                "name": name,
                "goal": goal,
                "runtime": runtime,
                "model": model,
                "repo_path": repo_path,
                "parent_bot_id": parent_bot_id,
                "depends_on": depends_on,
            });
            let txt = client
                .post(format!("{base}/api/bots"))
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "msg" => {
            let bot_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon msg <bot_id> <message>".to_string())?;
            let text = args[2..].join(" ");
            if text.is_empty() {
                return Err("Usage: flock-daemon msg <bot_id> <message>".into());
            }
            let body = serde_json::json!({
                "from_bot_id": std::env::var("FLOCK_BOT_ID").ok(),
                "text": text,
            });
            let txt = client
                .post(format!("{base}/api/bots/{bot_id}/message"))
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "report-done" => {
            let mut outcome = "succeeded".to_string();
            let mut subject: Option<String> = None;
            let mut body_text = String::new();
            let mut dispatch_id: Option<String> = None;
            let mut to_bot_id: Option<String> = None;
            let from_bot_id: Option<String> = std::env::var("FLOCK_BOT_ID").ok();
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--outcome" if i + 1 < args.len() => {
                        outcome = args[i + 1].clone();
                        i += 2;
                    }
                    "--subject" if i + 1 < args.len() => {
                        subject = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--body" if i + 1 < args.len() => {
                        body_text = args[i + 1].clone();
                        i += 2;
                    }
                    "--dispatch-id" if i + 1 < args.len() => {
                        dispatch_id = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--to" if i + 1 < args.len() => {
                        to_bot_id = Some(args[i + 1].clone());
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            let payload = serde_json::json!({
                "to_bot_id": to_bot_id,
                "from_bot_id": from_bot_id,
                "kind": "worker_done",
                "outcome": outcome,
                "subject": subject,
                "body": body_text,
                "dispatch_id": dispatch_id,
            });
            let txt = client
                .post(format!("{base}/api/orchestration/send"))
                .json(&payload)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "ask" => {
            let question = args[1..].join(" ");
            if question.trim().is_empty() {
                return Err("Usage: flock-daemon ask <question>".into());
            }
            let payload = serde_json::json!({
                "from_bot_id": std::env::var("FLOCK_BOT_ID").ok(),
                "kind": "question",
                "body": question,
            });
            let txt = client
                .post(format!("{base}/api/orchestration/send"))
                .json(&payload)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "reply" => {
            let reply_to_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon reply <msg_id> <answer>".to_string())?;
            let answer = args[2..].join(" ");
            if answer.trim().is_empty() {
                return Err("Usage: flock-daemon reply <msg_id> <answer>".into());
            }
            let payload = serde_json::json!({
                "reply_to_id": reply_to_id,
                "from_bot_id": std::env::var("FLOCK_BOT_ID").ok(),
                "body": answer,
            });
            let txt = client
                .post(format!("{base}/api/orchestration/reply"))
                .json(&payload)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "inbox" => {
            let bot_id = args
                .get(1)
                .cloned()
                .or_else(|| std::env::var("FLOCK_BOT_ID").ok())
                .ok_or_else(|| "Usage: flock-daemon inbox [bot_id]".to_string())?;
            let txt = client
                .get(format!("{base}/api/orchestration/inbox/{bot_id}"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "diff" => {
            let bot_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon diff <bot_id>".to_string())?;
            let txt = client
                .get(format!("{base}/api/bots/{bot_id}/diff"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "merge" => {
            let bot_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon merge <bot_id>".to_string())?;
            let txt = client
                .post(format!("{base}/api/bots/{bot_id}/merge"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "pr" => {
            let bot_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon pr <bot_id>".to_string())?;
            let txt = client
                .post(format!("{base}/api/bots/{bot_id}/pr"))
                .json(&serde_json::json!({}))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        other => Err(format!(
            "Unknown subcommand `{other}`. Supported: serve, ls, spawn, msg, diff, merge, pr"
        )),
    }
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
            "/api/orchestration/inbox/{id}",
            get(orchestration_inbox_handler),
        )
        .route("/api/bots/{id}/attachments", post(upload_attachment_handler))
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
}

async fn get_settings_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(serde_json::json!({
        "max_concurrency": state.manager.max_concurrency(),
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
    Json(serde_json::json!({
        "max_concurrency": state.manager.max_concurrency(),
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
    Json(req): Json<CreateBotRequest>,
) -> impl IntoResponse {
    match hub.resolve_target_node(req.node_id.as_deref()).await {
        Ok(Some(remote_node_id)) => {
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
}

async fn update_bot_model_config_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<UpdateBotModelConfigBody>,
) -> impl IntoResponse {
    match manager
        .update_bot_model_config(&bot_id, body.context_window, body.reasoning_effort)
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

async fn upload_attachment_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(req): Json<protocol::UploadAttachmentRequest>,
) -> impl IntoResponse {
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

async fn list_mcp_servers_handler(State(manager): State<BotManager>) -> impl IntoResponse {
    Json(manager.list_mcp_servers())
}

async fn create_mcp_server_handler(
    State(manager): State<BotManager>,
    Json(req): Json<extensions::CreateMcpServerRequest>,
) -> impl IntoResponse {
    match manager.create_mcp_server(req) {
        Ok(srv) => (StatusCode::CREATED, Json(srv)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn update_mcp_server_handler(
    State(manager): State<BotManager>,
    Path(id): Path<String>,
    Json(body): Json<extensions::UpdateMcpServerRequest>,
) -> impl IntoResponse {
    match manager.update_mcp_server(&id, body) {
        Ok(srv) => (StatusCode::OK, Json(srv)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn get_mcp_json_handler(State(manager): State<BotManager>) -> impl IntoResponse {
    Json(manager.export_mcp_json())
}

async fn put_mcp_json_handler(
    State(manager): State<BotManager>,
    Json(doc): Json<serde_json::Value>,
) -> impl IntoResponse {
    match manager.replace_mcp_servers_from_json(doc) {
        Ok(list) => (StatusCode::OK, Json(list)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn probe_mcp_server_handler(
    State(manager): State<BotManager>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match manager.probe_mcp_server(&id).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn delete_mcp_server_handler(
    State(manager): State<BotManager>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match manager.delete_mcp_server(&id) {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct SkillsQuery {
    repo_path: Option<String>,
}

async fn list_skills_handler(
    State(manager): State<BotManager>,
    Query(q): Query<SkillsQuery>,
) -> impl IntoResponse {
    let rp = q.repo_path.filter(|s| !s.trim().is_empty()).map(std::path::PathBuf::from);
    Json(manager.list_skills(rp.as_ref()))
}

async fn create_skill_handler(
    State(manager): State<BotManager>,
    Json(req): Json<extensions::CreateSkillRequest>,
) -> impl IntoResponse {
    match manager.create_skill(req) {
        Ok(sk) => (StatusCode::CREATED, Json(sk)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn update_skill_handler(
    State(manager): State<BotManager>,
    Path(id): Path<String>,
    Json(req): Json<extensions::UpdateSkillRequest>,
) -> impl IntoResponse {
    match manager.update_skill(&id, req) {
        Ok(sk) => (StatusCode::OK, Json(sk)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn delete_skill_handler(
    State(manager): State<BotManager>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match manager.delete_skill(&id) {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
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

async fn list_files_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "list_files",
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
    let workdir = match manager.get_workdir(&bot_id).await {
        Ok(w) => w,
        Err(err) => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response()
        }
    };

    let tree_res = tokio::task::spawn_blocking(move || files::list_file_tree(&workdir))
        .await
        .unwrap_or_else(|e| Err(format!("File tree task failed: {e}")));
    match tree_res {
        Ok(tree) => (StatusCode::OK, Json(tree)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct FilePathQuery {
    path: String,
}

async fn read_file_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Query(query): Query<FilePathQuery>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "read_file",
                serde_json::json!({ "bot_id": bot_id, "path": query.path }),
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
    let (workdir, repo_path) = match manager.get_workdir_and_repo(&bot_id).await {
        Ok(pair) => pair,
        Err(err) => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response()
        }
    };

    let rel_path = query.path;
    let read_res = tokio::task::spawn_blocking(move || {
        files::read_workspace_file_with_fallback(&workdir, repo_path.as_deref(), &rel_path)
    })
    .await
    .unwrap_or_else(|e| Err(format!("File read task failed: {e}")));
    match read_res {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct WriteFileBody {
    path: String,
    content: String,
}

async fn write_file_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<WriteFileBody>,
) -> impl IntoResponse {
    let workdir = match manager.get_workdir(&bot_id).await {
        Ok(w) => w,
        Err(err) => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response()
        }
    };

    match files::write_workspace_file(&workdir, &body.path, &body.content) {
        Ok(bytes) => (
            StatusCode::OK,
            Json(serde_json::json!({ "ok": true, "bytes_written": bytes })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn delete_file_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Query(query): Query<FilePathQuery>,
) -> impl IntoResponse {
    let workdir = match manager.get_workdir(&bot_id).await {
        Ok(w) => w,
        Err(err) => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response()
        }
    };

    match files::delete_workspace_file(&workdir, &query.path) {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct WriteMemoryFileBody {
    path: String,
    content: String,
}

#[derive(Deserialize)]
struct OptionalMemoryPathQuery {
    path: Option<String>,
}

#[derive(Deserialize)]
struct DeleteMemoryFileBody {
    path: String,
}

#[derive(Deserialize)]
struct MemoryHistoryQuery {
    limit: Option<usize>,
}

#[derive(Deserialize, Default)]
struct UndoMemoryBody {
    history_id: Option<String>,
}

async fn get_bot_memory_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    let Some(bot) = manager.get_bot(&bot_id).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Bot '{bot_id}' not found") })),
        )
            .into_response();
    };
    match manager
        .memory()
        .get_snapshot(&bot.id, &bot.name, &bot.goal)
        .await
    {
        Ok(snapshot) => (StatusCode::OK, Json(snapshot)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn write_bot_memory_file_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<WriteMemoryFileBody>,
) -> impl IntoResponse {
    let Some(bot) = manager.get_bot(&bot_id).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Bot '{bot_id}' not found") })),
        )
            .into_response();
    };
    match manager
        .memory()
        .write_file(&bot.id, &bot.name, &bot.goal, &body.path, &body.content)
        .await
    {
        Ok(snapshot) => (StatusCode::OK, Json(snapshot)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn delete_bot_memory_file_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Query(query): Query<OptionalMemoryPathQuery>,
    body: Option<Json<DeleteMemoryFileBody>>,
) -> impl IntoResponse {
    let Some(bot) = manager.get_bot(&bot_id).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Bot '{bot_id}' not found") })),
        )
            .into_response();
    };
    let path = query
        .path
        .or_else(|| body.map(|Json(b)| b.path))
        .unwrap_or_default();
    if path.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Missing memory file path" })),
        )
            .into_response();
    }
    match manager
        .memory()
        .delete_file(&bot.id, &bot.name, &bot.goal, &path)
        .await
    {
        Ok(snapshot) => (StatusCode::OK, Json(snapshot)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn tidy_bot_memory_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    let Some(bot) = manager.get_bot(&bot_id).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Bot '{bot_id}' not found") })),
        )
            .into_response();
    };
    let res = manager
        .memory()
        .run_tidy(
            &bot.id,
            &bot.name,
            &bot.goal,
            bot.runtime,
            bot.model.as_deref(),
        )
        .await;
    (StatusCode::OK, Json(res)).into_response()
}

async fn list_bot_memory_history_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Query(query): Query<MemoryHistoryQuery>,
) -> impl IntoResponse {
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    match manager.memory().list_history(&bot_id, limit) {
        Ok(history) => (
            StatusCode::OK,
            Json(serde_json::json!({ "history": history })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn undo_bot_memory_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    body: Option<Json<UndoMemoryBody>>,
) -> impl IntoResponse {
    let Some(bot) = manager.get_bot(&bot_id).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Bot '{bot_id}' not found") })),
        )
            .into_response();
    };
    let history_id = body.and_then(|Json(b)| b.history_id);
    match manager
        .memory()
        .undo(&bot.id, &bot.name, &bot.goal, history_id.as_deref())
        .await
    {
        Ok(snapshot) => (StatusCode::OK, Json(snapshot)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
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

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, manager, hub))
}

async fn ws_node_handler(
    ws: WebSocketUpgrade,
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| async move {
        hub.handle_node_socket(socket, manager).await;
    })
}

async fn handle_socket(socket: WebSocket, manager: BotManager, hub: NodeHub) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = manager.subscribe();

    let mut all_bots = manager
        .list_bots_windowed(steps_window::DEFAULT_STEPS_WINDOW_LIMIT)
        .await;
    let local_count = all_bots.len();
    all_bots.extend(hub.list_remote_bots().await);
    all_bots.sort_by_key(|b| std::cmp::Reverse(b.created_at));

    let snapshot = ServerEvent::Snapshot {
        bots: all_bots,
        nodes: hub.list_nodes(local_count).await,
    };
    if let Ok(json) = serde_json::to_string(&snapshot) {
        let _ = sender.send(Message::Text(json.into())).await;
    }

    let send_task = tokio::spawn(async move {
        loop {
            let event = match rx.recv().await {
                Ok(ev) => ev,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                    warn!("WebSocket client lagged by {skipped} broadcast events; continuing");
                    continue;
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            };
            let wire_event = match event {
                ServerEvent::BotUpdated { bot } => {
                    if bot.steps.len() > steps_window::DEFAULT_STEPS_WINDOW_LIMIT {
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
                Ok(cmd) => {
                    if let Err(err) = dispatch_command(&manager, &hub, cmd).await {
                        warn!("Command error: {err}");
                    }
                }
                Err(err) => {
                    warn!("Invalid client command payload: {err}");
                }
            }
        }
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
    Path(target_id): Path<String>,
    Json(body): Json<DispatchFollowUpBody>,
) -> impl IntoResponse {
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
        let scheduler = RoutineScheduler::new(storage, manager.clone());
        let usage = UsageService::new(manager.clone(), manager.events_sender());
        let app = build_router(AppState {
            manager,
            scheduler,
            hub: NodeHub::new(Some("Test Hub".into())),
            usage,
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
        let hub_scheduler = RoutineScheduler::new(hub_storage, hub_manager.clone());
        let hub_usage = UsageService::new(hub_manager.clone(), hub_manager.events_sender());
        let hub = NodeHub::new(Some("Cloud Server".into()));
        let app = build_router(AppState {
            manager: hub_manager.clone(),
            scheduler: hub_scheduler,
            hub: hub.clone(),
            usage: hub_usage,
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
            manager,
            scheduler,
            hub,
            usage,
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
}
