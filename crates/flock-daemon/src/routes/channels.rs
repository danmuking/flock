use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::channels::{
    decrypt_wecom_message, extract_xml_tag, parse_wecom_xml, verify_webhook_signature,
    verify_wecom_signature, ChannelService, CreateChannelRequest, InboundMessage,
    UpdateChannelRequest,
};

#[derive(Debug, Default, Deserialize)]
pub(crate) struct WeComCallbackQuery {
    #[serde(default)]
    msg_signature: String,
    #[serde(default)]
    timestamp: String,
    #[serde(default)]
    nonce: String,
    #[serde(default)]
    echostr: String,
}

// ─── Protected Management Endpoints ──────────────────────────────────────────

pub(crate) async fn list_channels_handler(State(channels): State<ChannelService>) -> impl IntoResponse {
    match channels.list_channels() {
        Ok(list) => (StatusCode::OK, Json(json!({ "channels": list }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err })),
        )
            .into_response(),
    }
}

pub(crate) async fn create_channel_handler(
    State(channels): State<ChannelService>,
    Json(req): Json<CreateChannelRequest>,
) -> impl IntoResponse {
    match channels.create_channel(req) {
        Ok(ch) => (StatusCode::CREATED, Json(ch)).into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response(),
    }
}

pub(crate) async fn update_channel_handler(
    State(channels): State<ChannelService>,
    Path(id): Path<String>,
    Json(req): Json<UpdateChannelRequest>,
) -> impl IntoResponse {
    match channels.update_channel(&id, req) {
        Ok(ch) => (StatusCode::OK, Json(ch)).into_response(),
        Err(err) if err.contains("not found") => {
            (StatusCode::NOT_FOUND, Json(json!({ "error": err }))).into_response()
        }
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response(),
    }
}

pub(crate) async fn delete_channel_handler(
    State(channels): State<ChannelService>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match channels.delete_channel(&id) {
        Ok(()) => (StatusCode::OK, Json(json!({ "deleted": id }))).into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response(),
    }
}

pub(crate) async fn list_channel_bindings_handler(
    State(channels): State<ChannelService>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match channels.list_bindings(&id) {
        Ok(bindings) => (StatusCode::OK, Json(json!({ "bindings": bindings }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err })),
        )
            .into_response(),
    }
}

pub(crate) async fn delete_channel_binding_handler(
    State(channels): State<ChannelService>,
    Path((id, chat_id)): Path<(String, String)>,
) -> impl IntoResponse {
    match channels.delete_binding(&id, &chat_id) {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({ "deleted": true, "channel_id": id, "external_chat_id": chat_id })),
        )
            .into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response(),
    }
}

// ─── Public Signed Inbound Endpoints ─────────────────────────────────────────

pub(crate) async fn webhook_inbound_handler(
    State(channels): State<ChannelService>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    let ch = match channels.get_channel(&id) {
        Ok(Some(c)) => c,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": format!("Channel not found: {id}") })),
            )
                .into_response();
        }
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": err })),
            )
                .into_response();
        }
    };

    if let Some(secret) = ch
        .config
        .get("secret")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let sig_ok = headers
            .get("x-flock-signature")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|sig| verify_webhook_signature(secret, &body, sig));
        let bearer_ok = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .is_some_and(|tok| tok == secret);
        if !sig_ok && !bearer_ok {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "Invalid webhook signature or bearer token" })),
            )
                .into_response();
        }
    }

    let msg: InboundMessage = match serde_json::from_slice(&body) {
        Ok(m) => m,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": format!("Invalid inbound JSON: {err}") })),
            )
                .into_response();
        }
    };

    match channels.ingest(&id, msg).await {
        Ok(outcome) => (StatusCode::OK, Json(outcome)).into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response(),
    }
}

