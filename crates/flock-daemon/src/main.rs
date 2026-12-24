mod bot_manager;
mod guard;
mod protocol;
mod vision;
mod workspace;

use std::net::SocketAddr;

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use tower_http::cors::CorsLayer;
use tracing::{info, warn};

use crate::bot_manager::BotManager;
use crate::protocol::{ClientCommand, ServerEvent};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "flock_daemon=info".into()),
        )
        .init();

    let manager = BotManager::new();

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/api/bots", get(list_bots_handler))
        .route("/ws", get(ws_handler))
        .layer(CorsLayer::permissive())
        .with_state(manager);

    let port: u16 = std::env::var("FLOCK_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(17420);
    let addr = SocketAddr::from(([127, 0, 0, 1], port));

    info!("flock-daemon listening on http://{addr} (ws://{addr}/ws)");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind flock-daemon address");

    axum::serve(listener, app)
        .await
        .expect("flock-daemon server error");
}

async fn health_handler() -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "service": "flock-daemon",
        "version": env!("CARGO_PKG_VERSION")
    }))
}

async fn list_bots_handler(State(manager): State<BotManager>) -> impl IntoResponse {
    Json(manager.list_bots().await)
}

async fn ws_handler(ws: WebSocketUpgrade, State(manager): State<BotManager>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, manager))
}

async fn handle_socket(socket: WebSocket, manager: BotManager) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = manager.subscribe();

    // Send initial snapshot immediately on connect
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
        ClientCommand::StopBot { bot_id } => manager.stop_bot(&bot_id).await,
        ClientCommand::RemoveBot { bot_id } => manager.remove_bot(&bot_id).await,
    }
}
