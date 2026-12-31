use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, oneshot, RwLock};
use tracing::{info, warn};
use uuid::Uuid;

use crate::bot_manager::orchestration::{BoxFuture, OrchestrationRelay};
use crate::bot_manager::BotManager;
use crate::protocol::{
    BotState, DeviceNode, HubToNodeMessage, NodeToHubMessage, OrchestrationMessage, ServerEvent,
};

pub const LOCAL_HUB_NODE_ID: &str = "hub";

struct RemoteNodeEntry {
    info: DeviceNode,
    tx: mpsc::UnboundedSender<HubToNodeMessage>,
    bot_ids: HashSet<String>,
}

struct NodeHubInner {
    hub_name: String,
    started_at: chrono::DateTime<Utc>,
    nodes: HashMap<String, RemoteNodeEntry>,
    /// Mirrored Bot states owned by connected remote DeviceNodes (keyed by bot_id).
    remote_bots: HashMap<String, BotState>,
    /// Pending Hub -> Node RPC requests awaiting `RpcResponse`.
    pending_rpcs: HashMap<String, oneshot::Sender<Result<serde_json::Value, String>>>,
}

/// Upstream Hub REST client attached when this daemon runs in hybrid node mode
/// (`flock-daemon serve --hub <url>`), allowing local agents to discover devices
/// and dispatch/message Bots on the Hub or any sibling DeviceNode.
#[derive(Clone)]
pub struct UpstreamHubClient {
    hub_url: String,
    auth_token: Option<String>,
    self_node_id: String,
    self_node_name: String,
    client: reqwest::Client,
}

impl UpstreamHubClient {
    pub fn new(
        hub_url: String,
        auth_token: Option<String>,
        self_node_id: String,
        self_node_name: String,
    ) -> Self {
        let base = hub_url.trim().trim_end_matches('/');
        let http_base = if let Some(rest) = base.strip_prefix("wss://") {
            format!("https://{rest}")
        } else if let Some(rest) = base.strip_prefix("ws://") {
            format!("http://{rest}")
        } else {
            base.to_string()
        };
        let http_base = http_base
            .strip_suffix("/ws/node")
            .unwrap_or(&http_base)
            .trim_end_matches('/')
            .to_string();
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_default();
        Self {
            hub_url: http_base,
            auth_token: auth_token.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()),
            self_node_id,
            self_node_name,
            client,
        }
    }

    pub fn self_node_id(&self) -> &str {
        &self.self_node_id
    }

    pub fn is_self_target(&self, requested: &str) -> bool {
        let lower = requested.trim().to_ascii_lowercase();
        if matches!(lower.as_str(), "local" | "self") {
            return true;
        }
        if lower == self.self_node_id.to_ascii_lowercase()
            || lower == self.self_node_name.to_ascii_lowercase()
        {
            return true;
        }
        false
    }

    fn apply_auth(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        if let Some(tok) = self.auth_token.as_deref() {
            req.bearer_auth(tok)
        } else {
            req
        }
    }

    pub async fn get_json(&self, path: &str) -> Result<serde_json::Value, String> {
        let url = format!("{}{}", self.hub_url, path);
        let resp = self
            .apply_auth(self.client.get(&url))
            .send()
            .await
            .map_err(|e| format!("Upstream Hub GET {path} failed: {e}"))?;
        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| format!("Failed reading Hub response for {path}: {e}"))?;
        if !status.is_success() {
            return Err(format!("Upstream Hub GET {path} returned {status}: {body}"));
        }
        serde_json::from_str(&body)
            .map_err(|e| format!("Invalid JSON from Hub GET {path}: {e}"))
    }

    pub async fn post_json(
        &self,
        path: &str,
        payload: &serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let url = format!("{}{}", self.hub_url, path);
        let resp = self
            .apply_auth(self.client.post(&url).json(payload))
            .send()
            .await
            .map_err(|e| format!("Upstream Hub POST {path} failed: {e}"))?;
        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| format!("Failed reading Hub response for {path}: {e}"))?;
        if !status.is_success() {
            return Err(format!("Upstream Hub POST {path} returned {status}: {body}"));
        }
        if body.trim().is_empty() {
            return Ok(serde_json::json!({ "ok": true }));
        }
        serde_json::from_str(&body)
            .map_err(|e| format!("Invalid JSON from Hub POST {path}: {e}"))
    }
}

