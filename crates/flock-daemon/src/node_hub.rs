use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, oneshot, RwLock};
use tracing::{info, warn};
use uuid::Uuid;

use crate::bot_manager::BotManager;
use crate::protocol::{BotState, DeviceNode, HubToNodeMessage, NodeToHubMessage, ServerEvent};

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

/// Central Hub registry managing connected remote DeviceNodes (e.g. MacBook Pro)
/// over outbound reverse WebSocket tunnels (`/ws/node`), mirroring their Bots and
/// routing RPC commands transparently from iPhone / Web / MCP clients.
#[derive(Clone)]
pub struct NodeHub {
    inner: Arc<RwLock<NodeHubInner>>,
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
        }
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

    /// Returns the owning remote `node_id` if `bot_id` lives on a connected remote node.
    pub async fn find_bot_node(&self, bot_id: &str) -> Option<String> {
        let guard = self.inner.read().await;
        guard
            .remote_bots
            .get(bot_id)
            .and_then(|b| b.node_id.clone())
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
                        | ServerEvent::BotViewportFrame { .. }) => {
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