/// WeCom callback URL verification (`GET /api/channels/{id}/wecom`).
pub(crate) async fn wecom_verify_handler(
    State(channels): State<ChannelService>,
    Path(id): Path<String>,
    Query(q): Query<WeComCallbackQuery>,
) -> impl IntoResponse {
    let ch = match channels.get_channel(&id) {
        Ok(Some(c)) => c,
        Ok(None) => return (StatusCode::NOT_FOUND, "channel not found".to_string()).into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, err).into_response(),
    };
    let token = ch
        .config
        .get("token")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if !token.is_empty()
        && !verify_wecom_signature(token, &q.timestamp, &q.nonce, &q.echostr, &q.msg_signature)
    {
        return (StatusCode::UNAUTHORIZED, "invalid signature".to_string()).into_response();
    }
    if let Some(aes_key) = ch
        .config
        .get("encoding_aes_key")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        match decrypt_wecom_message(aes_key, &q.echostr) {
            Ok(plain) => return (StatusCode::OK, plain).into_response(),
            Err(err) => return (StatusCode::BAD_REQUEST, err).into_response(),
        }
    }
    (StatusCode::OK, q.echostr).into_response()
}

/// WeCom message callback (`POST /api/channels/{id}/wecom`), accepting encrypted/plaintext XML or JSON.
pub(crate) async fn wecom_inbound_handler(
    State(channels): State<ChannelService>,
    Path(id): Path<String>,
    Query(q): Query<WeComCallbackQuery>,
    body: Bytes,
) -> impl IntoResponse {
    let ch = match channels.get_channel(&id) {
        Ok(Some(c)) => c,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": format!("Channel not found: {id}") })),
            )
                .into_response();
        }
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": err })),
            )
                .into_response();
        }
    };

    let raw = String::from_utf8_lossy(&body).to_string();
    let token = ch
        .config
        .get("token")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let aes_key = ch
        .config
        .get("encoding_aes_key")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let msg_res: Result<InboundMessage, String> = if raw.trim_start().starts_with('{') {
        match serde_json::from_str::<Value>(&raw) {
            Err(e) => Err(format!("Invalid WeCom JSON: {e}")),
            Ok(val) => {
                if let Some(enc) = val.get("encrypt").and_then(|v| v.as_str()) {
                    if !token.is_empty()
                        && !verify_wecom_signature(
                            token,
                            &q.timestamp,
                            &q.nonce,
                            enc,
                            &q.msg_signature,
                        )
                    {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": "Invalid WeCom signature" })),
                        )
                            .into_response();
                    }
                    match aes_key {
                        None => Err("encoding_aes_key required for encrypted payload".into()),
                        Some(key) => decrypt_wecom_message(key, enc)
                            .and_then(|plain| parse_wecom_xml(&plain)),
                    }
                } else {
            let text = val
                .get("text")
                .and_then(|v| {
                    v.as_str()
                        .or_else(|| v.get("content").and_then(|c| c.as_str()))
                })
                .unwrap_or("")
                .trim()
                .to_string();
            let chat_id = val
                .get("chatid")
                .or_else(|| val.get("external_chat_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("wecom-default")
                .to_string();
            let user_id = val
                .get("from")
                .and_then(|v| {
                    v.as_str()
                        .or_else(|| v.get("userid").and_then(|u| u.as_str()))
                })
                .or_else(|| val.get("external_user_id").and_then(|v| v.as_str()))
                .map(|s| s.to_string());
            let msg_id = val
                .get("msgid")
                .or_else(|| val.get("external_msg_id"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            Ok(InboundMessage {
                external_chat_id: chat_id,
                external_user_id: user_id,
                external_msg_id: msg_id,
                text,
                        metadata: None,
                    })
                }
            }
        }
    } else if let Some(enc) = extract_xml_tag(&raw, "Encrypt") {
        if !token.is_empty()
            && !verify_wecom_signature(token, &q.timestamp, &q.nonce, &enc, &q.msg_signature)
        {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "Invalid WeCom XML signature" })),
            )
                .into_response();
        }
        let Some(key) = aes_key else {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "encoding_aes_key required for encrypted XML" })),
            )
                .into_response();
        };
        match decrypt_wecom_message(key, &enc) {
            Ok(plain) => parse_wecom_xml(&plain),
            Err(err) => Err(err),
        }
    } else {
        parse_wecom_xml(&raw)
    };

    let msg = match msg_res {
        Ok(m) => m,
        Err(err) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response(),
    };

    match channels.ingest(&id, msg).await {
        Ok(outcome) => (StatusCode::OK, Json(outcome)).into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response(),
    }
}
