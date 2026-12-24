use std::collections::{HashMap, VecDeque};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, Mutex, RwLock};
use tokio_tungstenite::tungstenite::Message;
use tracing::{info, warn};

pub const VIEWPORT_WIDTH: f64 = 1280.0;
pub const VIEWPORT_HEIGHT: f64 = 800.0;

#[derive(Debug, Clone)]
pub struct InspectedElement {
    pub selector: Option<String>,
    pub element_text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CdpTarget {
    #[serde(rename = "type")]
    target_type: String,
    #[serde(rename = "webSocketDebuggerUrl")]
    ws_url: Option<String>,
}

/// Manages a dedicated, isolated headless Chromium process + live Chrome DevTools Protocol (CDP)
/// WebSocket session for a single Bot. Multiple Bots run completely in parallel without touching
/// the user's host mouse or keyboard.
pub struct CdpSession {
    pub port: u16,
    child: Mutex<Option<Child>>,
    profile_dir: PathBuf,
    tx: mpsc::UnboundedSender<String>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>,
    next_id: AtomicU64,
    console_errors: Arc<RwLock<VecDeque<String>>>,
    current_url: Arc<RwLock<String>>,
}

impl CdpSession {
    /// Launches an isolated headless Chromium instance and attaches via CDP WebSocket.
    pub async fn launch(bot_id: &str, initial_url: &str) -> Result<Arc<Self>, String> {
        let chrome_bin = find_chrome_binary()
            .ok_or_else(|| "No Chrome/Chromium binary found (set FLOCK_CHROME_BIN to override)".to_string())?;

        let port = pick_free_port()?;
        let profile_dir = std::env::temp_dir().join(format!("flock-cdp-{}", &bot_id[..bot_id.len().min(8)]));
        let _ = std::fs::create_dir_all(&profile_dir);

        let mut cmd = Command::new(&chrome_bin);
        cmd.args([
            "--headless=new",
            &format!("--remote-debugging-port={port}"),
            &format!("--user-data-dir={}", profile_dir.display()),
            &format!("--window-size={},{}", VIEWPORT_WIDTH as u32, VIEWPORT_HEIGHT as u32),
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-dev-shm-usage",
            "--no-sandbox",
            "about:blank",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn Chrome at {chrome_bin}: {e}"))?;

        let ws_url = match wait_for_cdp_ws_url(port).await {
            Ok(url) => url,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        };

        let (ws_stream, _) = tokio_tungstenite::connect_async(&ws_url)
            .await
            .map_err(|e| format!("CDP WebSocket connect failed: {e}"))?;

        let (mut ws_sink, mut ws_source) = ws_stream.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let console_errors = Arc::new(RwLock::new(VecDeque::with_capacity(24)));
        let current_url = Arc::new(RwLock::new(initial_url.to_string()));

        // Writer loop
        tokio::spawn(async move {
            while let Some(payload) = rx.recv().await {
                if ws_sink.send(Message::Text(payload.into())).await.is_err() {
                    break;
                }
            }
        });

        // Reader loop (dispatches RPC replies & captures console/page errors)
        let pending_reader = pending.clone();
        let errors_reader = console_errors.clone();
        tokio::spawn(async move {
            while let Some(Ok(msg)) = ws_source.next().await {
                if let Message::Text(txt) = msg {
                    if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                        if let Some(id) = val.get("id").and_then(|v| v.as_u64()) {
                            if let Some(waiter) = pending_reader.lock().await.remove(&id) {
                                if let Some(err) = val.get("error") {
                                    let _ = waiter.send(Err(err.to_string()));
                                } else {
                                    let _ = waiter.send(Ok(val.get("result").cloned().unwrap_or(Value::Null)));
                                }
                            }
                        } else if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                            if method == "Runtime.consoleAPICalled" {
                                let level = val
                                    .pointer("/params/type")
                                    .and_then(|t| t.as_str())
                                    .unwrap_or("");
                                if level == "error" {
                                    let text = extract_console_args(&val);
                                    if !text.is_empty() {
                                        push_error(&errors_reader, text).await;
                                    }
                                }
                            } else if method == "Runtime.exceptionThrown" {
                                if let Some(desc) = val
                                    .pointer("/params/exceptionDetails/exception/description")
                                    .or_else(|| val.pointer("/params/exceptionDetails/text"))
                                    .and_then(|d| d.as_str())
                                {
                                    push_error(&errors_reader, desc.to_string()).await;
                                }
                            }
                        }
                    }
                }
            }
        });

        let session = Arc::new(Self {
            port,
            child: Mutex::new(Some(child)),
            profile_dir,
            tx,
            pending,
            next_id: AtomicU64::new(1),
            console_errors,
            current_url,
        });

        // Enable Page & Runtime domains and configure exact viewport size
        let _ = session.send_cdp("Page.enable", json!({})).await;
        let _ = session.send_cdp("Runtime.enable", json!({})).await;
        let _ = session
            .send_cdp(
                "Emulation.setDeviceMetricsOverride",
                json!({
                    "width": VIEWPORT_WIDTH as u32,
                    "height": VIEWPORT_HEIGHT as u32,
                    "deviceScaleFactor": 1,
                    "mobile": false
                }),
            )
            .await;

        if !initial_url.is_empty() && initial_url != "about:blank" {
            let _ = session.navigate(initial_url).await;
        }

        info!("Launched isolated CDP Chromium for bot {bot_id} on port {port}");
        Ok(session)
    }

