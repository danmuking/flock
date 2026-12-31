use serde::Deserialize;
use serde_json::{json, Value};

use crate::bot_manager::BotManager;
use crate::node_hub::NodeHub;
use crate::protocol::{
    AgentRuntime, BrowserAction, CreateBotRequest, OrchestrationReplyRequest,
    OrchestrationSendRequest,
};

#[derive(Debug, Deserialize)]
pub struct McpRequest {
    #[allow(dead_code)]
    pub jsonrpc: Option<String>,
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

/// Handles standard Model Context Protocol (MCP) JSON-RPC 2.0 requests over HTTP (`POST /mcp`)
/// exposing browser vision, multi-Bot swarm orchestration, and multi-device Hub+Node tools.
pub async fn handle_mcp_request(manager: &BotManager, hub: &NodeHub, req: McpRequest) -> Value {
    let id = req.id.clone().unwrap_or(Value::Null);

    match req.method.as_str() {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": "flock-orchestrator-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }
        }),
        "notifications/initialized" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {}
        }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "tools": mcp_tool_definitions()
            }
        }),
        "tools/call" => {
            let name = req
                .params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match execute_tool(manager, hub, name, &args).await {
                Ok(content) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": content,
                        "isError": false
                    }
                }),
                Err(err) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": err }],
                        "isError": true
                    }
                }),
            }
        }
        other => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {other}")
            }
        }),
    }
}