/// Central Hub registry managing connected remote DeviceNodes (e.g. MacBook Pro)
/// over outbound reverse WebSocket tunnels (`/ws/node`), mirroring their Bots and
/// routing RPC commands transparently from iPhone / Web / MCP clients.
#[derive(Clone)]
pub struct NodeHub {
    inner: Arc<RwLock<NodeHubInner>>,
    upstream: Option<UpstreamHubClient>,
}

impl NodeHub {
    pub fn new(hub_name: Option<String>) -> Self {
        let resolved_name = hub_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(default_hub_name);
        Self {
            inner: Arc::new(RwLock::new(NodeHubInner {
                hub_name: resolved_name,
                started_at: Utc::now(),
                nodes: HashMap::new(),
                remote_bots: HashMap::new(),
                pending_rpcs: HashMap::new(),
            })),
            upstream: None,
        }
    }

    pub fn with_upstream(mut self, upstream: UpstreamHubClient) -> Self {
        self.upstream = Some(upstream);
        self
    }

    pub fn upstream(&self) -> Option<&UpstreamHubClient> {
        self.upstream.as_ref()
    }

    /// Builds the `DeviceNode` descriptor for this local Hub server.
    pub async fn local_node(&self, local_bot_count: usize) -> DeviceNode {
        let (hub_name, started_at) = {
            let guard = self.inner.read().await;
            (guard.hub_name.clone(), guard.started_at)
        };
        let default_workdir = std::env::current_dir()
            .ok()
            .map(|p| p.to_string_lossy().to_string());
        DeviceNode {
            id: LOCAL_HUB_NODE_ID.to_string(),
            name: hub_name,
            os: std::env::consts::OS.to_string(),
            arch: std::env::consts::ARCH.to_string(),
            online: true,
            is_local: true,
            runtimes: crate::runtimes::detect_runtimes_with_refresh(false),
            default_workdir,
            bot_count: local_bot_count,
            connected_at: started_at,
            last_seen_at: Utc::now(),
        }
    }

    /// Lists all device nodes (local Hub first, followed by connected remote nodes).
    pub async fn list_nodes(&self, local_bot_count: usize) -> Vec<DeviceNode> {
        let local = self.local_node(local_bot_count).await;
        let guard = self.inner.read().await;
        let mut remotes: Vec<DeviceNode> = guard.nodes.values().map(|e| e.info.clone()).collect();
        remotes.sort_by_key(|a| a.name.to_lowercase());
        let mut out = Vec::with_capacity(1 + remotes.len());
        out.push(local);
        out.extend(remotes);
        out
    }

    /// Returns all mirrored `BotState`s from connected remote nodes (stamped with `node_id`).
    pub async fn list_remote_bots(&self) -> Vec<BotState> {
        let guard = self.inner.read().await;
        let mut bots: Vec<BotState> = guard.remote_bots.values().cloned().collect();
        bots.sort_by_key(|b| std::cmp::Reverse(b.created_at));
        bots
    }

    /// Returns true if the given node ID is local Hub or an online remote node.
    pub async fn is_node_online(&self, node_id: &str) -> bool {
        if node_id == LOCAL_HUB_NODE_ID || node_id == "hub" {
            return true;
        }
        let guard = self.inner.read().await;
        guard.nodes.get(node_id).is_some_and(|n| n.info.online)
    }

    /// Returns the owning remote `node_id` if `bot_id` lives on an online connected remote node.
    pub async fn find_bot_node(&self, bot_id: &str) -> Option<String> {
        let guard = self.inner.read().await;
        let node_id = guard
            .remote_bots
            .get(bot_id)
            .and_then(|b| b.node_id.clone())?;
        if guard.nodes.get(&node_id).is_some_and(|n| n.info.online) {
            Some(node_id)
        } else {
            None
        }
    }

