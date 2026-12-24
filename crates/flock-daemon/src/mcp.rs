use serde::Deserialize;
use serde_json::{json, Value};

use crate::bot_manager::BotManager;
use crate::protocol::BrowserAction;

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
/// so Claude Code, Codex, and any MCP-compatible agent can directly drive Flock's isolated
/// Chromium viewports (navigate, click, type, screenshot, read console errors).
pub async fn handle_mcp_request(manager: &BotManager, req: McpRequest) -> Value {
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
                    "name": "flock-browser-mcp",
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

            match execute_tool(manager, name, &args).await {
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
        }
    ])
}

async fn execute_tool(manager: &BotManager, name: &str, args: &Value) -> Result<Value, String> {
    let bot_id = args
        .get("bot_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing required argument `bot_id`".to_string())?;

    match name {
        "flock_browser_navigate" => {
            let url = args
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument `url`".to_string())?;
            manager.set_preview_url(bot_id, url.to_string()).await?;
            Ok(json!([{ "type": "text", "text": format!("Navigated Bot {bot_id} viewport to {url}") }]))
        }
        "flock_browser_click" => {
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
            let errors = manager.get_browser_errors(bot_id).await?;
            let text = if errors.is_empty() {
                "No console errors captured.".to_string()
            } else {
                errors.join("\n")
            };
            Ok(json!([{ "type": "text", "text": text }]))
        }
        other => Err(format!("Unknown MCP tool: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Storage;
    use std::sync::Arc;

    #[tokio::test]
    async fn mcp_initialize_and_lists_five_browser_tools() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::new(store, 17420);

        let init = handle_mcp_request(
            &mgr,
            McpRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(1)),
                method: "initialize".into(),
                params: json!({}),
            },
        )
        .await;
        assert_eq!(init.pointer("/result/serverInfo/name").and_then(|v| v.as_str()), Some("flock-browser-mcp"));

        let list = handle_mcp_request(
            &mgr,
            McpRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(2)),
                method: "tools/list".into(),
                params: json!({}),
            },
        )
        .await;
        let tools = list.pointer("/result/tools").and_then(|v| v.as_array()).unwrap();
        assert_eq!(tools.len(), 5);
    }
}
