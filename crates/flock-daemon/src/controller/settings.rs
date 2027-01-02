use axum::{extract::State, response::IntoResponse, Json};
use serde::Deserialize;

use crate::{cdp, AppState};

#[derive(Deserialize)]
pub(crate) struct UpdateSettingsBody {
    max_concurrency: Option<usize>,
    idle_hibernate_minutes: Option<usize>,
    acp_idle_timeout_secs: Option<usize>,
}

pub(crate) fn daemon_settings_json(state: &AppState) -> serde_json::Value {
    serde_json::json!({
        "max_concurrency": state.manager.max_concurrency(),
        "idle_hibernate_minutes": state.manager.idle_hibernate_minutes(),
        "acp_idle_timeout_secs": state.manager.acp_idle_timeout_secs(),
        "acp_pool": state.manager.pool_stats(),
        "chrome_available": cdp::find_chrome_binary().is_some(),
        "version": env!("CARGO_PKG_VERSION"),
        "auth_required": state.auth_token.is_some(),
        "web_ui_served": state.web_dir.is_some(),
    })
}

pub(crate) async fn get_settings_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(daemon_settings_json(&state))
}

pub(crate) async fn update_settings_handler(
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
    Json(daemon_settings_json(&state))
}

pub(crate) async fn health_handler(State(state): State<AppState>) -> impl IntoResponse {
    let mut payload = daemon_settings_json(&state);
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("status".into(), serde_json::json!("ok"));
        obj.insert("service".into(), serde_json::json!("flock-daemon"));
        obj.insert("mcp_endpoint".into(), serde_json::json!("/mcp"));
    }
    Json(payload)
}