pub fn mcp_tool_definitions() -> Value {
    json!([
        // --- Browser Vision & Control Tools ---
        {
            "name": "flock_browser_navigate",
            "description": "Navigate a Bot's isolated headless Chromium viewport to a URL.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bot_id": { "type": "string", "description": "Target Flock Bot ID (available in $FLOCK_BOT_ID)" },
                    "url": { "type": "string", "description": "HTTP/HTTPS URL to open" }
                },
                "required": ["bot_id", "url"]
            }
        },
        {
            "name": "flock_browser_click",
            "description": "Click at normalized viewport coordinates (x, y in 0.0..1.0) inside a Bot's isolated browser.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bot_id": { "type": "string" },
                    "x": { "type": "number", "minimum": 0, "maximum": 1 },
                    "y": { "type": "number", "minimum": 0, "maximum": 1 }
                },
                "required": ["bot_id", "x", "y"]
            }
        },
        {
            "name": "flock_browser_type",
            "description": "Type text into the currently focused element in a Bot's isolated browser.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bot_id": { "type": "string" },
                    "text": { "type": "string" }
                },
                "required": ["bot_id", "text"]
            }
        },
        {
            "name": "flock_browser_screenshot",
            "description": "Capture the current live JPEG screenshot of a Bot's isolated browser viewport.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bot_id": { "type": "string" }
                },
                "required": ["bot_id"]
            }
        },
        {
            "name": "flock_browser_console_errors",
            "description": "Return recent JavaScript console errors and uncaught exceptions captured from a Bot's browser.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bot_id": { "type": "string" }
                },
                "required": ["bot_id"]
            }
        },
        {
            "name": "flock_browser_highlight",
            "description": "Draw a labeled highlight box on the live preview screen to show the user what changed or guide them (Skydive-style on-screen overlay).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bot_id": { "type": "string" },
                    "x": { "type": "number", "minimum": 0, "maximum": 1 },
                    "y": { "type": "number", "minimum": 0, "maximum": 1 },
                    "width": { "type": "number", "minimum": 0, "maximum": 1 },
                    "height": { "type": "number", "minimum": 0, "maximum": 1 },
                    "label": { "type": "string" },
                    "color": { "type": "string", "description": "Optional CSS accent name: emerald | amber | sky | rose" }
                },
                "required": ["bot_id", "x", "y", "width", "height", "label"]
            }
        },
        // --- Multi-Bot & Multi-Device Swarm Orchestration Tools ---
        {
            "name": "flock_list_nodes",
            "description": "List all online compute devices connected to this Flock Hub (the cloud Linux Server Hub plus any connected Mac/Linux DeviceNodes) with their node_id, OS, installed CLI runtimes, default workdir, and active bot count.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "flock_spawn_bot",
            "description": "Spawn a new Worker Bot in its own isolated git worktree with an independent interactive window. Supports targeting a specific device via node_id (e.g. 'macbook-pro', 'macos', or 'hub'), specifying any Agent CLI runtime and model, parent_bot_id, and depends_on.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Required human-readable Bot name (e.g. api-worker, mac-ios-tester)" },
                    "goal": { "type": "string", "description": "Task instructions for the Worker Bot" },
                    "node_id": {
                        "type": "string",
                        "description": "Optional target DeviceNode ID, display name, or OS hint (e.g. 'macbook-pro', 'macos', 'hub'). Omit to run on the local Hub server."
                    },
                    "runtime": {
                        "type": "string",
                        "enum": [
                            "codebuddy",
                            "claude_code",
                            "codex",
                            "cursor_cli",
                            "gemini_cli",
                            "open_code",
                            "antigravity",
                            "aider",
                            "shell",
                            "simulated"
                        ],
                        "description": "Optional Agent CLI runtime. OMIT to automatically inherit the parent Lead Bot's active runtime unless the user explicitly asks for another CLI."
                    },
                    "model": {
                        "type": "string",
                        "description": "Optional AI model ID. OMIT to inherit the parent Lead Bot's active model."
                    },
                    "parent_bot_id": { "type": "string", "description": "Optional Lead Bot ID ($FLOCK_BOT_ID); when set, completion results are automatically sent back to this parent Bot" },
                    "depends_on": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Upstream Bot IDs that must finish before this Worker starts"
                    },
                    "repo_path": { "type": "string" },
                    "preview_url": { "type": "string" }
                },
                "required": ["name", "goal"]
            }
        },
        {
            "name": "flock_list_bots",
            "description": "List all Bots across the Hub and connected remote DeviceNodes with their IDs, node_id, status, summary, parent_bot_id, and depends_on.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "flock_message_bot",
            "description": "Send a direct handoff or coordination message from one Bot to another Bot.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "from_bot_id": { "type": "string" },
                    "to_bot_id": { "type": "string" },
                    "text": { "type": "string" }
                },
                "required": ["to_bot_id", "text"]
            }
        },
        {
            "name": "flock_dispatch_send",
            "description": "Orca-style Task & Session Reuse: atomically claim an idle/done Worker Bot (by worker_bot_id or previous dispatch_id) for a follow-up task, reusing its existing git worktree, branch, and persisted CLI session (--resume). Fails with CONFLICT if the worker is busy.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target_id": {
                        "type": "string",
                        "description": "Existing Worker Bot ID or previous dispatch_id to reuse"
                    },
                    "prompt": {
                        "type": "string",
                        "description": "Follow-up task instructions for the reused Worker Bot"
                    },
                    "from_bot_id": {
                        "type": "string",
                        "description": "Optional Lead Bot ID ($FLOCK_BOT_ID) to wake when this follow-up dispatch finishes"
                    }
                },
                "required": ["target_id", "prompt"]
            }
        },
        {
            "name": "flock_get_bot_diff",
            "description": "Inspect the changed files and unified diff produced by a Worker Bot in its isolated worktree.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bot_id": { "type": "string" }
                },
                "required": ["bot_id"]
            }
        },
        {
            "name": "flock_report_done",
            "description": "Explicitly report worker task completion (worker_done) to the Coordinator Bot's durable mailbox and trigger burst-coalesced push-wake delivery. Fenced by dispatch_id so completion is reported at most once.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "from_bot_id": { "type": "string", "description": "Worker Bot ID ($FLOCK_BOT_ID)" },
                    "to_bot_id": { "type": "string", "description": "Optional Coordinator Bot ID (defaults to worker's parent_bot_id)" },
                    "dispatch_id": { "type": "string", "description": "Active Dispatch ID from the worker's Dispatch Preamble" },
                    "outcome": { "type": "string", "enum": ["succeeded", "failed"], "description": "Use failed only if you could not finish; finished work with bugs/test failures is succeeded with findings in body." },
                    "subject": { "type": "string", "description": "Short completion status line" },
                    "body": { "type": "string", "description": "Concise 3-sentence summary: what you did, what you found, what remains" },
                    "files_modified": { "type": "array", "items": { "type": "string" } },
                    "report_path": { "type": "string" }
                },
                "required": ["from_bot_id", "outcome", "subject", "body"]
            }
        },
        {
            "name": "flock_ask_parent",
            "description": "Ask the parent Coordinator Bot a question (kind=question), escalate a blocker (kind=escalation), or record a passive progress note (kind=status). Wakes the Coordinator for questions/escalations.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "from_bot_id": { "type": "string", "description": "Worker Bot ID ($FLOCK_BOT_ID)" },
                    "to_bot_id": { "type": "string", "description": "Optional Coordinator Bot ID (defaults to worker's parent_bot_id)" },
                    "kind": { "type": "string", "enum": ["question", "escalation", "status"] },
                    "subject": { "type": "string" },
                    "question": { "type": "string", "description": "Question, blocker details, or progress note" }
                },
                "required": ["from_bot_id", "question"]
            }
        },
        {
            "name": "flock_reply_message",
            "description": "Reply to a Worker Bot's question or escalation by message ID, automatically waking that Worker with your answer.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "reply_to_id": { "type": "string", "description": "Message ID of the worker's question/escalation" },
                    "from_bot_id": { "type": "string", "description": "Optional Coordinator Bot ID" },
                    "body": { "type": "string", "description": "Answer or guidance for the worker" }
                },
                "required": ["reply_to_id", "body"]
            }
        },
        {
            "name": "flock_check_inbox",
            "description": "Inspect pending or recent orchestration mailbox messages for a Bot.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bot_id": { "type": "string", "description": "Target Bot ID ($FLOCK_BOT_ID)" },
                    "pending_only": { "type": "boolean" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
                },
                "required": ["bot_id"]
            }
        },
        {
            "name": "flock_list_jobs",
            "description": "List local Todo jobs and synced external issues (GitHub Issues, HTTP JSON feeds).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "status": { "type": "string", "enum": ["todo", "in_progress", "done"], "description": "Optional status filter" },
                    "source_id": { "type": "string", "description": "Optional job source ID filter (e.g. 'local')" },
                    "query": { "type": "string", "description": "Optional keyword filter across title, description, and labels" }
                }
            }
        },
        {
            "name": "flock_create_job",
            "description": "Create a new local Todo / Job item in SQLite.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "Short task title" },
                    "description": { "type": "string", "description": "Optional detailed specification" },
                    "priority": { "type": "string", "enum": ["low", "normal", "high"] },
                    "labels": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["title"]
            }
        },
        {
            "name": "flock_update_job",
            "description": "Update an existing local Job's title, description, status, priority, labels, or linked_bot_id.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Local Job ID (e.g. job-...)" },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "status": { "type": "string", "enum": ["todo", "in_progress", "done"] },
                    "priority": { "type": "string", "enum": ["low", "normal", "high"] },
                    "labels": { "type": "array", "items": { "type": "string" } },
                    "linked_bot_id": { "type": "string" }
                },
                "required": ["id"]
            }
        },
        {
            "name": "flock_dispatch_job",
            "description": "Dispatch a Job to either an existing idle Worker Bot (follow-up reuse) or a newly spawned Worker Bot.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Job ID" },
                    "target_bot_id": { "type": "string", "description": "Optional existing idle Worker Bot ID to reuse" },
                    "parent_bot_id": { "type": "string", "description": "Optional Lead Bot ID ($FLOCK_BOT_ID)" },
                    "runtime": { "type": "string" },
                    "model": { "type": "string" },
                    "repo_path": { "type": "string" },
                    "node_id": { "type": "string" }
                },
                "required": ["id"]
            }
        }
    ])
}

