use std::path::PathBuf;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tracing::{info, warn};

use crate::bot_manager::BotManager;
use crate::protocol::{
    CreateBotRequest, HubToNodeMessage, NodeToHubMessage, SandboxMode, ServerEvent, StepAttachment,
};
use crate::steps_window::{window_bot_state, DEFAULT_STEPS_WINDOW_LIMIT};

#[derive(Debug, Clone)]
pub struct NodeClientConfig {
    pub hub_url: String,
    pub auth_token: Option<String>,
    pub node_id: String,
    pub name: String,
    pub default_workdir: Option<String>,
}

/// Converts an HTTP(S) or WS(S) Hub URL into the `/ws/node` endpoint with optional `?token=`.
pub fn build_node_ws_url(hub_url: &str, auth_token: Option<&str>) -> String {
    let trimmed = hub_url.trim().trim_end_matches('/');
    let ws_base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        trimmed.to_string()
    } else {
        format!("ws://{trimmed}")
    };
    let endpoint = if ws_base.ends_with("/ws/node") {
        ws_base
    } else {
        format!("{ws_base}/ws/node")
    };
    match auth_token.map(str::trim).filter(|t| !t.is_empty()) {
        Some(tok) => {
            if endpoint.contains('?') {
                format!("{endpoint}&token={tok}")
            } else {
                format!("{endpoint}?token={tok}")
            }
        }
        None => endpoint,
    }
}

/// Runs the outbound reverse-tunnel loop with automatic exponential backoff reconnect.
pub async fn run_node_client_loop(config: NodeClientConfig, manager: BotManager) {
    let ws_url = build_node_ws_url(&config.hub_url, config.auth_token.as_deref());
    let mut backoff_secs = 2u64;

    loop {
        info!(
            "Connecting Flock DeviceNode '{}' ({}) to Hub {}",
            config.name, config.node_id, config.hub_url
        );
        match run_node_session_once(&ws_url, &config, manager.clone()).await {
            Ok(()) => {
                warn!("Disconnected from Hub; reconnecting in 2s...");
                backoff_secs = 2;
            }
            Err(err) => {
                warn!("Hub tunnel error: {err}; retrying in {backoff_secs}s...");
                backoff_secs = (backoff_secs * 2).min(30);
            }
        }
        tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
    }
}

