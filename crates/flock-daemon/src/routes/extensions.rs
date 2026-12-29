use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;

use crate::bot_manager::BotManager;
use crate::extensions;

pub(crate) async fn list_mcp_servers_handler(State(manager): State<BotManager>) -> impl IntoResponse {
    Json(manager.list_mcp_servers())
}

pub(crate) async fn create_mcp_server_handler(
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

pub(crate) async fn update_mcp_server_handler(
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

pub(crate) async fn get_mcp_json_handler(State(manager): State<BotManager>) -> impl IntoResponse {
    Json(manager.export_mcp_json())
}

pub(crate) async fn put_mcp_json_handler(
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

pub(crate) async fn probe_mcp_server_handler(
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

pub(crate) async fn delete_mcp_server_handler(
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
pub(crate) struct SkillsQuery {
    repo_path: Option<String>,
}

pub(crate) async fn list_skills_handler(
    State(manager): State<BotManager>,
    Query(q): Query<SkillsQuery>,
) -> impl IntoResponse {
    let rp = q.repo_path.filter(|s| !s.trim().is_empty()).map(std::path::PathBuf::from);
    Json(manager.list_skills(rp.as_ref()))
}

pub(crate) async fn create_skill_handler(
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

pub(crate) async fn update_skill_handler(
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

pub(crate) async fn delete_skill_handler(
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
