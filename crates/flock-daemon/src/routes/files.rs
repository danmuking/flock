use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;

use crate::bot_manager::BotManager;
use crate::files;
use crate::node_hub::NodeHub;

#[derive(Deserialize)]
pub(crate) struct DirsQuery {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    node_id: Option<String>,
}

pub(crate) async fn list_dirs_handler(
    State(hub): State<NodeHub>,
    Query(query): Query<DirsQuery>,
) -> impl IntoResponse {
    let target_node = query
        .node_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "hub" && *s != "local");

    if let Some(node_id) = target_node {
        return match hub
            .rpc(
                node_id,
                "list_dirs",
                serde_json::json!({ "path": query.path }),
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

    let path = query.path;
    let res = tokio::task::spawn_blocking(move || files::list_directories(path.as_deref()))
        .await
        .unwrap_or_else(|e| Err(format!("list_dirs task failed: {e}")));
    match res {
        Ok(data) => (StatusCode::OK, Json(data)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub(crate) async fn list_files_handler(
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
pub(crate) struct FilePathQuery {
    path: String,
}

pub(crate) async fn read_file_handler(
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
pub(crate) struct WriteFileBody {
    path: String,
    content: String,
}

pub(crate) async fn write_file_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Json(body): Json<WriteFileBody>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "write_file",
                serde_json::json!({
                    "bot_id": bot_id,
                    "path": body.path,
                    "content": body.content,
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

pub(crate) async fn delete_file_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Query(query): Query<FilePathQuery>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "delete_file",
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
pub(crate) struct RenameFileBody {
    from: String,
    to: String,
}

pub(crate) async fn rename_file_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Json(body): Json<RenameFileBody>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "rename_file",
                serde_json::json!({
                    "bot_id": bot_id,
                    "from": body.from,
                    "to": body.to,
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

    match files::rename_workspace_file(&workdir, &body.from, &body.to) {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub(crate) struct MkdirBody {
    path: String,
}

pub(crate) async fn mkdir_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Json(body): Json<MkdirBody>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "mkdir",
                serde_json::json!({ "bot_id": bot_id, "path": body.path }),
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

    match files::create_workspace_dir(&workdir, &body.path) {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub(crate) struct SearchFilesQuery {
    q: String,
    #[serde(default)]
    limit: Option<usize>,
}

pub(crate) async fn search_files_handler(
    State(manager): State<BotManager>,
    State(hub): State<NodeHub>,
    Path(bot_id): Path<String>,
    Query(query): Query<SearchFilesQuery>,
) -> impl IntoResponse {
    if let Some(node_id) = hub.find_bot_node(&bot_id).await {
        return match hub
            .rpc(
                &node_id,
                "search_files",
                serde_json::json!({
                    "bot_id": bot_id,
                    "query": query.q,
                    "limit": query.limit,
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

    let q = query.q;
    let limit = query.limit;
    let res = tokio::task::spawn_blocking(move || files::search_workspace_files(&workdir, &q, limit))
        .await
        .unwrap_or_else(|e| Err(format!("File search task failed: {e}")));
    match res {
        Ok(hits) => (StatusCode::OK, Json(hits)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

