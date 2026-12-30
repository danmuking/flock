use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;

use crate::bot_manager::BotManager;
use crate::node_hub::NodeHub;

#[derive(Deserialize)]
pub(crate) struct WriteMemoryFileBody {
    path: String,
    content: String,
}

#[derive(Deserialize)]
pub(crate) struct OptionalMemoryPathQuery {
    path: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct DeleteMemoryFileBody {
    path: String,
}

#[derive(Deserialize)]
pub(crate) struct MemoryHistoryQuery {
    limit: Option<usize>,
}

#[derive(Deserialize, Default)]
pub(crate) struct UndoMemoryBody {
    history_id: Option<String>,
}

async fn forward_memory_rpc(
    hub: &NodeHub,
    bot_id: &str,
    method: &str,
    payload: serde_json::Value,
) -> Option<Response> {
    let node_id = hub.find_bot_node(bot_id).await?;
    let resp = match hub.rpc(&node_id, method, payload).await {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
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
    Some(resp)
}

pub(crate) async fn get_bot_memory_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    if let Some(resp) = forward_memory_rpc(
        &hub,
        &bot_id,
        "memory_get",
        serde_json::json!({ "bot_id": bot_id }),
    )
    .await
    {
        return resp;
    }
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

pub(crate) async fn write_bot_memory_file_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Json(body): Json<WriteMemoryFileBody>,
) -> impl IntoResponse {
    if let Some(resp) = forward_memory_rpc(
        &hub,
        &bot_id,
        "memory_write",
        serde_json::json!({
            "bot_id": bot_id,
            "path": body.path,
            "content": body.content,
        }),
    )
    .await
    {
        return resp;
    }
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

pub(crate) async fn delete_bot_memory_file_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Query(query): Query<OptionalMemoryPathQuery>,
    body: Option<Json<DeleteMemoryFileBody>>,
) -> impl IntoResponse {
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
    if let Some(resp) = forward_memory_rpc(
        &hub,
        &bot_id,
        "memory_delete",
        serde_json::json!({
            "bot_id": bot_id,
            "path": path,
        }),
    )
    .await
    {
        return resp;
    }
    let Some(bot) = manager.get_bot(&bot_id).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Bot '{bot_id}' not found") })),
        )
            .into_response();
    };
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

pub(crate) async fn tidy_bot_memory_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
) -> impl IntoResponse {
    if let Some(resp) = forward_memory_rpc(
        &hub,
        &bot_id,
        "memory_tidy",
        serde_json::json!({ "bot_id": bot_id }),
    )
    .await
    {
        return resp;
    }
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

pub(crate) async fn list_bot_memory_history_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Query(query): Query<MemoryHistoryQuery>,
) -> impl IntoResponse {
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    if let Some(resp) = forward_memory_rpc(
        &hub,
        &bot_id,
        "memory_history",
        serde_json::json!({ "bot_id": bot_id, "limit": limit }),
    )
    .await
    {
        return resp;
    }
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

pub(crate) async fn undo_bot_memory_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    body: Option<Json<UndoMemoryBody>>,
) -> impl IntoResponse {
    let history_id = body.and_then(|Json(b)| b.history_id);
    if let Some(resp) = forward_memory_rpc(
        &hub,
        &bot_id,
        "memory_undo",
        serde_json::json!({ "bot_id": bot_id, "history_id": history_id }),
    )
    .await
    {
        return resp;
    }
    let Some(bot) = manager.get_bot(&bot_id).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Bot '{bot_id}' not found") })),
        )
            .into_response();
    };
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