async fn execute_tool(
    manager: &BotManager,
    hub: &NodeHub,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    match name {
        "flock_list_nodes" => {
            if let Some(upstream) = hub.upstream() {
                if let Ok(Value::Array(nodes)) = upstream.get_json("/api/nodes").await {
                    let compact: Vec<Value> = nodes
                        .into_iter()
                        .map(|n| {
                            let installed_runtimes: Vec<String> = n
                                .get("runtimes")
                                .and_then(|v| v.as_array())
                                .map(|arr| {
                                    arr.iter()
                                        .filter(|r| r.get("installed").and_then(|v| v.as_bool()).unwrap_or(false))
                                        .filter_map(|r| r.get("label").and_then(|v| v.as_str()).map(String::from))
                                        .collect()
                                })
                                .unwrap_or_default();
                            let id = n.get("id").and_then(|v| v.as_str()).unwrap_or_default().to_string();
                            let is_self = id == upstream.self_node_id();
                            json!({
                                "id": id,
                                "name": n.get("name"),
                                "os": n.get("os"),
                                "arch": n.get("arch"),
                                "online": n.get("online"),
                                "is_local": is_self,
                                "default_workdir": n.get("default_workdir"),
                                "bot_count": n.get("bot_count"),
                                "installed_runtimes": installed_runtimes,
                            })
                        })
                        .collect();
                    return Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() }]));
                }
            }
            let local_count = manager.list_bots().await.len();
            let nodes = hub.list_nodes(local_count).await;
            let compact: Vec<Value> = nodes
                .into_iter()
                .map(|n| {
                    let installed_runtimes: Vec<String> = n
                        .runtimes
                        .into_iter()
                        .filter(|r| r.installed)
                        .map(|r| r.label)
                        .collect();
                    json!({
                        "id": n.id,
                        "name": n.name,
                        "os": n.os,
                        "arch": n.arch,
                        "online": n.online,
                        "is_local": n.is_local,
                        "default_workdir": n.default_workdir,
                        "bot_count": n.bot_count,
                        "installed_runtimes": installed_runtimes,
                    })
                })
                .collect();
            Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() }]))
        }
        "flock_list_bots" => {
            if let Some(upstream) = hub.upstream() {
                if let Ok(Value::Array(bots)) = upstream.get_json("/api/bots").await {
                    let compact: Vec<Value> = bots
                        .into_iter()
                        .map(|b| {
                            let status_str = b.get("status").and_then(|v| v.as_str()).unwrap_or("");
                            let reusable = !matches!(status_str, "thinking" | "working");
                            json!({
                                "id": b.get("id"),
                                "node_id": b.get("node_id").and_then(|v| v.as_str()).unwrap_or("hub"),
                                "name": b.get("name"),
                                "status": b.get("status"),
                                "reusable": reusable,
                                "summary": b.get("summary"),
                                "parent_bot_id": b.get("parent_bot_id"),
                                "depends_on": b.get("depends_on"),
                                "branch": b.get("branch"),
                            })
                        })
                        .collect();
                    return Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() }]));
                }
            }
            let mut bots = manager.list_bots().await;
            bots.extend(hub.list_remote_bots().await);
            let mut compact = Vec::with_capacity(bots.len());
            for b in bots {
                let node_id = b.node_id.unwrap_or_else(|| "hub".into());
                let node_online = hub.is_node_online(&node_id).await;
                let reusable = node_online && !b.status.is_active();
                compact.push(json!({
                    "id": b.id,
                    "node_id": node_id,
                    "node_online": node_online,
                    "name": b.name,
                    "status": b.status,
                    "reusable": reusable,
                    "summary": b.summary,
                    "parent_bot_id": b.parent_bot_id,
                    "depends_on": b.depends_on,
                    "branch": b.branch,
                }));
            }
            Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() }]))
        }
        "flock_spawn_bot" => {
            let goal = args
                .get("goal")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `goal`".to_string())?;
            let runtime = match args.get("runtime").and_then(|v| v.as_str()) {
                Some(raw) => Some(AgentRuntime::try_from_str(raw)?),
                None => None,
            };
            let depends_on = args
                .get("depends_on")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let requested_node = args
                .get("node_id")
                .and_then(|v| v.as_str())
                .map(String::from);

            let mut req = CreateBotRequest {
                name: args.get("name").and_then(|v| v.as_str()).map(String::from),
                goal: goal.to_string(),
                node_id: requested_node.clone(),
                runtime,
                parent_runtime: None,
                model: args.get("model").and_then(|v| v.as_str()).map(String::from),
                context_window: args.get("context_window").and_then(|v| v.as_u64()),
                reasoning_effort: args
                    .get("reasoning_effort")
                    .and_then(|v| v.as_str())
                    .map(crate::protocol::ReasoningEffort::from_str),
                sandbox_mode: None,
                coordinator_mode: args
                    .get("coordinator_mode")
                    .and_then(|v| v.as_str())
                    .map(crate::protocol::CoordinatorMode::from_str),
                parent_bot_id: args
                    .get("parent_bot_id")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                parent_name: args
                    .get("parent_name")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                depends_on,
                repo_path: args
                    .get("repo_path")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                preview_url: args
                    .get("preview_url")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                command: None,
                enable_cdp: None,
                allow_simulated: args.get("allow_simulated").and_then(|v| v.as_bool()),
                use_main_worktree: args.get("use_main_worktree").and_then(|v| v.as_bool()),
            };

            if let Some(upstream) = hub.upstream() {
                if let Some(target) = requested_node.as_deref() {
                    if !upstream.is_self_target(target) {
                        manager.enrich_remote_create_request(&mut req).await;
                        let payload = serde_json::to_value(&req).map_err(|e| e.to_string())?;
                        let remote_bot = upstream.post_json("/api/bots", &payload).await?;
                        return Ok(json!([{
                            "type": "text",
                            "text": serde_json::to_string_pretty(&json!({
                                "id": remote_bot.get("id"),
                                "node_id": remote_bot.get("node_id").and_then(|v| v.as_str()).unwrap_or(target),
                                "name": remote_bot.get("name"),
                                "status": remote_bot.get("status"),
                                "workdir": remote_bot.get("workdir"),
                                "branch": remote_bot.get("branch"),
                            })).unwrap_or_default()
                        }]));
                    }
                }
            }

            if let Some(remote_node_id) = hub.resolve_target_node(requested_node.as_deref()).await?
            {
                manager.enrich_remote_create_request(&mut req).await;
                let payload = serde_json::to_value(&req).map_err(|e| e.to_string())?;
                let remote_bot = hub.rpc(&remote_node_id, "create_bot", payload).await?;
                return Ok(json!([{
                    "type": "text",
                    "text": serde_json::to_string_pretty(&json!({
                        "id": remote_bot.get("id"),
                        "node_id": remote_node_id,
                        "name": remote_bot.get("name"),
                        "status": remote_bot.get("status"),
                        "workdir": remote_bot.get("workdir"),
                        "branch": remote_bot.get("branch"),
                    })).unwrap_or_default()
                }]));
            }

            let bot = manager.create_bot(req).await?;
            let local_node_id = hub
                .upstream()
                .map(|u| u.self_node_id().to_string())
                .unwrap_or_else(|| "hub".into());

            Ok(json!([{
                "type": "text",
                "text": serde_json::to_string_pretty(&json!({
                    "id": bot.id,
                    "node_id": local_node_id,
                    "name": bot.name,
                    "status": bot.status,
                    "workdir": bot.workdir,
                    "branch": bot.branch,
                })).unwrap_or_default()
            }]))
        }
        "flock_message_bot" => {
            let to_bot_id = args
                .get("to_bot_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `to_bot_id`".to_string())?;
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `text`".to_string())?;
            let from_bot_id = args.get("from_bot_id").and_then(|v| v.as_str());
            if let Some(node_id) = hub.find_bot_node(to_bot_id).await {
                hub.rpc(
                    &node_id,
                    "send_message",
                    json!({ "bot_id": to_bot_id, "text": text, "from_bot_id": from_bot_id }),
                )
                .await?;
                return Ok(json!([{ "type": "text", "text": format!("Forwarded message to remote Bot {to_bot_id} on node {node_id}") }]));
            }
            if let Some(upstream) = hub.upstream() {
                if manager.get_bot(to_bot_id).await.is_none() {
                    upstream
                        .post_json(
                            &format!("/api/bots/{to_bot_id}/messages"),
                            &json!({ "text": text, "from_bot_id": from_bot_id }),
                        )
                        .await?;
                    return Ok(json!([{ "type": "text", "text": format!("Forwarded message to Bot {to_bot_id} via Hub") }]));
                }
            }
            manager
                .message_bot(from_bot_id, to_bot_id, text.to_string())
                .await?;
            Ok(json!([{ "type": "text", "text": format!("Queued message to Bot {to_bot_id}") }]))
        }
        "flock_dispatch_send" => {
            let target_id = args
                .get("target_id")
                .or_else(|| args.get("worker_bot_id"))
                .or_else(|| args.get("dispatch_id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `target_id`".to_string())?;
            let prompt = args
                .get("prompt")
                .or_else(|| args.get("text"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `prompt`".to_string())?;
            let from_bot_id = args
                .get("from_bot_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            if let Some(node_id) = hub.find_bot_node(target_id).await {
                let val = hub
                    .rpc(
                        &node_id,
                        "dispatch_send",
                        json!({
                            "target_id": target_id,
                            "prompt": prompt,
                            "from_bot_id": from_bot_id,
                        }),
                    )
                    .await?;
                return Ok(json!([{
                    "type": "text",
                    "text": serde_json::to_string_pretty(&val).unwrap_or_default()
                }]));
            }
            if let Some(upstream) = hub.upstream() {
                if manager.get_bot(target_id).await.is_none() {
                    let val = upstream
                        .post_json(
                            &format!("/api/dispatches/{target_id}/send"),
                            &json!({
                                "prompt": prompt,
                                "from_bot_id": from_bot_id,
                            }),
                        )
                        .await?;
                    return Ok(json!([{
                        "type": "text",
                        "text": serde_json::to_string_pretty(&val).unwrap_or_default()
                    }]));
                }
            }

            let dispatch = manager
                .claim_dispatch_follow_up(target_id, prompt.to_string(), from_bot_id)
                .await?;
            Ok(json!([{
                "type": "text",
                "text": serde_json::to_string_pretty(&dispatch).unwrap_or_default()
            }]))
        }
        "flock_get_bot_diff" => {
            let bot_id = args
                .get("bot_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `bot_id`".to_string())?;
            if let Some(node_id) = hub.find_bot_node(bot_id).await {
                let diff = hub
                    .rpc(&node_id, "get_diff", json!({ "bot_id": bot_id }))
                    .await?;
                return Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&diff).unwrap_or_default() }]));
            }
            if let Some(upstream) = hub.upstream() {
                if manager.get_bot(bot_id).await.is_none() {
                    let diff = upstream
                        .get_json(&format!("/api/bots/{bot_id}/diff"))
                        .await?;
                    return Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&diff).unwrap_or_default() }]));
                }
            }
            let diff = manager.get_diff(bot_id).await?;
            Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&diff).unwrap_or_default() }]))
        }
        "flock_report_done" => {
            let from_bot_id = args
                .get("from_bot_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `from_bot_id`".to_string())?;
            let outcome = args
                .get("outcome")
                .and_then(|v| v.as_str())
                .unwrap_or("succeeded");
            let subject = args
                .get("subject")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `subject`".to_string())?;
            let body = args
                .get("body")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `body`".to_string())?;
            let files_modified = args
                .get("files_modified")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();

            let msg = manager
                .send_orchestration_message(OrchestrationSendRequest {
                    to_bot_id: args.get("to_bot_id").and_then(|v| v.as_str()).map(String::from),
                    from_bot_id: Some(from_bot_id.to_string()),
                    kind: Some("worker_done".into()),
                    outcome: Some(outcome.to_string()),
                    subject: Some(subject.to_string()),
                    body: body.to_string(),
                    dispatch_id: args.get("dispatch_id").and_then(|v| v.as_str()).map(String::from),
                    reply_to_id: None,
                    files_modified,
                    report_path: args.get("report_path").and_then(|v| v.as_str()).map(String::from),
                })
                .await?;
            Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&msg).unwrap_or_default() }]))
        }
        "flock_ask_parent" => {
            let from_bot_id = args
                .get("from_bot_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `from_bot_id`".to_string())?;
            let question = args
                .get("question")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `question`".to_string())?;
            let kind = args
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("question");
            let msg = manager
                .send_orchestration_message(OrchestrationSendRequest {
                    to_bot_id: args.get("to_bot_id").and_then(|v| v.as_str()).map(String::from),
                    from_bot_id: Some(from_bot_id.to_string()),
                    kind: Some(kind.to_string()),
                    outcome: None,
                    subject: args.get("subject").and_then(|v| v.as_str()).map(String::from),
                    body: question.to_string(),
                    dispatch_id: None,
                    reply_to_id: None,
                    files_modified: vec![],
                    report_path: None,
                })
                .await?;
            Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&msg).unwrap_or_default() }]))
        }
        "flock_reply_message" => {
            let reply_to_id = args
                .get("reply_to_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `reply_to_id`".to_string())?;
            let body = args
                .get("body")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `body`".to_string())?;
            let msg = manager
                .reply_orchestration_message(OrchestrationReplyRequest {
                    reply_to_id: reply_to_id.to_string(),
                    from_bot_id: args.get("from_bot_id").and_then(|v| v.as_str()).map(String::from),
                    body: body.to_string(),
                })
                .await?;
            Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&msg).unwrap_or_default() }]))
        }
        "flock_check_inbox" => {
            let bot_id = require_bot_id(args)?;
            let pending_only = args
                .get("pending_only")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(50) as usize;
            let msgs = manager.list_inbox(bot_id, pending_only, limit).await?;
            Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&msgs).unwrap_or_default() }]))
        }
        "flock_list_jobs" => {
            let svc = crate::jobs::JobService::new(manager.storage());
            let resp = svc.list_all().await?;
            let status_filter = args.get("status").and_then(|v| v.as_str());
            let source_filter = args.get("source_id").and_then(|v| v.as_str());
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty());
            let filtered: Vec<_> = resp
                .jobs
                .into_iter()
                .filter(|j| status_filter.is_none_or(|s| j.status.as_str() == s))
                .filter(|j| source_filter.is_none_or(|s| j.source_id == s))
                .filter(|j| {
                    query.as_ref().is_none_or(|q| {
                        j.title.to_ascii_lowercase().contains(q)
                            || j.description.to_ascii_lowercase().contains(q)
                            || j.labels.iter().any(|l| l.to_ascii_lowercase().contains(q))
                    })
                })
                .collect();
            Ok(json!([{
                "type": "text",
                "text": serde_json::to_string_pretty(&json!({
                    "jobs": filtered,
                    "errors": resp.errors,
                })).unwrap_or_default()
            }]))
        }
        "flock_create_job" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `title`".to_string())?;
            let svc = crate::jobs::JobService::new(manager.storage());
            let labels = args
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let job = svc.create_local_job(crate::jobs::CreateJobRequest {
                title: title.to_string(),
                description: args
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string(),
                priority: args.get("priority").and_then(|v| v.as_str()).map(String::from),
                labels,
                source_id: None,
            })?;
            Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&job).unwrap_or_default() }]))
        }
        "flock_update_job" => {
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `id`".to_string())?;
            let svc = crate::jobs::JobService::new(manager.storage());
            let labels = args.get("labels").and_then(|v| v.as_array()).map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect()
            });
            let updated = svc.update_local_job(
                id,
                crate::jobs::UpdateJobRequest {
                    title: args.get("title").and_then(|v| v.as_str()).map(String::from),
                    description: args
                        .get("description")
                        .and_then(|v| v.as_str())
                        .map(String::from),
                    status: args.get("status").and_then(|v| v.as_str()).map(String::from),
                    priority: args.get("priority").and_then(|v| v.as_str()).map(String::from),
                    labels,
                    linked_bot_id: args
                        .get("linked_bot_id")
                        .and_then(|v| v.as_str())
                        .map(String::from),
                },
            )?;
            Ok(json!([{ "type": "text", "text": serde_json::to_string_pretty(&updated).unwrap_or_default() }]))
        }
        "flock_dispatch_job" => {
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `id`".to_string())?;
            let svc = crate::jobs::JobService::new(manager.storage());
            let job = svc
                .get_local_job(id)?
                .ok_or_else(|| format!("Local job `{id}` not found"))?;
            let goal = if job.description.trim().is_empty() {
                job.title.clone()
            } else {
                format!("{}\n\n{}", job.title, job.description)
            };
            let parent_bot_id = args
                .get("parent_bot_id")
                .and_then(|v| v.as_str())
                .map(String::from);
            if let Some(target_id) = args
                .get("target_bot_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let prompt = format!("[JOB {id}] {goal}");
                let dispatch = if let Some(node_id) = hub.find_bot_node(target_id).await {
                    hub.rpc(
                        &node_id,
                        "dispatch_send",
                        json!({
                            "target_id": target_id,
                            "prompt": prompt,
                            "from_bot_id": parent_bot_id,
                        }),
                    )
                    .await?
                } else {
                    let d = manager
                        .claim_dispatch_follow_up(target_id, prompt, parent_bot_id)
                        .await?;
                    serde_json::to_value(d).map_err(|e| e.to_string())?
                };
                let updated = svc
                    .update_local_job(
                        id,
                        crate::jobs::UpdateJobRequest {
                            title: None,
                            description: None,
                            status: Some("in_progress".into()),
                            priority: None,
                            labels: None,
                            linked_bot_id: Some(target_id.to_string()),
                        },
                    )
                    .ok();
                return Ok(json!([{
                    "type": "text",
                    "text": serde_json::to_string_pretty(&json!({
                        "reused_bot_id": target_id,
                        "dispatch": dispatch,
                        "job": updated,
                    })).unwrap_or_default()
                }]));
            }
            let runtime = match args.get("runtime").and_then(|v| v.as_str()) {
                Some(raw) => Some(AgentRuntime::try_from_str(raw)?),
                None => None,
            };
            let req = CreateBotRequest {
                name: Some(job.title.chars().take(48).collect()),
                goal,
                runtime,
                model: args.get("model").and_then(|v| v.as_str()).map(String::from),
                parent_bot_id,
                repo_path: args.get("repo_path").and_then(|v| v.as_str()).map(String::from),
                node_id: args.get("node_id").and_then(|v| v.as_str()).map(String::from),
                ..Default::default()
            };
            let bot = manager.create_bot(req).await?;
            let updated = svc
                .update_local_job(
                    id,
                    crate::jobs::UpdateJobRequest {
                        title: None,
                        description: None,
                        status: Some("in_progress".into()),
                        priority: None,
                        labels: None,
                        linked_bot_id: Some(bot.id.clone()),
                    },
                )
                .ok();
            Ok(json!([{
                "type": "text",
                "text": serde_json::to_string_pretty(&json!({
                    "bot_id": bot.id,
                    "job": updated,
                })).unwrap_or_default()
            }]))
        }
        "flock_browser_navigate" => {
            let bot_id = require_bot_id(args)?;
            let url = args
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `url`".to_string())?;
            manager.set_preview_url(bot_id, url.to_string()).await?;
            Ok(json!([{ "type": "text", "text": format!("Navigated Bot {bot_id} viewport to {url}") }]))
        }
        "flock_browser_click" => {
            let bot_id = require_bot_id(args)?;
            let x = args
                .get("x")
                .and_then(|v| v.as_f64())
                .ok_or_else(|| "Missing numeric `x`".to_string())?;
            let y = args
                .get("y")
                .and_then(|v| v.as_f64())
                .ok_or_else(|| "Missing numeric `y`".to_string())?;
            manager
                .browser_interact(bot_id, BrowserAction::Click { x, y })
                .await?;
            Ok(json!([{ "type": "text", "text": format!("Clicked ({x:.3}, {y:.3}) in Bot {bot_id}") }]))
        }
        "flock_browser_type" => {
            let bot_id = require_bot_id(args)?;
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing `text`".to_string())?;
            manager
                .browser_interact(
                    bot_id,
                    BrowserAction::Type {
                        text: text.to_string(),
                    },
                )
                .await?;
            Ok(json!([{ "type": "text", "text": format!("Typed text into Bot {bot_id} viewport") }]))
        }
        "flock_browser_screenshot" => {
            let bot_id = require_bot_id(args)?;
            let frame = manager
                .browser_interact(bot_id, BrowserAction::Capture)
                .await?
                .ok_or_else(|| "Failed to capture screenshot".to_string())?;
            Ok(json!([
                {
                    "type": "image",
                    "data": frame,
                    "mimeType": "image/jpeg"
                }
            ]))
        }
        "flock_browser_console_errors" => {
            let bot_id = require_bot_id(args)?;
            let errors = manager.get_browser_errors(bot_id).await?;
            let text = if errors.is_empty() {
                "No console errors captured.".to_string()
            } else {
                errors.join("\n")
            };
            Ok(json!([{ "type": "text", "text": text }]))
        }
        "flock_browser_highlight" => {
            let bot_id = require_bot_id(args)?;
            let rect = crate::protocol::NormalizedRect {
                x: args.get("x").and_then(|v| v.as_f64()).unwrap_or(0.1),
                y: args.get("y").and_then(|v| v.as_f64()).unwrap_or(0.1),
                width: args.get("width").and_then(|v| v.as_f64()).unwrap_or(0.2),
                height: args.get("height").and_then(|v| v.as_f64()).unwrap_or(0.1),
            };
            let label = args
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or("Updated here")
                .to_string();
            let color = args
                .get("color")
                .and_then(|v| v.as_str())
                .unwrap_or("emerald")
                .to_string();
            manager.add_bot_highlight(bot_id, rect, label.clone(), color).await?;
            Ok(json!([{ "type": "text", "text": format!("Highlighted `{label}` on Bot {bot_id} viewport") }]))
        }
        other => Err(format!("Unknown MCP tool: {other}")),
    }
}

