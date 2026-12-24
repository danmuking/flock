mod bot_manager;
mod cdp;
mod cli_parser;
mod extensions;
mod files;
mod guard;
mod hooks;
mod mcp;
mod protocol;
mod sandbox;
mod scheduler;
mod storage;
mod vision;
mod workspace;

use std::net::SocketAddr;
use std::sync::Arc;

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        FromRef, Path, Query, State,
    },
    http::StatusCode,
    response::IntoResponse,
    routing::{get, patch, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tower_http::cors::CorsLayer;
use tracing::{info, warn};

use crate::bot_manager::BotManager;
use crate::mcp::{handle_mcp_request, McpRequest};
use crate::protocol::{
    BrowserAction, ClientCommand, CreateBotRequest, CreatePrRequest, CreateRoutineRequest,
    DiffCommentRequest, OpenEditorRequest, ServerEvent, VerifyBotRequest,
};
use crate::scheduler::RoutineScheduler;
use crate::storage::Storage;

#[derive(Clone)]
pub struct AppState {
    pub manager: BotManager,
    pub scheduler: RoutineScheduler,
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

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("FLOCK_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(17420);

    // Lightweight CLI mode so Lead Bots or developers can orchestrate directly from shell:
    //   flock-daemon ls | spawn <goal> [--parent <id>] [--after <id>] | msg <bot_id> <text> | diff <bot_id> | merge <bot_id>
    let args: Vec<String> = std::env::args().skip(1).collect();
    if !args.is_empty() && args[0] != "serve" {
        if let Err(err) = run_cli_subcommand(port, &args).await {
            eprintln!("flock cli error: {err}");
            std::process::exit(1);
        }
        return;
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
    let scheduler = RoutineScheduler::new(storage, manager.clone());
    scheduler.clone().spawn_background_loop();

    let app = build_router(AppState { manager, scheduler });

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

async fn run_cli_subcommand(port: u16, args: &[String]) -> Result<(), String> {
    let base = format!("http://127.0.0.1:{port}");
    let client = reqwest::Client::new();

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
                .ok_or_else(|| "Usage: flock-daemon spawn <goal> --name <n> [--parent <id>] [--after <id>]".to_string())?;
            let mut name: Option<String> = None;
            let mut parent_bot_id: Option<String> = std::env::var("FLOCK_BOT_ID").ok();
            let mut depends_on: Vec<String> = Vec::new();
            let mut i = 2;
            while i < args.len() {
                match args[i].as_str() {
                    "--name" if i + 1 < args.len() => {
                        name = Some(args[i + 1].clone());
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
                    "Bot name is required. Usage: flock-daemon spawn <goal> --name <n> [--parent <id>] [--after <id>]".to_string()
                })?;
            let body = serde_json::json!({
                "name": name,
                "goal": goal,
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

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health_handler))
        .route("/mcp", post(mcp_handler))
        .route("/api/bots", get(list_bots_handler).post(create_bot_handler))
        .route("/api/bots/{id}/message", post(message_bot_handler))
        .route("/api/bots/{id}/diff", get(diff_bot_handler))
        .route("/api/bots/{id}/diff/comment", post(diff_comment_handler))
        .route("/api/bots/{id}/merge", post(merge_bot_handler))
        .route("/api/bots/{id}/pr", post(create_pr_handler))
        .route("/api/bots/{id}/open-editor", post(open_editor_handler))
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
        .route(
            "/api/mcp-servers",
            get(list_mcp_servers_handler).post(create_mcp_server_handler),
        )
        .route(
            "/api/mcp-servers/{id}",
            patch(toggle_mcp_server_handler).delete(delete_mcp_server_handler),
        )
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
        .route("/ws", get(ws_handler))
        .layer(CorsLayer::permissive())
        .with_state(state)
}

#[derive(Deserialize)]
struct UpdateSettingsBody {
    max_concurrency: Option<usize>,
}

async fn get_settings_handler(State(manager): State<BotManager>) -> impl IntoResponse {
    Json(serde_json::json!({
        "max_concurrency": manager.max_concurrency(),
        "chrome_available": cdp::find_chrome_binary().is_some(),
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

async fn update_settings_handler(
    State(manager): State<BotManager>,
    Json(body): Json<UpdateSettingsBody>,
) -> impl IntoResponse {
    if let Some(limit) = body.max_concurrency {
        manager.set_max_concurrency(limit).await;
    }
    Json(serde_json::json!({
        "max_concurrency": manager.max_concurrency(),
        "chrome_available": cdp::find_chrome_binary().is_some(),
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

async fn health_handler(State(manager): State<BotManager>) -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "service": "flock-daemon",
        "version": env!("CARGO_PKG_VERSION"),
        "chrome_available": cdp::find_chrome_binary().is_some(),
        "max_concurrency": manager.max_concurrency(),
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

#[derive(Deserialize)]
struct MessageBotBody {
    from_bot_id: Option<String>,
    text: String,
}

async fn message_bot_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    Json(body): Json<MessageBotBody>,
) -> impl IntoResponse {
    match manager
        .message_bot(body.from_bot_id.as_deref(), &bot_id, body.text)
        .await
    {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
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

#[derive(Deserialize)]
struct UpdateRoutineBody {
    enabled: bool,
}

async fn update_routine_handler(
    State(scheduler): State<RoutineScheduler>,
    Path(id): Path<String>,
    Json(body): Json<UpdateRoutineBody>,
) -> impl IntoResponse {
    match scheduler.set_enabled(&id, body.enabled) {
        Ok(r) => (StatusCode::OK, Json(r)).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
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
        Ok(bot_id) => (
            StatusCode::OK,
            Json(serde_json::json!({ "ok": true, "bot_id": bot_id })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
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

#[derive(Deserialize)]
struct ToggleMcpBody {
    enabled: bool,
}

async fn toggle_mcp_server_handler(
    State(manager): State<BotManager>,
    Path(id): Path<String>,
    Json(body): Json<ToggleMcpBody>,
) -> impl IntoResponse {
    match manager.toggle_mcp_server(&id, body.enabled) {
        Ok(srv) => (StatusCode::OK, Json(srv)).into_response(),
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

async fn open_editor_handler(
    State(manager): State<BotManager>,
    Path(bot_id): Path<String>,
    body: Option<Json<OpenEditorRequest>>,
) -> impl IntoResponse {
    let editor = body.and_then(|b| b.0.editor);
    match manager.open_in_editor(&bot_id, editor).await {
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