    pub async fn send_cdp(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (resp_tx, resp_rx) = oneshot::channel();
        self.pending.lock().await.insert(id, resp_tx);

        let payload = json!({
            "id": id,
            "method": method,
            "params": params,
        });

        self.tx
            .send(payload.to_string())
            .map_err(|_| "CDP socket closed".to_string())?;

        tokio::time::timeout(Duration::from_secs(8), resp_rx)
            .await
            .map_err(|_| format!("CDP call `{method}` timed out"))?
            .map_err(|_| format!("CDP call `{method}` channel dropped"))?
    }

    pub async fn navigate(&self, url: &str) -> Result<(), String> {
        self.console_errors.write().await.clear();
        *self.current_url.write().await = url.to_string();
        self.send_cdp("Page.navigate", json!({ "url": url }))
            .await?;
        Ok(())
    }

    pub async fn reload(&self) -> Result<(), String> {
        self.console_errors.write().await.clear();
        self.send_cdp("Page.reload", json!({ "ignoreCache": true }))
            .await?;
        Ok(())
    }

    pub async fn current_url(&self) -> String {
        self.current_url.read().await.clone()
    }

    /// Captures the current live viewport as a compact JPEG base64 string.
    pub async fn capture_screenshot(&self, quality: u8) -> Result<String, String> {
        let res = self
            .send_cdp(
                "Page.captureScreenshot",
                json!({
                    "format": "jpeg",
                    "quality": quality.clamp(30, 95)
                }),
            )
            .await?;

        res.get("data")
            .and_then(|d| d.as_str())
            .map(String::from)
            .ok_or_else(|| "Missing screenshot data in CDP response".to_string())
    }

    /// Resolves the DOM element at normalized coordinates (0.0..=1.0) into a clean CSS selector
    /// and text snippet so visual annotations carry exact source-level context.
    pub async fn inspect_element_at(&self, x_norm: f64, y_norm: f64) -> InspectedElement {
        let px = (x_norm.clamp(0.0, 1.0) * VIEWPORT_WIDTH).round();
        let py = (y_norm.clamp(0.0, 1.0) * VIEWPORT_HEIGHT).round();

        let js = format!(
            r#"(() => {{
                const el = document.elementFromPoint({px}, {py});
                if (!el) return null;
                const buildSel = (node) => {{
                    if (node.id) return '#' + CSS.escape(node.id);
                    const parts = [];
                    let cur = node;
                    for (let i = 0; i < 4 && cur && cur.nodeType === 1; i++) {{
                        let s = cur.tagName.toLowerCase();
                        if (cur.id) {{ parts.unshift('#' + CSS.escape(cur.id)); break; }}
                        if (cur.classList && cur.classList.length > 0) {{
                            s += '.' + Array.from(cur.classList).slice(0, 2).map(c => CSS.escape(c)).join('.');
                        }}
                        parts.unshift(s);
                        cur = cur.parentElement;
                    }}
                    return parts.join(' > ');
                }};
                return {{
                    selector: buildSel(el),
                    text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80)
                }};
            }})()"#
        );

        let res = self
            .send_cdp(
                "Runtime.evaluate",
                json!({
                    "expression": js,
                    "returnByValue": true
                }),
            )
            .await;

        if let Ok(val) = res {
            let value = val.pointer("/result/value");
            let selector = value
                .and_then(|v| v.get("selector"))
                .and_then(|s| s.as_str())
                .map(String::from);
            let element_text = value
                .and_then(|v| v.get("text"))
                .and_then(|s| s.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from);
            return InspectedElement {
                selector,
                element_text,
            };
        }

        InspectedElement {
            selector: None,
            element_text: None,
        }
    }

    pub async fn click_at(&self, x_norm: f64, y_norm: f64) -> Result<(), String> {
        let x = (x_norm.clamp(0.0, 1.0) * VIEWPORT_WIDTH).round();
        let y = (y_norm.clamp(0.0, 1.0) * VIEWPORT_HEIGHT).round();

        self.send_cdp(
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseMoved", "x": x, "y": y }),
        )
        .await?;
        self.send_cdp(
            "Input.dispatchMouseEvent",
            json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1 }),
        )
        .await?;
        self.send_cdp(
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1 }),
        )
        .await?;
        Ok(())
    }

    pub async fn type_text(&self, text: &str) -> Result<(), String> {
        self.send_cdp("Input.insertText", json!({ "text": text }))
            .await?;
        Ok(())
    }

    pub async fn scroll(&self, delta_x: f64, delta_y: f64) -> Result<(), String> {
        self.send_cdp(
            "Input.dispatchMouseEvent",
            json!({
                "type": "mouseWheel",
                "x": VIEWPORT_WIDTH / 2.0,
                "y": VIEWPORT_HEIGHT / 2.0,
                "deltaX": delta_x,
                "deltaY": delta_y
            }),
        )
        .await?;
        Ok(())
    }

    pub async fn get_console_errors(&self) -> Vec<String> {
        self.console_errors.read().await.iter().cloned().collect()
    }

    pub async fn shutdown(&self) {
        if let Some(mut child) = self.child.lock().await.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_dir_all(&self.profile_dir);
    }
}