fn require_bot_id(args: &Value) -> Result<&str, String> {
    args.get("bot_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing required argument `bot_id`".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Storage;
    use std::sync::Arc;

    #[tokio::test]
    async fn mcp_lists_ten_tools_and_spawns_worker_bot() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::new(store, 17420);
        let hub = NodeHub::new(Some("Test Hub".into()));

        let list = handle_mcp_request(
            &mgr,
            &hub,
            McpRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(1)),
                method: "tools/list".into(),
                params: json!({}),
            },
        )
        .await;
        let tools = list.pointer("/result/tools").and_then(|v| v.as_array()).unwrap();
        assert_eq!(tools.len(), 20);

        // Verify Jobs MCP CRUD tools
        let created_job = handle_mcp_request(
            &mgr,
            &hub,
            McpRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(10)),
                method: "tools/call".into(),
                params: json!({
                    "name": "flock_create_job",
                    "arguments": {
                        "title": "Fix login bug",
                        "description": "Handle empty token gracefully",
                        "priority": "high",
                        "labels": ["auth", "bug"]
                    }
                }),
            },
        )
        .await;
        let created_text = created_job
            .pointer("/result/content/0/text")
            .and_then(|v| v.as_str())
            .expect("flock_create_job text");
        let created_val: Value = serde_json::from_str(created_text).unwrap();
        let job_id = created_val["id"].as_str().unwrap().to_string();
        assert_eq!(created_val["priority"], "high");

        let listed_jobs = handle_mcp_request(
            &mgr,
            &hub,
            McpRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(11)),
                method: "tools/call".into(),
                params: json!({
                    "name": "flock_list_jobs",
                    "arguments": { "query": "login" }
                }),
            },
        )
        .await;
        let listed_text = listed_jobs
            .pointer("/result/content/0/text")
            .and_then(|v| v.as_str())
            .unwrap();
        assert!(listed_text.contains(&job_id));

        let updated_job = handle_mcp_request(
            &mgr,
            &hub,
            McpRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(12)),
                method: "tools/call".into(),
                params: json!({
                    "name": "flock_update_job",
                    "arguments": { "id": job_id, "status": "done" }
                }),
            },
        )
        .await;
        let updated_text = updated_job
            .pointer("/result/content/0/text")
            .and_then(|v| v.as_str())
            .unwrap();
        assert!(updated_text.contains("\"status\": \"done\""));

        let spawned = handle_mcp_request(
            &mgr,
            &hub,
            McpRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(2)),
                method: "tools/call".into(),
                params: json!({
                    "name": "flock_spawn_bot",
                    "arguments": {
                        "name": "Worker-1",
                        "goal": "Implement auth middleware",
                        "runtime": "simulated",
                        "allow_simulated": true,
                        "repo_path": "/tmp"
                    }
                }),
            },
        )
        .await;
        assert_eq!(spawned.pointer("/result/isError").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(mgr.list_bots().await.len(), 1);
    }
}
