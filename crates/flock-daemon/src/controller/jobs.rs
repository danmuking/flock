use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;

use crate::jobs::JobService;
use crate::protocol::*;
use crate::AppState;

pub(crate) async fn list_jobs_handler(State(jobs): State<JobService>) -> impl IntoResponse {
    match jobs.list_all().await {
        Ok(resp) => (StatusCode::OK, Json(serde_json::json!(resp))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub(crate) async fn create_job_handler(
    State(jobs): State<JobService>,
    Json(req): Json<crate::jobs::CreateJobRequest>,
) -> impl IntoResponse {
    match jobs.create_local_job(req) {
        Ok(job) => (StatusCode::CREATED, Json(serde_json::json!(job))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub(crate) async fn update_job_handler(
    State(jobs): State<JobService>,
    Path(id): Path<String>,
    Json(req): Json<crate::jobs::UpdateJobRequest>,
) -> impl IntoResponse {
    match jobs.update_local_job(&id, req) {
        Ok(job) => (StatusCode::OK, Json(serde_json::json!(job))).into_response(),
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

pub(crate) async fn delete_job_handler(
    State(jobs): State<JobService>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match jobs.delete_local_job(&id) {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "deleted": id }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct DispatchJobRequest {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    parent_bot_id: Option<String>,
    #[serde(default)]
    target_bot_id: Option<String>,
    #[serde(default)]
    repo_path: Option<String>,
    #[serde(default)]
    runtime: Option<crate::protocol::AgentRuntime>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    node_id: Option<String>,
}

pub(crate) async fn dispatch_job_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<DispatchJobRequest>>,
) -> impl IntoResponse {
    let req = body.map(|Json(b)| b).unwrap_or_default();
    let local_job = state.jobs.get_local_job(&id).ok().flatten();
    let title = local_job
        .as_ref()
        .map(|j| j.title.clone())
        .or(req.title)
        .unwrap_or_else(|| format!("Job {id}"));
    let description = local_job
        .as_ref()
        .map(|j| j.description.clone())
        .or(req.description)
        .unwrap_or_default();
    let goal = if description.trim().is_empty() {
        title.clone()
    } else {
        format!("{title}\n\n{description}")
    };

    // If caller selected an existing Worker Bot, reuse it via follow-up dispatch (including cross-node).
    if let Some(target_id) = req
        .target_bot_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let follow_up_prompt = format!("[JOB {id}] {goal}");
        let dispatch_res: Result<serde_json::Value, String> =
            if let Some(node_id) = state.hub.find_bot_node(target_id).await {
                state
                    .hub
                    .rpc(
                        &node_id,
                        "dispatch_send",
                        serde_json::json!({
                            "target_id": target_id,
                            "prompt": follow_up_prompt,
                            "from_bot_id": req.parent_bot_id,
                        }),
                    )
                    .await
            } else {
                state
                    .manager
                    .claim_dispatch_follow_up(target_id, follow_up_prompt, req.parent_bot_id)
                    .await
                    .and_then(|d| serde_json::to_value(d).map_err(|e| e.to_string()))
            };

        return match dispatch_res {
            Ok(dispatch) => {
                let updated_job = if local_job.is_some() {
                    state
                        .jobs
                        .update_local_job(
                            &id,
                            crate::jobs::UpdateJobRequest {
                                title: None,
                                description: None,
                                status: Some("in_progress".into()),
                                priority: None,
                                labels: None,
                                linked_bot_id: Some(target_id.to_string()),
                            },
                        )
                        .ok()
                } else {
                    None
                };
                (
                    StatusCode::OK,
                    Json(serde_json::json!({
                        "reused_bot_id": target_id,
                        "dispatch": dispatch,
                        "job": updated_job,
                    })),
                )
                    .into_response()
            }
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
        };
    }

    let create_req = CreateBotRequest {
        name: Some(title.chars().take(48).collect()),
        goal,
        runtime: req.runtime,
        model: req.model,
        parent_bot_id: req.parent_bot_id,
        repo_path: req.repo_path,
        node_id: req.node_id,
        ..Default::default()
    };

    if let Ok(Some(remote_node_id)) = state
        .hub
        .resolve_target_node(create_req.node_id.as_deref())
        .await
    {
        let payload = serde_json::to_value(&create_req).unwrap_or_default();
        return match state.hub.rpc(&remote_node_id, "create_bot", payload).await {
            Ok(bot_val) => {
                let bot_id = bot_val
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(String::from);
                let updated_job = if local_job.is_some() {
                    if let Some(bid) = bot_id {
                        state
                            .jobs
                            .update_local_job(
                                &id,
                                crate::jobs::UpdateJobRequest {
                                    title: None,
                                    description: None,
                                    status: Some("in_progress".into()),
                                    priority: None,
                                    labels: None,
                                    linked_bot_id: Some(bid),
                                },
                            )
                            .ok()
                    } else {
                        None
                    }
                } else {
                    None
                };
                (
                    StatusCode::CREATED,
                    Json(serde_json::json!({ "bot": bot_val, "job": updated_job })),
                )
                    .into_response()
            }
            Err(err) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response(),
        };
    }

    match state.manager.create_bot(create_req).await {
        Ok(bot) => {
            let updated_job = if local_job.is_some() {
                state
                    .jobs
                    .update_local_job(
                        &id,
                        crate::jobs::UpdateJobRequest {
                            title: None,
                            description: None,
                            status: Some("in_progress".into()),
                            priority: None,
                            labels: None,
                            linked_bot_id: Some(bot.id.clone()),
                        },
                    )
                    .ok()
            } else {
                None
            };
            (
                StatusCode::CREATED,
                Json(serde_json::json!({ "bot": bot, "job": updated_job })),
            )
                .into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub(crate) async fn list_job_sources_handler(State(jobs): State<JobService>) -> impl IntoResponse {
    match jobs.list_sources() {
        Ok(sources) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "sources": sources,
                "providers": crate::jobs::provider_catalog(),
            })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub(crate) async fn create_job_source_handler(
    State(jobs): State<JobService>,
    Json(req): Json<crate::jobs::CreateJobSourceRequest>,
) -> impl IntoResponse {
    match jobs.create_source(req) {
        Ok(src) => (StatusCode::CREATED, Json(serde_json::json!(src))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub(crate) async fn update_job_source_handler(
    State(jobs): State<JobService>,
    Path(id): Path<String>,
    Json(req): Json<crate::jobs::UpdateJobSourceRequest>,
) -> impl IntoResponse {
    match jobs.update_source(&id, req) {
        Ok(src) => (StatusCode::OK, Json(serde_json::json!(src))).into_response(),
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

pub(crate) async fn delete_job_source_handler(
    State(jobs): State<JobService>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match jobs.delete_source(&id) {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "deleted": id }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