impl Drop for CdpSession {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.child.try_lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        let _ = std::fs::remove_dir_all(&self.profile_dir);
    }
}

async fn push_error(queue: &Arc<RwLock<VecDeque<String>>>, msg: String) {
    let mut q = queue.write().await;
    if q.len() >= 20 {
        q.pop_front();
    }
    q.push_back(msg);
}

fn extract_console_args(val: &Value) -> String {
    val.pointer("/params/args")
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.get("value")
                        .and_then(|v| v.as_str())
                        .or_else(|| item.get("description").and_then(|d| d.as_str()))
                })
                .collect::<Vec<_>>()
                .join(" ")
        })
        .unwrap_or_default()
}

fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    Ok(port)
}

async fn wait_for_cdp_ws_url(port: u16) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?;

    let list_url = format!("http://127.0.0.1:{port}/json/list");
    for _ in 0..30 {
        if let Ok(resp) = client.get(&list_url).send().await {
            if let Ok(targets) = resp.json::<Vec<CdpTarget>>().await {
                if let Some(ws) = targets
                    .into_iter()
                    .find(|t| t.target_type == "page" && t.ws_url.is_some())
                    .and_then(|t| t.ws_url)
                {
                    return Ok(ws);
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }

    warn!("Timed out waiting for CDP target on port {port}");
    Err(format!("Timed out waiting for Chromium CDP on port {port}"))
}

pub fn find_chrome_binary() -> Option<String> {
    if let Ok(custom) = std::env::var("FLOCK_CHROME_BIN") {
        if !custom.trim().is_empty() && PathBuf::from(&custom).exists() {
            return Some(custom);
        }
    }

    let candidates = [
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ];

    for path in candidates {
        if PathBuf::from(path).exists() {
            return Some(path.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cdp_can_navigate_inspect_dom_and_capture_screenshot_when_chrome_installed() {
        if find_chrome_binary().is_none() {
            return;
        }

        let data_url = "data:text/html,<html><body style='margin:0'><button id='hero-btn' style='position:fixed;left:100px;top:100px;width:200px;height:80px'>Ship Flock</button></body></html>";
        let session = CdpSession::launch("test-cdp-bot", data_url)
            .await
            .expect("Failed to launch headless Chrome CDP session");

        tokio::time::sleep(Duration::from_millis(400)).await;

        // Center of button is around (200, 140) on 1280x800 => (0.156, 0.175)
        let inspected = session.inspect_element_at(200.0 / VIEWPORT_WIDTH, 140.0 / VIEWPORT_HEIGHT).await;
        assert_eq!(inspected.selector.as_deref(), Some("#hero-btn"));
        assert_eq!(inspected.element_text.as_deref(), Some("Ship Flock"));

        let shot = session.capture_screenshot(65).await.expect("Screenshot failed");
        assert!(shot.len() > 500);

        session.shutdown().await;
    }
}