    /// Resolves a user/MCP-supplied `node_id` (ID, display name, or OS hint such as `"macos"`/`"mac"`)
    /// into `Ok(None)` for the local Hub or `Ok(Some(remote_node_id))` for a connected remote node.
    pub async fn resolve_target_node(
        &self,
        requested: Option<&str>,
    ) -> Result<Option<String>, String> {
        let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        let lower = raw.to_ascii_lowercase();
        if matches!(lower.as_str(), "hub" | "local" | "self") {
            return Ok(None);
        }

        let guard = self.inner.read().await;

        // 1. Exact ID match
        if let Some(entry) = guard.nodes.get(raw) {
            if entry.info.online {
                return Ok(Some(entry.info.id.clone()));
            }
        }
        // 2. Case-insensitive ID or name match
        for entry in guard.nodes.values() {
            if entry.info.online
                && (entry.info.id.eq_ignore_ascii_case(raw)
                    || entry.info.name.eq_ignore_ascii_case(raw))
            {
                return Ok(Some(entry.info.id.clone()));
            }
        }
        // 3. Hub name match
        if guard.hub_name.eq_ignore_ascii_case(raw) {
            return Ok(None);
        }
        // 4. OS hint match ("mac" / "macos" / "darwin" / "linux")
        let target_os = match lower.as_str() {
            "mac" | "macos" | "darwin" | "macbook" => Some("macos"),
            "linux" | "server" => Some("linux"),
            "windows" | "win" => Some("windows"),
            _ => None,
        };
        if let Some(os) = target_os {
            if let Some(entry) = guard
                .nodes
                .values()
                .find(|e| e.info.online && e.info.os.eq_ignore_ascii_case(os))
            {
                return Ok(Some(entry.info.id.clone()));
            }
            if std::env::consts::OS.eq_ignore_ascii_case(os) {
                return Ok(None);
            }
        }

        Err(format!(
            "Device node '{raw}' is not connected. Call flock_list_nodes to see online devices."
        ))
    }

    /// Sends an RPC command to a connected remote node over its reverse WS tunnel and awaits the result.
    pub async fn rpc(
        &self,
        node_id: &str,
        method: &str,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let request_id = Uuid::new_v4().to_string();
        let (resp_tx, resp_rx) = oneshot::channel();

        let node_tx = {
            let mut guard = self.inner.write().await;
            let entry = guard
                .nodes
                .get(node_id)
                .ok_or_else(|| format!("Remote node '{node_id}' is offline"))?;
            let tx = entry.tx.clone();
            guard.pending_rpcs.insert(request_id.clone(), resp_tx);
            tx
        };

        let msg = HubToNodeMessage::RpcRequest {
            request_id: request_id.clone(),
            method: method.to_string(),
            payload,
        };
        if node_tx.send(msg).is_err() {
            self.inner.write().await.pending_rpcs.remove(&request_id);
            return Err(format!("Remote node '{node_id}' tunnel closed"));
        }

        match tokio::time::timeout(Duration::from_secs(30), resp_rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(format!(
                "Remote node '{node_id}' disconnected before responding to '{method}'"
            )),
            Err(_) => {
                self.inner.write().await.pending_rpcs.remove(&request_id);
                Err(format!(
                    "Timed out waiting for remote node '{node_id}' to complete '{method}'"
                ))
            }
        }
    }

