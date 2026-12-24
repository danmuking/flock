mod bot_manager;
mod cdp;
mod cli_parser;
mod files;
mod guard;
mod mcp;
mod protocol;
mod sandbox;
mod storage;
mod vision;
mod workspace;

use std::net::SocketAddr;
use std::sync::Arc;

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tower_http::cors::CorsLayer;
use tracing::{info, warn};

use crate::bot_manager::BotManager;
use crate::mcp::{handle_mcp_request, McpRequest};
use crate::protocol::{BrowserAction, ClientCommand, CreateBotRequest, ServerEvent};
use crate::storage::Storage;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "flock_daemon=info".into()),
        )
        .init();

    let port: u16 = std::env::var("FLOCK_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(17420);

    let storage = Arc::new(
        Storage::open_default().expect("Failed to initialize SQLite storage"),
    );
    let manager = BotManager::new(storage, port);
    let app = build_router(manager);

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    info!(
        "flock-daemon v{} listening on http://{addr} (ws://{addr}/ws, mcp: http://{addr}/mcp)",
        env!("CARGO_PKG_VERSION")
    );

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind flock-daemon address");

    axum::serve(listener, app)
        .await
        .expect("flock-daemon server error");
}

pub fn build_router(manager: BotManager) -> Router {
    Router::new()
        .route("/health", get(health_handler))
        .route("/mcp", post(mcp_handler))
        .route("/api/bots", get(list_bots_handler).post(create_bot_handler))
        .route("/api/bots/{id}/diff", get(diff_bot_handler))
        .route("/api/bots/{id}/merge", post(merge_bot_handler))
        .route("/api/bots/{id}/files", get(list_files_handler))
        .route(
            "/api/bots/{id}/files/content",
            get(read_file_handler).put(write_file_handler),
        )
        .route("/api/bots/{id}/browser/navigate", post(browser_navigate_handler))
        .route("/api/bots/{id}/browser/interact", post(browser_interact_handler))
        .route("/api/bots/{id}/browser/errors", get(browser_errors_handler))
        .route("/ws", get(ws_handler))
        .layer(CorsLayer::permissive())
        .with_state(manager)
}

async fn health_handler() -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "service": "flock-daemon",
        "version": env!("CARGO_PKG_VERSION"),
        "chrome_available": cdp::find_chrome_binary().is_some(),
        "mcp_endpoint": "/mcp"
    }))
}

async fn mcp_handler(
    State(manager): State<BotManager>,
    Json(req): Json<McpRequest>,
) -> impl IntoResponse {
    Json(handle_mcp_request(&manager, req).await)
}

async fn list_bots_handler(State(manager): State<BotManager>) -> impl IntoResponse {
    Json(manager.list_bots().await)
}

async fn create_bot_handler(
    State(manager): State<BotManager>,
    Json(req): Json<CreateBotRequest>,
) -> impl IntoResponse {
    match manager.create_bot(req).await {
        Ok(bot) => (StatusCode::CREATED, Json(serde_json::to_value(bot).unwrap())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn diff_bot_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    match manager.get_diff(&bot_id).await {
        Ok(diff) => (StatusCode::OK, Json(diff)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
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

async fn list_files_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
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

    match files::list_file_tree(&workdir) {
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

    match files::read_workspace_file(&workdir, &query.path) {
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

async fn ws_handler(ws: WebSocketUpgrade, State(manager): State<BotManager>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, manager))
}

async fn handle_socket(socket: WebSocket, manager: BotManager) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = manager.subscribe();

    let snapshot = ServerEvent::Snapshot {
        bots: manager.list_bots().await,
    };
    if let Ok(json) = serde_json::to_string(&snapshot) {
        let _ = sender.send(Message::Text(json.into())).await;
    }

    let send_task = tokio::spawn(async move {
        while let Ok(event) = rx.recv().await {
            if let Ok(json) = serde_json::to_string(&event) {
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
                    if let Err(err) = dispatch_command(&manager, cmd).await {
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

async fn dispatch_command(manager: &BotManager, cmd: ClientCommand) -> Result<(), String> {
    match cmd {
        ClientCommand::Ping => Ok(()),
        ClientCommand::CreateBot { request } => {
            manager.create_bot(request).await?;
            Ok(())
        }
        ClientCommand::SendMessage { bot_id, text } => manager.send_message(&bot_id, text).await,
        ClientCommand::SendTerminalInput { bot_id, data } => {
            manager.send_terminal_input(&bot_id, data).await
        }
        ClientCommand::ResizeTerminal { bot_id, cols, rows } => {
            manager.resize_terminal(&bot_id, cols, rows).await
        }
        ClientCommand::RespondApproval { bot_id, approve } => {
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
        ClientCommand::StopBot { bot_id } => manager.stop_bot(&bot_id).await,
        ClientCommand::RemoveBot { bot_id } => manager.remove_bot(&bot_id).await,
    }
}
