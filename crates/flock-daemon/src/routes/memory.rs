use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;

use crate::bot_manager::BotManager;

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

pub(crate) async fn get_bot_memory_handler(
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

pub(crate) async fn write_bot_memory_file_handler(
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

pub(crate) async fn delete_bot_memory_file_handler(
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

pub(crate) async fn tidy_bot_memory_handler(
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

pub(crate) async fn list_bot_memory_history_handler(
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

pub(crate) async fn undo_bot_memory_handler(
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