    /// Handles an incoming `/ws/node` reverse-tunnel WebSocket connection from a remote DeviceNode.
    pub async fn handle_node_socket(&self, socket: WebSocket, manager: BotManager) {
        let (mut ws_tx, mut ws_rx) = socket.split();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<HubToNodeMessage>();

        let send_task = tokio::spawn(async move {
            while let Some(msg) = out_rx.recv().await {
                if let Ok(json) = serde_json::to_string(&msg) {
                    if ws_tx.send(Message::Text(json.into())).await.is_err() {
                        break;
                    }
                }
            }
        });

        let mut registered_node_id: Option<String> = None;

        while let Some(Ok(frame)) = ws_rx.next().await {
            let Message::Text(text) = frame else {
                continue;
            };
            let parsed = match serde_json::from_str::<NodeToHubMessage>(&text) {
                Ok(m) => m,
                Err(err) => {
                    warn!("Invalid message on /ws/node: {err}");
                    continue;
                }
            };

            match parsed {
                NodeToHubMessage::Hello {
                    node_id,
                    name,
                    os,
                    arch,
                    runtimes,
                    default_workdir,
                    bots,
                } => {
                    let clean_id = sanitize_node_id(&node_id);
                    let now = Utc::now();
                    let mut stamped_bots = Vec::with_capacity(bots.len());
                    let mut bot_ids = HashSet::with_capacity(bots.len());
                    for mut bot in bots {
                        bot.node_id = Some(clean_id.clone());
                        bot_ids.insert(bot.id.clone());
                        stamped_bots.push(bot);
                    }

                    let node_info = DeviceNode {
                        id: clean_id.clone(),
                        name: if name.trim().is_empty() {
                            clean_id.clone()
                        } else {
                            name.trim().to_string()
                        },
                        os,
                        arch,
                        online: true,
                        is_local: false,
                        runtimes,
                        default_workdir,
                        bot_count: stamped_bots.len(),
                        connected_at: now,
                        last_seen_at: now,
                    };

                    {
                        let mut guard = self.inner.write().await;
                        // Remove any stale bots from a previous session of the same node_id
                        if let Some(prev) = guard.nodes.remove(&clean_id) {
                            for old_bot_id in prev.bot_ids {
                                guard.remote_bots.remove(&old_bot_id);
                            }
                        }
                        for bot in &stamped_bots {
                            guard.remote_bots.insert(bot.id.clone(), bot.clone());
                        }
                        guard.nodes.insert(
                            clean_id.clone(),
                            RemoteNodeEntry {
                                info: node_info.clone(),
                                tx: out_tx.clone(),
                                bot_ids,
                            },
                        );
                    }

                    registered_node_id = Some(clean_id.clone());
                    info!(
                        "Remote DeviceNode connected: {} ({}, os={}, bots={})",
                        node_info.name, node_info.id, node_info.os, node_info.bot_count
                    );

                    // Broadcast updated node roster + mirrored bots to all connected UI clients
                    let local_count = manager.list_bots().await.len();
                    let all_nodes = self.list_nodes(local_count).await;
                    manager.broadcast_event(ServerEvent::NodesUpdated { nodes: all_nodes });
                    for bot in stamped_bots {
                        manager.broadcast_event(ServerEvent::BotUpdated { bot });
                    }
                }
                NodeToHubMessage::Heartbeat { bot_count } => {
                    if let Some(ref nid) = registered_node_id {
                        let mut guard = self.inner.write().await;
                        if let Some(entry) = guard.nodes.get_mut(nid) {
                            entry.info.last_seen_at = Utc::now();
                            entry.info.bot_count = bot_count;
                        }
                    }
                }
                NodeToHubMessage::Event { event } => {
                    let Some(ref nid) = registered_node_id else {
                        continue;
                    };
                    match event {
                        ServerEvent::BotUpdated { mut bot } => {
                            bot.node_id = Some(nid.clone());
                            let mut count_changed = false;
                            {
                                let mut guard = self.inner.write().await;
                                guard.remote_bots.insert(bot.id.clone(), bot.clone());
                                if let Some(entry) = guard.nodes.get_mut(nid) {
                                    let inserted = entry.bot_ids.insert(bot.id.clone());
                                    if inserted {
                                        entry.info.bot_count = entry.bot_ids.len();
                                        count_changed = true;
                                    }
                                    entry.info.last_seen_at = Utc::now();
                                }
                            }
                            manager.broadcast_event(ServerEvent::BotUpdated { bot });
                            if count_changed {
                                let local_count = manager.list_bots().await.len();
                                let nodes = self.list_nodes(local_count).await;
                                manager.broadcast_event(ServerEvent::NodesUpdated { nodes });
                            }
                        }
                        ServerEvent::BotRemoved { bot_id } => {
                            {
                                let mut guard = self.inner.write().await;
                                guard.remote_bots.remove(&bot_id);
                                if let Some(entry) = guard.nodes.get_mut(nid) {
                                    entry.bot_ids.remove(&bot_id);
                                    entry.info.bot_count = entry.bot_ids.len();
                                    entry.info.last_seen_at = Utc::now();
                                }
                            }
                            manager.broadcast_event(ServerEvent::BotRemoved { bot_id });
                            let local_count = manager.list_bots().await.len();
                            let nodes = self.list_nodes(local_count).await;
                            manager.broadcast_event(ServerEvent::NodesUpdated { nodes });
                        }
                        other @ (ServerEvent::BotStreamDraft { .. }
                        | ServerEvent::BotTerminalChunk { .. }
                        | ServerEvent::BotViewportFrame { .. }
                        | ServerEvent::DispatchUpdated { .. }) => {
                            manager.broadcast_event(other);
                        }
                        _ => {}
                    }
                }
                NodeToHubMessage::RpcResponse {
                    request_id,
                    ok,
                    payload,
                    error,
                } => {
                    let waiter = self.inner.write().await.pending_rpcs.remove(&request_id);
                    if let Some(tx) = waiter {
                        let res = if ok {
                            Ok(payload.unwrap_or(serde_json::Value::Null))
                        } else {
                            Err(error.unwrap_or_else(|| "Remote node RPC failed".to_string()))
                        };
                        let _ = tx.send(res);
                    }
                }
                NodeToHubMessage::OrchestrationDeliver { mut message } => {
                    let Some(ref nid) = registered_node_id else {
                        let _ = out_tx.send(HubToNodeMessage::OrchestrationAck {
                            message_id: message.id,
                            ok: false,
                            error: Some("Node not registered".into()),
                        });
                        continue;
                    };
                    // Stamp authenticated connection's node_id to prevent forged origin_node_id.
                    message.origin_node_id = Some(nid.clone());
                    let msg_id = message.id.clone();
                    let target_local = manager.get_bot(&message.to_bot_id).await.is_some();
                    let ack = if target_local {
                        match manager.deliver_incoming_orchestration_message(message).await {
                            Ok(_) => HubToNodeMessage::OrchestrationAck {
                                message_id: msg_id,
                                ok: true,
                                error: None,
                            },
                            Err(err) => HubToNodeMessage::OrchestrationAck {
                                message_id: msg_id,
                                ok: false,
                                error: Some(err),
                            },
                        }
                    } else if let Some(target_node) = self.find_bot_node(&message.to_bot_id).await {
                        match self
                            .rpc(
                                &target_node,
                                "orchestration_deliver",
                                serde_json::to_value(&message).unwrap_or(serde_json::Value::Null),
                            )
                            .await
                        {
                            Ok(_) => HubToNodeMessage::OrchestrationAck {
                                message_id: msg_id,
                                ok: true,
                                error: None,
                            },
                            Err(err) => HubToNodeMessage::OrchestrationAck {
                                message_id: msg_id,
                                ok: false,
                                error: Some(err),
                            },
                        }
                    } else {
                        // Keep on sender outbox by returning ok=false so sender retries on reconnect.
                        HubToNodeMessage::OrchestrationAck {
                            message_id: msg_id,
                            ok: false,
                            error: Some(format!(
                                "Target Bot not reachable on Hub or connected nodes: {}",
                                message.to_bot_id
                            )),
                        }
                    };
                    let _ = out_tx.send(ack);
                }
                NodeToHubMessage::OrchestrationAck {
                    message_id,
                    ok,
                    error,
                } => {
                    if ok {
                        let _ = manager.storage().delete_orchestration_outbox(&message_id);
                    } else {
                        let err_msg = error.unwrap_or_else(|| "Remote delivery rejected".into());
                        let _ = manager
                            .storage()
                            .mark_orchestration_outbox_attempt(&message_id, 2, &err_msg);
                    }
                }
            }
        }

        // Cleanup on disconnect
        send_task.abort();
        if let Some(nid) = registered_node_id {
            let removed_bot_ids = {
                let mut guard = self.inner.write().await;
                let mut removed = Vec::new();
                if let Some(entry) = guard.nodes.remove(&nid) {
                    for bid in entry.bot_ids {
                        guard.remote_bots.remove(&bid);
                        removed.push(bid);
                    }
                }
                removed
            };
            info!("Remote DeviceNode disconnected: {nid}");
            for bot_id in removed_bot_ids {
                manager.broadcast_event(ServerEvent::BotRemoved { bot_id });
            }
            let local_count = manager.list_bots().await.len();
            let nodes = self.list_nodes(local_count).await;
            manager.broadcast_event(ServerEvent::NodesUpdated { nodes });
        }
    }
}