/// Connects once to the Hub `/ws/node` tunnel, registers this device, mirrors local Bot events,
/// and serves incoming Hub RPC commands until the socket closes.
pub async fn run_node_session_once(
    ws_url: &str,
    config: &NodeClientConfig,
    manager: BotManager,
) -> Result<(), String> {
    let (ws_stream, _) = tokio_tungstenite::connect_async(ws_url)
        .await
        .map_err(|e| format!("WebSocket connect failed: {e}"))?;

    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<NodeToHubMessage>();

    // Send initial Hello with local runtimes + current local bots (windowed)
    let local_bots: Vec<_> = manager
        .list_bots()
        .await
        .iter()
        .map(|b| window_bot_state(b, DEFAULT_STEPS_WINDOW_LIMIT))
        .collect();
    let hello = NodeToHubMessage::Hello {
        node_id: config.node_id.clone(),
        name: config.name.clone(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        runtimes: crate::runtimes::detect_runtimes_with_refresh(false),
        default_workdir: config.default_workdir.clone().or_else(|| {
            std::env::current_dir()
                .ok()
                .map(|p| p.to_string_lossy().to_string())
        }),
        bots: local_bots,
    };
    let _ = out_tx.send(hello);

    // Writer task: serializes outgoing NodeToHubMessage frames onto the WS
    let write_task = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            if let Ok(json) = serde_json::to_string(&msg) {
                if ws_tx.send(WsMessage::Text(json.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    // Event mirror task: forwards local BotManager events (windowed) to Hub
    let mut rx = manager.subscribe();
    let event_tx = out_tx.clone();
    let mirror_task = tokio::spawn(async move {
        while let Ok(event) = rx.recv().await {
            let wire_event = match event {
                ServerEvent::BotUpdated { bot } => ServerEvent::BotUpdated {
                    bot: window_bot_state(&bot, DEFAULT_STEPS_WINDOW_LIMIT),
                },
                other => other,
            };
            if event_tx
                .send(NodeToHubMessage::Event { event: wire_event })
                .is_err()
            {
                break;
            }
        }
    });

    // Heartbeat task: keeps NAT/proxy connections alive every 20s
    let hb_tx = out_tx.clone();
    let hb_mgr = manager.clone();
    let heartbeat_task = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(20));
        loop {
            interval.tick().await;
            let count = hb_mgr.list_bots().await.len();
            if hb_tx
                .send(NodeToHubMessage::Heartbeat { bot_count: count })
                .is_err()
            {
                break;
            }
        }
    });

    // Outbox flush task: drains durable cross-node orchestration outbox on connect and every 5s
    let outbox_tx = out_tx.clone();
    let outbox_mgr = manager.clone();
    let outbox_task = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(5));
        loop {
            interval.tick().await;
            if let Ok(due) = outbox_mgr.storage().list_due_orchestration_outbox(50) {
                for (_id, _target, message, _attempts) in due {
                    if outbox_tx
                        .send(NodeToHubMessage::OrchestrationDeliver { message })
                        .is_err()
                    {
                        return;
                    }
                }
            }
        }
    });

    struct AbortGuard(Vec<tokio::task::AbortHandle>);
    impl Drop for AbortGuard {
        fn drop(&mut self) {
            for handle in &self.0 {
                handle.abort();
            }
        }
    }
    let _guard = AbortGuard(vec![
        write_task.abort_handle(),
        mirror_task.abort_handle(),
        heartbeat_task.abort_handle(),
        outbox_task.abort_handle(),
    ]);

    // Reader loop: handles incoming HubToNodeMessage RPCs
    while let Some(frame_res) = ws_rx.next().await {
        let frame = match frame_res {
            Ok(f) => f,
            Err(err) => {
                write_task.abort();
                mirror_task.abort();
                heartbeat_task.abort();
                outbox_task.abort();
                return Err(format!("WebSocket read error: {err}"));
            }
        };
        let WsMessage::Text(text) = frame else {
            continue;
        };
        let msg = match serde_json::from_str::<HubToNodeMessage>(&text) {
            Ok(m) => m,
            Err(err) => {
                warn!("Invalid message from Hub: {err}");
                continue;
            }
        };
        match msg {
            HubToNodeMessage::Ping => {
                let count = manager.list_bots().await.len();
                let _ = out_tx.send(NodeToHubMessage::Heartbeat { bot_count: count });
            }
            HubToNodeMessage::RpcRequest {
                request_id,
                method,
                payload,
            } => {
                let mgr = manager.clone();
                let tx = out_tx.clone();
                let default_workdir = config.default_workdir.clone();
                tokio::spawn(async move {
                    let result = dispatch_node_rpc(&mgr, &method, payload, default_workdir).await;
                    let resp = match result {
                        Ok(val) => NodeToHubMessage::RpcResponse {
                            request_id,
                            ok: true,
                            payload: Some(val),
                            error: None,
                        },
                        Err(err) => NodeToHubMessage::RpcResponse {
                            request_id,
                            ok: false,
                            payload: None,
                            error: Some(err),
                        },
                    };
                    let _ = tx.send(resp);
                });
            }
            HubToNodeMessage::OrchestrationDeliver { message } => {
                let msg_id = message.id.clone();
                let ack = match manager.deliver_incoming_orchestration_message(message).await {
                    Ok(_) => NodeToHubMessage::OrchestrationAck {
                        message_id: msg_id,
                        ok: true,
                        error: None,
                    },
                    Err(err) => NodeToHubMessage::OrchestrationAck {
                        message_id: msg_id,
                        ok: false,
                        error: Some(err),
                    },
                };
                let _ = out_tx.send(ack);
            }
            HubToNodeMessage::OrchestrationAck {
                message_id,
                ok,
                error,
            } => {
                if ok {
                    let _ = manager.storage().delete_orchestration_outbox(&message_id);
                } else {
                    let err_msg = error.unwrap_or_else(|| "Hub rejected delivery".into());
                    let _ = manager
                        .storage()
                        .mark_orchestration_outbox_attempt(&message_id, 2, &err_msg);
                }
            }
        }
    }

    write_task.abort();
    mirror_task.abort();
    heartbeat_task.abort();
    outbox_task.abort();
    Ok(())
}

async fn dispatch_node_rpc(
    manager: &BotManager,
    method: &str,
    payload: serde_json::Value,
    default_workdir: Option<String>,
) -> Result<serde_json::Value, String> {
    match method {
        "create_bot" => {
            let mut req: CreateBotRequest = serde_json::from_value(payload)
                .map_err(|e| format!("Invalid create_bot payload: {e}"))?;
            req.node_id = None;
            if req.runtime.is_none() {
                if let Some(parent_rt) = req.parent_runtime.clone() {
                    if parent_rt != crate::protocol::AgentRuntime::Simulated {
                        req.runtime = Some(parent_rt);
                    }
                }
            }
            if req.runtime.is_none() && !req.allow_simulated.unwrap_or(false) {
                let detected = crate::bot_manager::pick_installed_real_runtime().ok_or_else(|| {
                    "No real CLI runtime installed on this node; specify runtime explicitly"
                        .to_string()
                })?;
                tracing::warn!(
                    "Remote create_bot omitted runtime; inferred installed real runtime {:?}",
                    detected
                );
                req.runtime = Some(detected);
            }
            if req
                .repo_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            {
                req.repo_path = default_workdir;
            }
            let bot = manager.create_bot(req).await?;
            let windowed = window_bot_state(&bot, DEFAULT_STEPS_WINDOW_LIMIT);
            serde_json::to_value(windowed).map_err(|e| e.to_string())
        }
        "send_message" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let text = req_str(&payload, "text")?;
            let attachments: Vec<StepAttachment> = payload
                .get("attachments")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            manager
                .send_message_with_attachments(&bot_id, text, attachments)
                .await?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "respond_approval" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let approve = payload
                .get("approve")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            manager.respond_approval(&bot_id, approve).await?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "stop_bot" => {
            let bot_id = req_str(&payload, "bot_id")?;
            manager.stop_bot(&bot_id).await?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "remove_bot" => {
            let bot_id = req_str(&payload, "bot_id")?;
            manager.remove_bot(&bot_id).await?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "steer_bot" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let text = req_str(&payload, "text")?;
            manager.steer_bot(&bot_id, text).await?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "compact_bot" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let bot = manager.compact_bot(&bot_id).await?;
            serde_json::to_value(window_bot_state(&bot, DEFAULT_STEPS_WINDOW_LIMIT))
                .map_err(|e| e.to_string())
        }
        "get_diff" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let summary = manager.get_diff(&bot_id).await?;
            serde_json::to_value(summary).map_err(|e| e.to_string())
        }
        "dispatch_send" => {
            let target_id = req_str(&payload, "target_id")?;
            let prompt = req_str(&payload, "prompt")?;
            let from_bot_id = payload
                .get("from_bot_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let dispatch = manager
                .claim_dispatch_follow_up(&target_id, prompt, from_bot_id)
                .await?;
            serde_json::to_value(dispatch).map_err(|e| e.to_string())
        }
        "list_dirs" => {
            let path = payload
                .get("path")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let res = tokio::task::spawn_blocking(move || {
                crate::files::list_directories(path.as_deref())
            })
            .await
            .map_err(|e| format!("list_dirs task failed: {e}"))??;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "memory_get" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let bot = manager
                .get_bot(&bot_id)
                .await
                .ok_or_else(|| format!("Bot '{bot_id}' not found"))?;
            let snapshot = manager
                .memory()
                .get_snapshot(&bot.id, &bot.name, &bot.goal)
                .await?;
            serde_json::to_value(snapshot).map_err(|e| e.to_string())
        }
        "memory_write" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let path = req_str(&payload, "path")?;
            let content = payload
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let bot = manager
                .get_bot(&bot_id)
                .await
                .ok_or_else(|| format!("Bot '{bot_id}' not found"))?;
            let snapshot = manager
                .memory()
                .write_file(&bot.id, &bot.name, &bot.goal, &path, &content)
                .await?;
            serde_json::to_value(snapshot).map_err(|e| e.to_string())
        }
        "memory_delete" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let path = req_str(&payload, "path")?;
            let bot = manager
                .get_bot(&bot_id)
                .await
                .ok_or_else(|| format!("Bot '{bot_id}' not found"))?;
            let snapshot = manager
                .memory()
                .delete_file(&bot.id, &bot.name, &bot.goal, &path)
                .await?;
            serde_json::to_value(snapshot).map_err(|e| e.to_string())
        }
        "memory_tidy" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let bot = manager
                .get_bot(&bot_id)
                .await
                .ok_or_else(|| format!("Bot '{bot_id}' not found"))?;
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
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "memory_history" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let limit = payload
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(50)
                .clamp(1, 200) as usize;
            let history = manager.memory().list_history(&bot_id, limit)?;
            Ok(serde_json::json!({ "history": history }))
        }
        "memory_undo" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let history_id = payload
                .get("history_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let bot = manager
                .get_bot(&bot_id)
                .await
                .ok_or_else(|| format!("Bot '{bot_id}' not found"))?;
            let snapshot = manager
                .memory()
                .undo(&bot.id, &bot.name, &bot.goal, history_id.as_deref())
                .await?;
            serde_json::to_value(snapshot).map_err(|e| e.to_string())
        }
        "upload_attachment" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let req = crate::protocol::UploadAttachmentRequest {
                filename: req_str(&payload, "filename")?,
                mime_type: payload
                    .get("mime_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("image/png")
                    .to_string(),
                data_base64: req_str(&payload, "data_base64")?,
            };
            let res = manager.upload_attachment(&bot_id, req).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "list_bot_steps" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let before = payload.get("before").and_then(|v| v.as_str());
            let limit = payload
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(60) as usize;
            let page = manager.list_bot_steps(&bot_id, before, limit).await?;
            serde_json::to_value(page).map_err(|e| e.to_string())
        }
        "get_bot_step" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let step_id = req_str(&payload, "step_id")?;
            let step = manager.get_bot_step(&bot_id, &step_id).await?;
            serde_json::to_value(step).map_err(|e| e.to_string())
        }
        "update_model" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let model = payload
                .get("model")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            manager.update_bot_model(&bot_id, model).await?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "update_sandbox" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let mode: SandboxMode = serde_json::from_value(
                payload
                    .get("sandbox_mode")
                    .cloned()
                    .unwrap_or(serde_json::Value::Null),
            )
            .map_err(|e| format!("Invalid sandbox_mode: {e}"))?;
            manager.update_bot_sandbox(&bot_id, mode).await?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "send_terminal_input" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let data = req_str(&payload, "data")?;
            manager.send_terminal_input(&bot_id, data).await?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "resize_terminal" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let cols = payload.get("cols").and_then(|v| v.as_u64()).unwrap_or(120) as u16;
            let rows = payload.get("rows").and_then(|v| v.as_u64()).unwrap_or(32) as u16;
            manager.resize_terminal(&bot_id, cols, rows).await?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "list_files" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let workdir = manager.get_workdir(&bot_id).await?;
            let tree = crate::files::list_file_tree(&workdir)?;
            serde_json::to_value(tree).map_err(|e| e.to_string())
        }
        "read_file" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let path = req_str(&payload, "path")?;
            let (workdir, repo_path) = manager.get_workdir_and_repo(&bot_id).await?;
            let content = crate::files::read_workspace_file_with_fallback(
                &workdir,
                repo_path.as_deref(),
                &path,
            )?;
            serde_json::to_value(content).map_err(|e| e.to_string())
        }
        "write_file" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let path = req_str(&payload, "path")?;
            let content = payload
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required string field 'content'".to_string())?;
            let workdir = manager.get_workdir(&bot_id).await?;
            let bytes = crate::files::write_workspace_file(&workdir, &path, content)?;
            Ok(serde_json::json!({ "ok": true, "bytes_written": bytes }))
        }
        "delete_file" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let path = req_str(&payload, "path")?;
            let workdir = manager.get_workdir(&bot_id).await?;
            crate::files::delete_workspace_file(&workdir, &path)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "rename_file" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let from = req_str(&payload, "from")?;
            let to = req_str(&payload, "to")?;
            let workdir = manager.get_workdir(&bot_id).await?;
            crate::files::rename_workspace_file(&workdir, &from, &to)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "mkdir" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let path = req_str(&payload, "path")?;
            let workdir = manager.get_workdir(&bot_id).await?;
            crate::files::create_workspace_dir(&workdir, &path)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "search_files" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let query = req_str(&payload, "query")?;
            let limit = payload
                .get("limit")
                .and_then(|v| v.as_u64())
                .map(|v| v as usize);
            let workdir = manager.get_workdir(&bot_id).await?;
            let hits = crate::files::search_workspace_files(&workdir, &query, limit)?;
            serde_json::to_value(hits).map_err(|e| e.to_string())
        }
        "orchestration_deliver" => {
            let msg: crate::protocol::OrchestrationMessage = serde_json::from_value(payload)
                .map_err(|e| format!("Invalid orchestration_deliver payload: {e}"))?;
            let inserted = manager.deliver_incoming_orchestration_message(msg).await?;
            Ok(serde_json::json!({ "ok": true, "inserted": inserted }))
        }
        "orchestration_send" => {
            let req: crate::protocol::OrchestrationSendRequest = serde_json::from_value(payload)
                .map_err(|e| format!("Invalid orchestration_send payload: {e}"))?;
            let msg = manager.send_orchestration_message(req).await?;
            serde_json::to_value(msg).map_err(|e| e.to_string())
        }
        "orchestration_reply" => {
            let req: crate::protocol::OrchestrationReplyRequest = serde_json::from_value(payload)
                .map_err(|e| format!("Invalid orchestration_reply payload: {e}"))?;
            let msg = manager.reply_orchestration_message(req).await?;
            serde_json::to_value(msg).map_err(|e| e.to_string())
        }
        "orchestration_inbox" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let pending_only = payload
                .get("pending_only")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let limit = payload
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(50) as usize;
            let msgs = manager.list_inbox(&bot_id, pending_only, limit).await?;
            Ok(serde_json::json!({ "messages": msgs }))
        }
        "list_bot_dispatches" => {
            let bot_id = req_str(&payload, "bot_id")?;
            let limit = payload
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(100) as usize;
            let list = manager
                .storage()
                .list_dispatches_for_bot(&bot_id, limit)
                .unwrap_or_default();
            serde_json::to_value(list).map_err(|e| e.to_string())
        }
        other => Err(format!("Unsupported node RPC method: {other}")),
    }
}

fn req_str(payload: &serde_json::Value, key: &str) -> Result<String, String> {
    payload
        .get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| format!("Missing required string field '{key}'"))
}

pub fn default_node_id() -> String {
    if let Ok(id) = std::env::var("FLOCK_NODE_ID") {
        if !id.trim().is_empty() {
            return id.trim().to_string();
        }
    }
    if let Ok(host) = std::env::var("HOSTNAME") {
        if !host.trim().is_empty() {
            return host.trim().to_ascii_lowercase();
        }
    }
    if std::env::consts::OS == "macos" {
        "macbook".to_string()
    } else {
        format!("node-{}", std::env::consts::OS)
    }
}

pub fn default_node_display_name() -> String {
    if let Ok(name) = std::env::var("FLOCK_NODE_NAME") {
        if !name.trim().is_empty() {
            return name.trim().to_string();
        }
    }
    if std::env::consts::OS == "macos" {
        "MacBook".to_string()
    } else {
        format!("Linux Node ({})", std::env::consts::ARCH)
    }
}

pub fn resolve_node_workdir(flag: Option<String>) -> Option<String> {
    flag.map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .map(|p: PathBuf| p.to_string_lossy().to_string())
        })
}