impl OrchestrationRelay for NodeHub {
    fn self_node_id(&self) -> String {
        self.upstream()
            .map(|u| u.self_node_id().to_string())
            .unwrap_or_else(|| LOCAL_HUB_NODE_ID.to_string())
    }

    fn resolve_bot_owner<'a>(&'a self, bot_id: &'a str) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            if let Some(nid) = self.find_bot_node(bot_id).await {
                return Some(nid);
            }
            if self.upstream().is_some() {
                return Some(LOCAL_HUB_NODE_ID.to_string());
            }
            None
        })
    }

    fn bot_exists<'a>(&'a self, bot_id: &'a str) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            if self.find_bot_node(bot_id).await.is_some() {
                return true;
            }
            if let Some(upstream) = self.upstream() {
                return upstream
                    .get_json(&format!("/api/bots/{bot_id}"))
                    .await
                    .is_ok();
            }
            false
        })
    }

    fn deliver<'a>(&'a self, msg: &'a OrchestrationMessage) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            let payload = serde_json::to_value(msg)
                .map_err(|e| format!("Failed to serialize orchestration message: {e}"))?;
            if let Some(target_node) = self.find_bot_node(&msg.to_bot_id).await {
                self.rpc(&target_node, "orchestration_deliver", payload)
                    .await?;
                return Ok(());
            }
            if let Some(upstream) = self.upstream() {
                upstream
                    .post_json("/api/orchestration/deliver", &payload)
                    .await?;
                return Ok(());
            }
            Err(format!(
                "No connected route for orchestration target Bot {}",
                msg.to_bot_id
            ))
        })
    }

    fn fetch_inbox<'a>(
        &'a self,
        bot_id: &'a str,
        pending_only: bool,
        limit: usize,
    ) -> BoxFuture<'a, Result<Vec<OrchestrationMessage>, String>> {
        Box::pin(async move {
            let val = if let Some(target_node) = self.find_bot_node(bot_id).await {
                self.rpc(
                    &target_node,
                    "orchestration_inbox",
                    serde_json::json!({
                        "bot_id": bot_id,
                        "pending_only": pending_only,
                        "limit": limit,
                    }),
                )
                .await?
            } else if let Some(upstream) = self.upstream() {
                upstream
                    .get_json(&format!(
                        "/api/orchestration/inbox/{bot_id}?pending_only={pending_only}&limit={limit}"
                    ))
                    .await?
            } else {
                return Err(format!("Target Bot not found on any connected node: {bot_id}"));
            };
            let arr = val
                .get("messages")
                .cloned()
                .unwrap_or(val);
            serde_json::from_value::<Vec<OrchestrationMessage>>(arr)
                .map_err(|e| format!("Invalid inbox response payload: {e}"))
        })
    }

    fn get_message<'a>(
        &'a self,
        message_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<OrchestrationMessage>, String>> {
        Box::pin(async move {
            if let Some(upstream) = self.upstream() {
                let val = upstream
                    .get_json(&format!("/api/orchestration/messages/{message_id}"))
                    .await;
                if let Ok(v) = val {
                    if let Ok(msg) = serde_json::from_value::<OrchestrationMessage>(v) {
                        return Ok(Some(msg));
                    }
                }
            }
            Ok(None)
        })
    }
}

fn sanitize_node_id(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-').to_string();
    if trimmed.is_empty() || trimmed == LOCAL_HUB_NODE_ID {
        format!("node-{}", &Uuid::new_v4().to_string()[..8])
    } else {
        trimmed
    }
}

fn default_hub_name() -> String {
    if let Ok(name) = std::env::var("FLOCK_NODE_NAME") {
        if !name.trim().is_empty() {
            return name.trim().to_string();
        }
    }
    if let Ok(host) = std::env::var("HOSTNAME") {
        if !host.trim().is_empty() {
            return format!("Hub ({})", host.trim());
        }
    }
    if std::env::consts::OS == "macos" {
        "Mac Hub".to_string()
    } else {
        "Server Hub".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn resolve_target_node_handles_local_aliases_and_rejects_offline() {
        let hub = NodeHub::new(Some("Cloud Hub".into()));
        assert_eq!(hub.resolve_target_node(None).await.unwrap(), None);
        assert_eq!(hub.resolve_target_node(Some("")).await.unwrap(), None);
        assert_eq!(hub.resolve_target_node(Some("hub")).await.unwrap(), None);
        assert_eq!(hub.resolve_target_node(Some("LOCAL")).await.unwrap(), None);
        assert_eq!(
            hub.resolve_target_node(Some("Cloud Hub")).await.unwrap(),
            None
        );

        let err = hub
            .resolve_target_node(Some("nonexistent-mac"))
            .await
            .unwrap_err();
        assert!(err.contains("not connected"));
    }

    #[test]
    fn sanitize_node_id_blocks_reserved_hub_and_special_chars() {
        assert_eq!(sanitize_node_id("MacBook Pro!"), "macbook-pro");
        let reserved = sanitize_node_id("hub");
        assert_ne!(reserved, "hub");
        assert!(reserved.starts_with("node-"));
    }
}
