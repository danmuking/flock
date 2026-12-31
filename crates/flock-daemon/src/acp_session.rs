use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};
use tracing::{info, warn};

use crate::protocol::{AgentRuntime, CoordinatorMode, ReasoningEffort, SandboxMode};
use crate::sandbox::build_std_command;

/// Unified transport classification for Flock's Agent Transport Router (Orca-aligned).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentTransportKind {
    /// Persistent bidirectional Agent Client Protocol (JSON-RPC 2.0 over stdio).
    Acp,
    /// Per-turn structured `stream-json` headless CLI subprocess (Claude Code, Codex, fallback).
    StreamJsonHeadless,
    /// Interactive pseudo-terminal (PTY) fallback.
    Pty,
    /// Built-in simulated runtime for offline testing.
    Simulated,
}

/// Resolves the preferred transport protocol for a given runtime.
pub fn resolve_transport(runtime: &AgentRuntime, custom_cmd: Option<&str>) -> AgentTransportKind {
    if custom_cmd.map(str::trim).is_some_and(|s| !s.is_empty()) {
        return AgentTransportKind::Pty;
    }
    match runtime {
        AgentRuntime::Simulated => AgentTransportKind::Simulated,
        // Runtimes with first-class ACP support (Orca-aligned)
        AgentRuntime::CodeBuddy
        | AgentRuntime::CursorCli
        | AgentRuntime::GeminiCli
        | AgentRuntime::OpenCode
        | AgentRuntime::Antigravity => AgentTransportKind::Acp,
        // Runtimes using native stream-json headless runner (Phase 2: claude-sdk / codex-app-server)
        AgentRuntime::ClaudeCode | AgentRuntime::Codex => AgentTransportKind::StreamJsonHeadless,
        AgentRuntime::Aider | AgentRuntime::Shell => AgentTransportKind::Pty,
    }
}

pub type AcpLaunchSpec = (String, Vec<String>, Vec<(String, String)>);
type PendingRpcMap = Arc<StdMutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;
type PendingPermissionSlot = Arc<StdMutex<Option<(Value, Option<String>, Option<String>)>>>;
pub type AcpPromptStream = (
    mpsc::UnboundedReceiver<AcpTurnEvent>,
    oneshot::Receiver<Result<Value, String>>,
);

/// Resolves the binary, ACP arguments, and optional extra environment variables for ACP runtimes.
pub fn resolve_acp_launch(runtime: &AgentRuntime) -> Option<AcpLaunchSpec> {
    let (candidates, args, extra_env): (&[&str], Vec<&str>, Vec<(&str, &str)>) = match runtime {
        AgentRuntime::CodeBuddy => (&["codebuddy", "cbc", "codebuddy-code"], vec!["--acp"], vec![]),
        AgentRuntime::CursorCli => (
            &["cursor-agent", "agent"],
            vec!["--trust", "--disable-auto-update", "acp"],
            vec![],
        ),
        AgentRuntime::GeminiCli => (
            &["gemini"],
            vec!["--acp", "--approval-mode", "default"],
            vec![],
        ),
        AgentRuntime::OpenCode => (
            &["opencode"],
            vec!["acp"],
            vec![("OPENCODE_CLIENT", "acp")],
        ),
        AgentRuntime::Antigravity => (&["antigravity", "agy"], vec!["--acp"], vec![]),
        _ => return None,
    };

    let program = candidates
        .iter()
        .find(|b| crate::runtimes::find_binary(b).is_some())
        .copied()
        .unwrap_or(candidates[0])
        .to_string();

    Some((
        program,
        args.into_iter().map(String::from).collect(),
        extra_env
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
    ))
}

/// Real-time events streamed from an active `session/prompt` turn over ACP.
#[derive(Debug, Clone)]
pub enum AcpTurnEvent {
    ThoughtChunk(String),
    MessageChunk(String),
    ToolCall {
        tool_call_id: String,
        title: String,
        kind: Option<String>,
        status: Option<String>,
        raw_input: Option<Value>,
    },
    PermissionRequested {
        summary: String,
    },
    TokenUsage(u64),
    StderrChunk(String),
}

struct PendingTurn {
    rpc_id: u64,
    event_tx: mpsc::UnboundedSender<AcpTurnEvent>,
    done_tx: Option<oneshot::Sender<Result<Value, String>>>,
}

/// Persistent bidirectional ACP (Agent Client Protocol) child-process session.
/// Survives across multiple turns for a Bot with zero cold-start latency, native streaming,
/// real-time `session/cancel`, and bidirectional `session/request_permission` callbacks.
pub struct AcpSession {
    pub session_id: String,
    /// True when this session was reopened via `session/resume` or `session/load`.
    pub resumed: bool,
    stdin: Arc<StdMutex<ChildStdin>>,
    child: Arc<StdMutex<Child>>,
    next_id: AtomicU64,
    alive: Arc<AtomicBool>,
    pending_rpcs: PendingRpcMap,
    active_turn: Arc<StdMutex<Option<PendingTurn>>>,
    pending_permission: PendingPermissionSlot,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum AcpSessionOpenPlan {
    Resume(String),
    Load(String),
    New,
}

/// Orca-aligned ACP session open selection:
/// prefer `session/resume` when advertised in `agentCapabilities.sessionCapabilities.resume`,
/// fall back to `session/load` when `agentCapabilities.loadSession == true`,
/// otherwise open a fresh session via `session/new`.
fn choose_acp_session_open_plan(
    init_res: &Value,
    resume_session_id: Option<&str>,
) -> AcpSessionOpenPlan {
    let Some(sid) = resume_session_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && crate::protocol::is_safe_cli_session_id(s))
    else {
        return AcpSessionOpenPlan::New;
    };

    let supports_resume = init_res
        .pointer("/agentCapabilities/sessionCapabilities/resume")
        .is_some_and(|v| !v.is_null() && v.as_bool() != Some(false));
    if supports_resume {
        return AcpSessionOpenPlan::Resume(sid.to_string());
    }

    let supports_load = init_res
        .pointer("/agentCapabilities/loadSession")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if supports_load {
        return AcpSessionOpenPlan::Load(sid.to_string());
    }

    AcpSessionOpenPlan::New
}

/// Optional per-Bot model parameter overrides forwarded to ACP sessions
/// (via parameterized `modelId` rewriting and/or `session/set_config_option`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AcpModelParams {
    pub context_window_override: Option<u64>,
    pub reasoning_effort: ReasoningEffort,
    /// Dynamic ACP `session/set_config_option` overrides (e.g. `context`, `reasoning_effort`, `reasoning`, `fast`, `optimize_for`).
    pub config_options: std::collections::BTreeMap<String, String>,
}

impl AcpSession {
    /// Spawns a persistent ACP subprocess and performs the `initialize` ->
    /// `session/resume` | `session/load` | `session/new`
    /// (-> optional `session/set_model` / `session/set_config_option`) handshake, passing Flock's filtered MCP servers.
    #[allow(clippy::too_many_arguments)]
    pub async fn connect(
        bot_id: &str,
        runtime: AgentRuntime,
        model: Option<&str>,
        model_params: AcpModelParams,
        sandbox_mode: SandboxMode,
        coordinator_mode: CoordinatorMode,
        workdir: &Path,
        daemon_port: u16,
        mcp_servers: &[crate::extensions::McpServerConfig],
        resume_session_id: Option<&str>,
    ) -> Result<Arc<Self>, String> {
        let (program, args, extra_env) = resolve_acp_launch(&runtime)
            .ok_or_else(|| format!("Runtime {:?} does not support ACP", runtime))?;
        Self::connect_with_command(
            bot_id,
            runtime,
            &program,
            &args,
            &extra_env,
            model,
            model_params,
            sandbox_mode,
            coordinator_mode,
            workdir,
            daemon_port,
            mcp_servers,
            resume_session_id,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn connect_with_command(
        bot_id: &str,
        runtime: AgentRuntime,
        program: &str,
        args: &[String],
        extra_env: &[(String, String)],
        model: Option<&str>,
        model_params: AcpModelParams,
        sandbox_mode: SandboxMode,
        coordinator_mode: CoordinatorMode,
        workdir: &Path,
        daemon_port: u16,
        mcp_servers: &[crate::extensions::McpServerConfig],
        resume_session_id: Option<&str>,
    ) -> Result<Arc<Self>, String> {
        let mut cmd = build_std_command(program, args, workdir, sandbox_mode, bot_id, daemon_port);
        for (k, v) in extra_env {
            cmd.env(k, v);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn ACP process `{program}`: {e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "ACP subprocess stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "ACP subprocess stdout unavailable".to_string())?;
        let stderr = child.stderr.take();

        let stdin_arc = Arc::new(StdMutex::new(stdin));
        let child_arc = Arc::new(StdMutex::new(child));
        let alive = Arc::new(AtomicBool::new(true));
        let pending_rpcs: PendingRpcMap = Arc::new(StdMutex::new(HashMap::new()));
        let active_turn: Arc<StdMutex<Option<PendingTurn>>> = Arc::new(StdMutex::new(None));
        let pending_permission: PendingPermissionSlot = Arc::new(StdMutex::new(None));

        // Background stderr forwarder
        if let Some(err_stream) = stderr {
            let turn_c = active_turn.clone();
            std::thread::spawn(move || {
                let reader = BufReader::new(err_stream);
                for line in reader.lines().map_while(Result::ok) {
                    if !line.trim().is_empty() {
                        if let Ok(guard) = turn_c.lock() {
                            if let Some(turn) = guard.as_ref() {
                                let _ = turn.event_tx.send(AcpTurnEvent::StderrChunk(line));
                            }
                        }
                    }
                }
            });
        }

        // Background stdout JSON-RPC demultiplexer
        {
            let rpcs_c = pending_rpcs.clone();
            let turn_c = active_turn.clone();
            let perm_c = pending_permission.clone();
            let stdin_c = stdin_arc.clone();
            let alive_c = alive.clone();
            let auto_approve = sandbox_mode == SandboxMode::AutoApprove;
            let strict_coordinator = coordinator_mode == CoordinatorMode::Strict;
            std::thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Ok(frame) = serde_json::from_str::<Value>(trimmed) else {
                        continue;
                    };

                    // 1. Server -> Client Request (has both `method` and `id`)
                    if let Some(method) = frame.get("method").and_then(|v| v.as_str()) {
                        if let Some(rpc_id) = frame.get("id").cloned() {
                            if method == "session/request_permission" {
                                handle_permission_request(
                                    rpc_id,
                                    frame.get("params"),
                                    auto_approve,
                                    strict_coordinator,
                                    &stdin_c,
                                    &turn_c,
                                    &perm_c,
                                );
                            } else if method.starts_with("cursor/")
                                && method != "cursor/ask_question"
                            {
                                // Orca-aligned detached reply for Cursor ACP report/todo callbacks
                                let _ = write_json_line(
                                    &stdin_c,
                                    &json!({
                                        "jsonrpc": "2.0",
                                        "id": rpc_id,
                                        "result": {}
                                    }),
                                );
                            } else {
                                // Gracefully decline unsupported client-side callbacks
                                let _ = write_json_line(
                                    &stdin_c,
                                    &json!({
                                        "jsonrpc": "2.0",
                                        "id": rpc_id,
                                        "error": { "code": -32601, "message": format!("Method not supported by Flock ACP client: {method}") }
                                    }),
                                );
                            }
                            continue;
                        }

                        // 2. Server -> Client Notification (has `method`, no `id`)
                        if method == "session/update" {
                            if let Some(params) = frame.get("params") {
                                if let Some(tokens) = params
                                    .pointer("/_meta/totalTokens")
                                    .or_else(|| params.pointer("/update/_meta/totalTokens"))
                                    .or_else(|| params.pointer("/update/usage/total_tokens"))
                                    .and_then(|v| v.as_u64())
                                    .filter(|&n| n > 0)
                                {
                                    if let Ok(guard) = turn_c.lock() {
                                        if let Some(turn) = guard.as_ref() {
                                            let _ = turn.event_tx.send(AcpTurnEvent::TokenUsage(tokens));
                                        }
                                    }
                                }
                                if let Some(ev) = parse_acp_session_update(Some(params)) {
                                    if let Ok(guard) = turn_c.lock() {
                                        if let Some(turn) = guard.as_ref() {
                                            let _ = turn.event_tx.send(ev);
                                        }
                                    }
                                }
                            }
                        }
                        continue;
                    }

                    // 3. RPC Response (has `id`, no `method`)
                    if let Some(id_num) = frame.get("id").and_then(parse_jsonrpc_id) {
                        let outcome = if let Some(err) = frame.get("error") {
                            let msg = err
                                .get("message")
                                .and_then(|v| v.as_str())
                                .unwrap_or("ACP RPC error")
                                .to_string();
                            Err(msg)
                        } else {
                            Ok(frame.get("result").cloned().unwrap_or(Value::Null))
                        };

                        if let Ok(mut map) = rpcs_c.lock() {
                            if let Some(tx) = map.remove(&id_num) {
                                let _ = tx.send(outcome);
                                continue;
                            }
                        }

                        // If it matches the active prompt turn, resolve it
                        if let Ok(mut guard) = turn_c.lock() {
                            if guard.as_ref().is_some_and(|t| t.rpc_id == id_num) {
                                if let Some(mut turn) = guard.take() {
                                    if let Some(done_tx) = turn.done_tx.take() {
                                        let _ = done_tx.send(outcome);
                                    }
                                }
                            }
                        }
                    }
                }

                // Process stdout closed — fail any in-flight waiters
                alive_c.store(false, Ordering::SeqCst);
                if let Ok(mut map) = rpcs_c.lock() {
                    for (_, tx) in map.drain() {
                        let _ = tx.send(Err("ACP process exited unexpectedly".into()));
                    }
                }
                if let Ok(mut guard) = turn_c.lock() {
                    if let Some(mut turn) = guard.take() {
                        if let Some(done_tx) = turn.done_tx.take() {
                            let _ = done_tx.send(Err("ACP process exited during turn".into()));
                        }
                    }
                }
            });
        }

        let mut session = Self {
            session_id: String::new(),
            resumed: false,
            stdin: stdin_arc,
            child: child_arc,
            next_id: AtomicU64::new(1),
            alive,
            pending_rpcs,
            active_turn,
            pending_permission,
        };

        // Handshake Step 1: initialize
        let client_capabilities = if runtime == AgentRuntime::CursorCli {
            crate::runtimes::cursor_acp_client_capabilities()
        } else {
            json!({})
        };
        let init_res = session
            .call_rpc(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientInfo": { "name": "flock", "version": "0.2.0" },
                    "clientCapabilities": client_capabilities
                }),
                Duration::from_secs(12),
            )
            .await
            .map_err(|e| format!("ACP initialize failed for {:?}: {e}", runtime))?;

        // Handshake Step 2: session/resume | session/load | session/new
        // (Orca-aligned: prefer session/resume, else session/load, else session/new;
        // fallback cleanly to session/new if a stored session expired or is rejected.)
        let acp_mcp_servers = crate::extensions::build_acp_mcp_servers(mcp_servers);
        let plan = choose_acp_session_open_plan(&init_res, resume_session_id);
        let (sess_res, session_id, resumed) = match plan {
            AcpSessionOpenPlan::Resume(sid) => {
                match session
                    .call_rpc(
                        "session/resume",
                        json!({
                            "sessionId": sid,
                            "cwd": workdir.to_string_lossy(),
                            "mcpServers": acp_mcp_servers
                        }),
                        Duration::from_secs(15),
                    )
                    .await
                {
                    Ok(res) => {
                        let resolved = res
                            .get("sessionId")
                            .and_then(|v| v.as_str())
                            .unwrap_or(&sid)
                            .to_string();
                        info!(
                            "Resumed ACP session {} via session/resume for {:?} (bot {})",
                            resolved, runtime, bot_id
                        );
                        (res, resolved, true)
                    }
                    Err(err) => {
                        warn!(
                            "ACP session/resume({}) failed for {:?} (bot {}): {}; falling back to session/new",
                            sid, runtime, bot_id, err
                        );
                        let res = session
                            .call_rpc(
                                "session/new",
                                json!({
                                    "cwd": workdir.to_string_lossy(),
                                    "mcpServers": acp_mcp_servers
                                }),
                                Duration::from_secs(15),
                            )
                            .await
                            .map_err(|e| format!("ACP session/new failed for {:?}: {e}", runtime))?;
                        let new_sid = res
                            .get("sessionId")
                            .and_then(|v| v.as_str())
                            .map(String::from)
                            .ok_or_else(|| "ACP session/new response missing `sessionId`".to_string())?;
                        (res, new_sid, false)
                    }
                }
            }
            AcpSessionOpenPlan::Load(sid) => {
                match session
                    .call_rpc(
                        "session/load",
                        json!({
                            "sessionId": sid,
                            "cwd": workdir.to_string_lossy(),
                            "mcpServers": acp_mcp_servers
                        }),
                        Duration::from_secs(15),
                    )
                    .await
                {
                    Ok(res) => {
                        let resolved = res
                            .get("sessionId")
                            .and_then(|v| v.as_str())
                            .unwrap_or(&sid)
                            .to_string();
                        info!(
                            "Loaded ACP session {} via session/load for {:?} (bot {})",
                            resolved, runtime, bot_id
                        );
                        (res, resolved, true)
                    }
                    Err(err) => {
                        warn!(
                            "ACP session/load({}) failed for {:?} (bot {}): {}; falling back to session/new",
                            sid, runtime, bot_id, err
                        );
                        let res = session
                            .call_rpc(
                                "session/new",
                                json!({
                                    "cwd": workdir.to_string_lossy(),
                                    "mcpServers": acp_mcp_servers
                                }),
                                Duration::from_secs(15),
                            )
                            .await
                            .map_err(|e| format!("ACP session/new failed for {:?}: {e}", runtime))?;
                        let new_sid = res
                            .get("sessionId")
                            .and_then(|v| v.as_str())
                            .map(String::from)
                            .ok_or_else(|| "ACP session/new response missing `sessionId`".to_string())?;
                        (res, new_sid, false)
                    }
                }
            }
            AcpSessionOpenPlan::New => {
                let res = session
                    .call_rpc(
                        "session/new",
                        json!({
                            "cwd": workdir.to_string_lossy(),
                            "mcpServers": acp_mcp_servers
                        }),
                        Duration::from_secs(15),
                    )
                    .await
                    .map_err(|e| format!("ACP session/new failed for {:?}: {e}", runtime))?;
                let new_sid = res
                    .get("sessionId")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .ok_or_else(|| "ACP session/new response missing `sessionId`".to_string())?;
                (res, new_sid, false)
            }
        };
        session.session_id = session_id.clone();
        session.resumed = resumed;

        // Handshake Step 3: optional session/set_model + session/set_config_option
        // NEVER blindly rewrite a user-selected modelId into an unadvertised variant;
        // send the exact modelId verbatim and fail loudly if rejected.
        let mut model_id_has_reasoning_param = false;
        if let Some(m) = model
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
        {
            let resolved_model_id = match resolve_acp_model_id(m, &sess_res) {
                Ok(id) => id,
                Err(err) => {
                    session.terminate();
                    return Err(format!("ACP_MODEL_ERROR: {err}"));
                }
            };
            model_id_has_reasoning_param =
                model_id_has_bracket_reasoning_param(&resolved_model_id);
            if resolved_model_id != m {
                info!(
                    "Mapped requested model '{m}' to ACP modelId '{resolved_model_id}' for {:?}",
                    runtime
                );
            }
            if let Err(err) = session
                .call_rpc(
                    "session/set_model",
                    json!({
                        "sessionId": session_id,
                        "modelId": resolved_model_id
                    }),
                    Duration::from_secs(6),
                )
                .await
            {
                session.terminate();
                return Err(format!(
                    "ACP_MODEL_ERROR: session/set_model('{resolved_model_id}', requested='{m}') failed for {:?}: {err}",
                    runtime
                ));
            }
            info!(
                "Applied ACP model '{}' to session {} for {:?}",
                resolved_model_id, session_id, runtime
            );
        }

        // Apply explicit dynamic configOptions (e.g. context='1m', reasoning_effort='medium', reasoning='high', fast='true', optimize_for='intelligence')
        let advertised_options = sess_res
            .get("configOptions")
            .and_then(|v| v.as_array());
        for (config_id, value) in &model_params.config_options {
            if let Some(opts) = advertised_options {
                let matching_opt = opts.iter().find(|o| {
                    o.get("id").and_then(|v| v.as_str()) == Some(config_id.as_str())
                });
                let Some(opt_obj) = matching_opt else {
                    warn!(
                        "Skipping stale ACP configOption '{}' (not advertised by current model) for {:?}",
                        config_id, runtime
                    );
                    continue;
                };
                if let Some(choices) = opt_obj.get("options").and_then(|v| v.as_array()) {
                    let allowed = choices.iter().any(|c| {
                        c.get("value").and_then(|v| v.as_str()) == Some(value.as_str())
                    });
                    if !allowed && !choices.is_empty() {
                        warn!(
                            "Skipping unsupported ACP configOption '{}'='{}' (not advertised by current model) for {:?}",
                            config_id, value, runtime
                        );
                        continue;
                    }
                }
            }
            if let Err(err) = session.set_config_option(config_id, value).await {
                session.terminate();
                return Err(format!(
                    "ACP_MODEL_ERROR: session/set_config_option('{config_id}'='{value}') failed for {:?}: {err}",
                    runtime
                ));
            }
            info!(
                "Applied ACP config option '{}'='{}' to session {} for {:?}",
                config_id, value, session_id, runtime
            );
        }

        // Legacy fallback: apply reasoning_effort only when not already set explicitly via config_options or encoded in modelId
        let has_explicit_reasoning = model_params.config_options.contains_key("reasoning_effort")
            || model_params.config_options.contains_key("reasoning")
            || model_params.config_options.contains_key("thought_level");
        if !has_explicit_reasoning
            && !model_id_has_reasoning_param
            && model_params.reasoning_effort != ReasoningEffort::Auto
        {
            if let Some((config_id, value)) =
                resolve_acp_reasoning_config_option(&sess_res, model_params.reasoning_effort)
            {
                if let Err(err) = session.set_config_option(&config_id, &value).await {
                    session.terminate();
                    return Err(format!(
                        "ACP_MODEL_ERROR: session/set_config_option('{config_id}'='{value}') failed for {:?}: {err}",
                        runtime
                    ));
                }
                info!(
                    "Applied ACP config option '{}'='{}' to session {} for {:?}",
                    config_id, value, session_id, runtime
                );
            }
        }

        info!(
            "Established persistent ACP session {} for {:?} (bot {})",
            session.session_id, runtime, bot_id
        );
        Ok(Arc::new(session))
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    /// Returns true if an unresolved `session/request_permission` callback is awaiting user input.
    pub fn has_pending_permission(&self) -> bool {
        self.pending_permission
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    /// Switches the model on an already-connected ACP session.
    pub async fn set_model(&self, model_id: &str) -> Result<Value, String> {
        self.call_rpc(
            "session/set_model",
            json!({
                "sessionId": self.session_id,
                "modelId": model_id
            }),
            Duration::from_secs(6),
        )
        .await
    }

    /// Updates a dynamic config option (e.g. `context`, `reasoning_effort`, `reasoning`, `fast`, `optimize_for`)
    /// on an already-connected ACP session.
    pub async fn set_config_option(&self, config_id: &str, value: &str) -> Result<Value, String> {
        self.call_rpc(
            "session/set_config_option",
            json!({
                "sessionId": self.session_id,
                "configId": config_id,
                "value": value
            }),
            Duration::from_secs(6),
        )
        .await
    }

    async fn call_rpc(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        {
            let mut map = self
                .pending_rpcs
                .lock()
                .map_err(|_| "ACP RPC lock poisoned".to_string())?;
            map.insert(id, tx);
        }

        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        if let Err(err) = write_json_line(&self.stdin, &payload) {
            if let Ok(mut map) = self.pending_rpcs.lock() {
                map.remove(&id);
            }
            return Err(err);
        }

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("ACP RPC channel closed".into()),
            Err(_) => {
                if let Ok(mut map) = self.pending_rpcs.lock() {
                    map.remove(&id);
                }
                Err(format!("ACP RPC `{method}` timed out after {:?}", timeout))
            }
        }
    }

    /// Sends a `session/prompt` turn over the persistent ACP connection and returns
    /// a streaming event channel + completion oneshot.
    pub fn start_prompt(&self, prompt: &str) -> Result<AcpPromptStream, String> {
        if !self.is_alive() {
            return Err("ACP session is no longer alive".into());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (event_tx, event_rx) = mpsc::unbounded_channel();
        let (done_tx, done_rx) = oneshot::channel();

        {
            let mut guard = self
                .active_turn
                .lock()
                .map_err(|_| "ACP turn lock poisoned".to_string())?;
            *guard = Some(PendingTurn {
                rpc_id: id,
                event_tx,
                done_tx: Some(done_tx),
            });
        }

        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "session/prompt",
            "params": {
                "sessionId": self.session_id,
                "prompt": [{ "type": "text", "text": prompt }]
            }
        });

        if let Err(err) = write_json_line(&self.stdin, &payload) {
            if let Ok(mut guard) = self.active_turn.lock() {
                *guard = None;
            }
            return Err(err);
        }

        Ok((event_rx, done_rx))
    }

    /// Responds to a pending `session/request_permission` prompt from the agent.
    pub fn respond_permission(&self, approve: bool) -> bool {
        let pending = self
            .pending_permission
            .lock()
            .ok()
            .and_then(|mut g| g.take());
        let Some((rpc_id, allow_opt, deny_opt)) = pending else {
            return false;
        };
        let result = if approve {
            if let Some(opt_id) = allow_opt {
                json!({ "outcome": { "outcome": "selected", "optionId": opt_id } })
            } else {
                json!({ "outcome": { "outcome": "cancelled" } })
            }
        } else if let Some(opt_id) = deny_opt {
            json!({ "outcome": { "outcome": "selected", "optionId": opt_id } })
        } else {
            json!({ "outcome": { "outcome": "cancelled" } })
        };

        let _ = write_json_line(
            &self.stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": rpc_id,
                "result": result
            }),
        );
        true
    }

    /// Sends an immediate `session/cancel` JSON-RPC notification to stop the active turn.
    pub fn cancel(&self) {
        let _ = write_json_line(
            &self.stdin,
            &json!({
                "jsonrpc": "2.0",
                "method": "session/cancel",
                "params": { "sessionId": self.session_id }
            }),
        );
    }

    /// Terminates the underlying ACP child process cleanly.
    pub fn terminate(&self) {
        self.alive.store(false, Ordering::SeqCst);
        self.cancel();
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for AcpSession {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn parse_jsonrpc_id(v: &Value) -> Option<u64> {
    v.as_u64()
        .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
}

fn write_json_line(stdin: &Arc<StdMutex<ChildStdin>>, value: &Value) -> Result<(), String> {
    let mut line = serde_json::to_string(value).map_err(|e| e.to_string())?;
    line.push('\n');
    let mut guard = stdin
        .lock()
        .map_err(|_| "ACP stdin lock poisoned".to_string())?;
    guard
        .write_all(line.as_bytes())
        .map_err(|e| format!("Failed writing to ACP stdin: {e}"))?;
    guard
        .flush()
        .map_err(|e| format!("Failed flushing ACP stdin: {e}"))
}

/// Orca-aligned Strict Manager ACP permission guard: blocks direct repository file mutations
/// and CLI-internal subagent tools so the Lead Coordinator delegates execution to Flock Worker Bots.
/// Always allows `flock_*` MCP orchestration tools and read-only inspection tools.
pub(crate) fn is_strict_coordinator_blocked_tool(params: Option<&Value>) -> Option<String> {
    let tc = params?.get("toolCall")?;
    let kind = tc
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let title = tc.get("title").and_then(|v| v.as_str()).unwrap_or("");
    let tool_name = tc
        .get("toolName")
        .or_else(|| tc.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let combined = format!("{title} {tool_name}").to_ascii_lowercase();

    // Never block Flock orchestration MCP tools
    if combined.contains("flock_")
        || combined.contains("flock-core")
        || combined.contains("mcp__flock")
    {
        return None;
    }

    let label = if !title.trim().is_empty() {
        title.trim().to_string()
    } else if !tool_name.trim().is_empty() {
        tool_name.trim().to_string()
    } else if !kind.is_empty() {
        kind.clone()
    } else {
        "file edit".to_string()
    };

    if matches!(kind.as_str(), "edit" | "write" | "delete" | "move") {
        return Some(label);
    }

    const BLOCKED_MARKERS: &[&str] = &[
        "write_file",
        "edit_file",
        "replace_file",
        "str_replace",
        "apply_patch",
        "multi_edit",
        "notebook_edit",
        "delete_file",
        "create_file",
        "edit:",
        "write:",
        "tasktoolcall",
        "subagent",
        "dispatch_subagent",
    ];
    if BLOCKED_MARKERS.iter().any(|m| combined.contains(m)) {
        return Some(label);
    }

    None
}

fn handle_permission_request(
    rpc_id: Value,
    params: Option<&Value>,
    auto_approve: bool,
    strict_coordinator: bool,
    stdin: &Arc<StdMutex<ChildStdin>>,
    active_turn: &Arc<StdMutex<Option<PendingTurn>>>,
    pending_permission: &PendingPermissionSlot,
) {
    let options = params
        .and_then(|p| p.get("options"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let allow_option_id = options
        .iter()
        .find(|o| {
            o.get("kind")
                .and_then(|v| v.as_str())
                .is_some_and(|k| k.starts_with("allow"))
                || o.get("optionId")
                    .and_then(|v| v.as_str())
                    .is_some_and(|id| id.contains("allow"))
        })
        .or_else(|| options.first())
        .and_then(|o| o.get("optionId").and_then(|v| v.as_str()))
        .map(String::from);

    let deny_option_id = options
        .iter()
        .find(|o| {
            o.get("kind")
                .and_then(|v| v.as_str())
                .is_some_and(|k| k.starts_with("reject") || k.starts_with("deny"))
                || o.get("optionId")
                    .and_then(|v| v.as_str())
                    .is_some_and(|id| id.contains("reject") || id.contains("deny"))
        })
        .and_then(|o| o.get("optionId").and_then(|v| v.as_str()))
        .map(String::from);

    if strict_coordinator {
        if let Some(blocked_label) = is_strict_coordinator_blocked_tool(params) {
            let result = if let Some(opt_id) = deny_option_id {
                json!({ "outcome": { "outcome": "selected", "optionId": opt_id } })
            } else {
                json!({ "outcome": { "outcome": "cancelled" } })
            };
            let _ = write_json_line(
                stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "result": result
                }),
            );
            if let Ok(guard) = active_turn.lock() {
                if let Some(turn) = guard.as_ref() {
                    let _ = turn.event_tx.send(AcpTurnEvent::ToolCall {
                        tool_call_id: "strict-coordinator-guard".into(),
                        title: format!(
                            "Guard: Blocked `{blocked_label}` in Strict Manager mode — delegate to a Worker Bot via flock_spawn_bot"
                        ),
                        kind: Some("guard".into()),
                        status: Some("failed".into()),
                        raw_input: None,
                    });
                }
            }
            return;
        }
    }

    if auto_approve {
        let result = if let Some(opt_id) = allow_option_id {
            json!({ "outcome": { "outcome": "selected", "optionId": opt_id } })
        } else {
            json!({ "outcome": { "outcome": "cancelled" } })
        };
        let _ = write_json_line(
            stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": rpc_id,
                "result": result
            }),
        );
        return;
    }

    let summary = params
        .and_then(|p| p.get("toolCall"))
        .and_then(|tc| tc.get("title").and_then(|v| v.as_str()))
        .map(|t| format!("Permission requested: {t}"))
        .unwrap_or_else(|| "Agent is requesting permission to proceed".into());

    if let Ok(mut perm) = pending_permission.lock() {
        *perm = Some((rpc_id, allow_option_id, deny_option_id));
    }
    if let Ok(guard) = active_turn.lock() {
        if let Some(turn) = guard.as_ref() {
            let _ = turn
                .event_tx
                .send(AcpTurnEvent::PermissionRequested { summary });
        }
    }
}

/// Parses an ACP `session/update` notification's `params` into a structured `AcpTurnEvent`.
pub fn parse_acp_session_update(params: Option<&Value>) -> Option<AcpTurnEvent> {
    let update = params?.get("update")?;
    let kind = update.get("sessionUpdate").and_then(|v| v.as_str())?;
    match kind {
        "agent_thought_chunk" => {
            let text = update
                .get("content")
                .and_then(|c| c.get("text"))
                .and_then(|v| v.as_str())?;
            if text.is_empty() {
                None
            } else {
                Some(AcpTurnEvent::ThoughtChunk(text.to_string()))
            }
        }
        "agent_message_chunk" => {
            let text = update
                .get("content")
                .and_then(|c| c.get("text"))
                .and_then(|v| v.as_str())?;
            if text.is_empty() {
                None
            } else {
                Some(AcpTurnEvent::MessageChunk(text.to_string()))
            }
        }
        "tool_call" | "tool_call_update" => {
            let tool_call_id = update
                .get("toolCallId")
                .and_then(|v| v.as_str())
                .unwrap_or("tool")
                .to_string();
            let title = update
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Tool call")
                .to_string();
            let tc_kind = update
                .get("kind")
                .and_then(|v| v.as_str())
                .map(String::from);
            let status = update
                .get("status")
                .and_then(|v| v.as_str())
                .map(String::from);
            let raw_input = update.get("rawInput").cloned();
            Some(AcpTurnEvent::ToolCall {
                tool_call_id,
                title,
                kind: tc_kind,
                status,
                raw_input,
            })
        }
        _ => None,
    }
}

fn normalize_model_key(raw: &str) -> String {
    raw.trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| match c {
            '_' | '.' | ' ' | '\t' => '-',
            other => other,
        })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// Extracts `(model_id, optional_display_name)` pairs from an ACP `session/new` response.
pub fn extract_acp_available_models(session_new_result: &Value) -> Vec<(String, Option<String>)> {
    let arr = session_new_result
        .get("models")
        .and_then(|m| m.get("availableModels"))
        .and_then(|v| v.as_array())
        .or_else(|| {
            session_new_result
                .get("availableModels")
                .and_then(|v| v.as_array())
        });

    let Some(items) = arr else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in items {
        if let Some(s) = item.as_str() {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                out.push((trimmed.to_string(), None));
            }
            continue;
        }
        let Some(obj) = item.as_object() else {
            continue;
        };
        let id = obj
            .get("modelId")
            .or_else(|| obj.get("id"))
            .or_else(|| obj.get("value"))
            .or_else(|| obj.get("name"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let Some(id) = id else {
            continue;
        };
        let name = obj
            .get("name")
            .or_else(|| obj.get("label"))
            .or_else(|| obj.get("title"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != id)
            .map(String::from);
        out.push((id.to_string(), name));
    }
    out
}

/// Resolves a requested model ID/name against the authoritative `availableModels`
/// returned by ACP `session/new`.
///
/// If the server did not advertise `availableModels`, passes `requested` through
/// unchanged so `session/set_model` can validate it directly.
pub fn resolve_acp_model_id(
    requested: &str,
    session_new_result: &Value,
) -> Result<String, String> {
    let req = requested.trim();
    if req.is_empty() {
        return Err("Requested model ID is empty".to_string());
    }
    let available = extract_acp_available_models(session_new_result);
    if available.is_empty() {
        return Ok(req.to_string());
    }

    // 1. Exact case-insensitive match on modelId
    if let Some((id, _)) = available
        .iter()
        .find(|(id, _)| id.eq_ignore_ascii_case(req))
    {
        return Ok(id.clone());
    }

    // 2. Exact case-insensitive match on display name
    if let Some((id, _)) = available.iter().find(|(_, name)| {
        name.as_deref()
            .is_some_and(|n| n.eq_ignore_ascii_case(req))
    }) {
        return Ok(id.clone());
    }

    // 3. Unique normalized match (`_`, `.`, whitespace -> `-`) on modelId or display name
    let req_norm = normalize_model_key(req);
    let mut norm_matches: Vec<&str> = available
        .iter()
        .filter(|(id, name)| {
            normalize_model_key(id) == req_norm
                || name
                    .as_deref()
                    .is_some_and(|n| normalize_model_key(n) == req_norm)
        })
        .map(|(id, _)| id.as_str())
        .collect();
    norm_matches.dedup();
    if norm_matches.len() == 1 {
        return Ok(norm_matches[0].to_string());
    }

    let preview: Vec<&str> = available
        .iter()
        .take(12)
        .map(|(id, _)| id.as_str())
        .collect();
    let suffix = if available.len() > preview.len() {
        format!(", ... (+{} more)", available.len() - preview.len())
    } else {
        String::new()
    };
    Err(format!(
        "Model '{req}' is not available in this ACP session. Available models: [{}{suffix}]",
        preview.join(", ")
    ))
}

/// Returns `true` when a bracket-parameterized ACP model ID already encodes a
/// reasoning parameter (`reasoning_effort`, `effort`, or `reasoning`).
pub fn model_id_has_bracket_reasoning_param(model_id: &str) -> bool {
    let trimmed = model_id.trim();
    let (Some(open_idx), Some(close_idx)) = (trimmed.find('['), trimmed.rfind(']')) else {
        return false;
    };
    if close_idx <= open_idx + 1 || close_idx != trimmed.len() - 1 {
        return false;
    }
    trimmed[open_idx + 1..close_idx].split(',').any(|entry| {
        let Some((raw_key, _)) = entry.split_once('=') else {
            return false;
        };
        matches!(
            raw_key.trim().to_ascii_lowercase().as_str(),
            "reasoning_effort" | "effort" | "reasoning"
        )
    })
}

/// Finds a matching ACP v1 `configOptions` entry for reasoning effort
/// (`thought_level`, `reasoning_effort`, `effort`, or `reasoning`).
pub fn resolve_acp_reasoning_config_option(
    session_new_result: &Value,
    effort: ReasoningEffort,
) -> Option<(String, String)> {
    if effort == ReasoningEffort::Auto {
        return None;
    }
    let opts = session_new_result.get("configOptions")?.as_array()?;
    let target_opt = opts.iter().find(|opt| {
        let cat = opt
            .get("category")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let id = opt
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        matches!(
            cat.as_str(),
            "thought_level" | "reasoning_effort" | "effort" | "reasoning"
        ) || matches!(
            id.as_str(),
            "thought_level" | "reasoning_effort" | "effort" | "reasoning"
        )
    })?;

    let config_id = target_opt.get("id").and_then(|v| v.as_str())?.to_string();
    let desired_candidates: &[&str] = match effort {
        ReasoningEffort::Low => &["low", "minimal"],
        ReasoningEffort::Medium => &["medium", "med"],
        ReasoningEffort::High => &["high"],
        ReasoningEffort::Max => &["max", "xhigh", "extra-high", "high"],
        ReasoningEffort::Auto => &[],
    };

    if let Some(choices) = target_opt.get("options").and_then(|v| v.as_array()) {
        let values: Vec<String> = choices
            .iter()
            .filter_map(|item| {
                item.as_str().map(String::from).or_else(|| {
                    item.get("value")
                        .or_else(|| item.get("id"))
                        .and_then(|v| v.as_str())
                        .map(String::from)
                })
            })
            .collect();
        if !values.is_empty() {
            for cand in desired_candidates {
                if let Some(found) = values.iter().find(|v| v.eq_ignore_ascii_case(cand)) {
                    return Some((config_id, found.clone()));
                }
            }
            return None;
        }
    }

    Some((config_id, effort.as_str().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_transport_router_tiers() {
        assert_eq!(
            resolve_transport(&AgentRuntime::CodeBuddy, None),
            AgentTransportKind::Acp
        );
        assert_eq!(
            resolve_transport(&AgentRuntime::CursorCli, None),
            AgentTransportKind::Acp
        );
        assert_eq!(
            resolve_transport(&AgentRuntime::GeminiCli, None),
            AgentTransportKind::Acp
        );
        assert_eq!(
            resolve_transport(&AgentRuntime::OpenCode, None),
            AgentTransportKind::Acp
        );
        assert_eq!(
            resolve_transport(&AgentRuntime::Antigravity, None),
            AgentTransportKind::Acp
        );
        assert_eq!(
            resolve_transport(&AgentRuntime::ClaudeCode, None),
            AgentTransportKind::StreamJsonHeadless
        );
        assert_eq!(
            resolve_transport(&AgentRuntime::Codex, None),
            AgentTransportKind::StreamJsonHeadless
        );
        assert_eq!(
            resolve_transport(&AgentRuntime::Shell, None),
            AgentTransportKind::Pty
        );
        assert_eq!(
            resolve_transport(&AgentRuntime::CodeBuddy, Some("custom-cmd")),
            AgentTransportKind::Pty
        );
    }

    #[tokio::test]
    async fn persistent_acp_session_handles_multi_turn_streaming_and_auto_approve_permission() {
        let python = if crate::runtimes::find_binary("python3").is_some() {
            "python3"
        } else {
            return;
        };

        // Mock persistent ACP agent: handles initialize, session/new, session/set_model,
        // and 2 consecutive session/prompt turns (including a session/request_permission callback).
        let script = r#"
import sys, json
turn = 0
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    m = msg.get("method")
    rid = msg.get("id")
    if m == "initialize":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":1}}), flush=True)
    elif m == "session/new":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"sessionId":"acp-sess-42"}}), flush=True)
    elif m == "session/set_model":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{}}), flush=True)
    elif m == "session/prompt":
        turn += 1
        print(json.dumps({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"acp-sess-42","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Thinking on turn " + str(turn)}}}}), flush=True)
        print(json.dumps({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"acp-sess-42","update":{"sessionUpdate":"tool_call","toolCallId":"tc-1","title":"Shell: ls","kind":"execute","status":"in_progress"}}}), flush=True)
        if turn == 1:
            # Request permission from client and wait for client response
            print(json.dumps({"jsonrpc":"2.0","id":99,"method":"session/request_permission","params":{"sessionId":"acp-sess-42","toolCall":{"title":"Run ls"},"options":[{"optionId":"allow_once","kind":"allow_once","name":"Allow"}]}}), flush=True)
            perm_reply = json.loads(sys.stdin.readline())
            chosen = perm_reply["result"]["outcome"]["optionId"]
            print(json.dumps({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"acp-sess-42","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Approved:" + chosen}}}}), flush=True)
        else:
            print(json.dumps({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"acp-sess-42","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Turn2-OK"}}}}), flush=True)
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"stopReason":"end_turn"}}), flush=True)
"#;

        let session = AcpSession::connect_with_command(
            "bot-test",
            AgentRuntime::CodeBuddy,
            python,
            &["-u".into(), "-c".into(), script.into()],
            &[],
            Some("deepseek-v4"),
            AcpModelParams::default(),
            SandboxMode::AutoApprove,
            CoordinatorMode::Direct,
            Path::new("/tmp"),
            17420,
            &[],
            None,
        )
        .await
        .expect("ACP connect should succeed");
        assert_eq!(session.session_id, "acp-sess-42");

        // Turn 1 (verifies auto-approve permission callback + thought/tool/message streaming)
        let (mut rx1, done1) = session.start_prompt("First message").unwrap();
        let res1 = done1.await.unwrap().expect("turn 1 ok");
        assert_eq!(res1.get("stopReason").and_then(|v| v.as_str()), Some("end_turn"));

        let mut msg1 = String::new();
        let mut saw_thought = false;
        let mut saw_tool = false;
        while let Ok(ev) = rx1.try_recv() {
            match ev {
                AcpTurnEvent::ThoughtChunk(t) if t.contains("turn 1") => saw_thought = true,
                AcpTurnEvent::ToolCall { title, .. } if title.contains("Shell: ls") => {
                    saw_tool = true
                }
                AcpTurnEvent::MessageChunk(m) => msg1.push_str(&m),
                _ => {}
            }
        }
        assert!(saw_thought);
        assert!(saw_tool);
        assert_eq!(msg1, "Approved:allow_once");

        // Turn 2 on the SAME persistent process (zero cold-start)
        let (mut rx2, done2) = session.start_prompt("Second message").unwrap();
        let res2 = done2.await.unwrap().expect("turn 2 ok");
        assert_eq!(res2.get("stopReason").and_then(|v| v.as_str()), Some("end_turn"));
        let mut msg2 = String::new();
        while let Ok(ev) = rx2.try_recv() {
            if let AcpTurnEvent::MessageChunk(m) = ev {
                msg2.push_str(&m);
            }
        }
        assert_eq!(msg2, "Turn2-OK");
        session.terminate();
    }

    #[test]
    fn parses_integer_and_string_jsonrpc_ids() {
        assert_eq!(parse_jsonrpc_id(&json!(42)), Some(42));
        assert_eq!(parse_jsonrpc_id(&json!("42")), Some(42));
        assert_eq!(parse_jsonrpc_id(&json!("not-a-num")), None);
        assert_eq!(parse_jsonrpc_id(&json!(null)), None);
    }

    #[test]
    fn strict_coordinator_guard_blocks_edits_and_allows_flock_mcp() {
        assert!(is_strict_coordinator_blocked_tool(Some(&json!({
            "toolCall": { "kind": "edit", "title": "Edit src/main.rs" }
        })))
        .is_some());
        assert!(is_strict_coordinator_blocked_tool(Some(&json!({
            "toolCall": { "kind": "other", "title": "write_file", "toolName": "write_file" }
        })))
        .is_some());
        assert!(is_strict_coordinator_blocked_tool(Some(&json!({
            "toolCall": { "kind": "other", "title": "taskToolCall: explore repo" }
        })))
        .is_some());
        // Read-only & Flock orchestration MCP tools are always allowed
        assert!(is_strict_coordinator_blocked_tool(Some(&json!({
            "toolCall": { "kind": "read", "title": "Read README.md" }
        })))
        .is_none());
        assert!(is_strict_coordinator_blocked_tool(Some(&json!({
            "toolCall": { "kind": "other", "title": "mcp__flock-core__flock_spawn_bot" }
        })))
        .is_none());
    }

    #[test]
    fn resolves_acp_model_id_across_namespaces() {
        let session_res = json!({
            "sessionId": "sess-1",
            "models": {
                "availableModels": [
                    { "modelId": "gemini-helium-300k-medium", "name": "Gemini Helium 300K Medium" },
                    { "modelId": "deepseek-v4.1-flash-1017-high", "name": "DeepSeek V4.1 Flash 1017 High" },
                    { "id": "claude_sonnet_4", "label": "Claude Sonnet 4" }
                ]
            }
        });

        // Exact modelId (case-insensitive)
        assert_eq!(
            resolve_acp_model_id("GEMINI-HELIUM-300K-MEDIUM", &session_res).unwrap(),
            "gemini-helium-300k-medium"
        );
        // Display name match
        assert_eq!(
            resolve_acp_model_id("Gemini Helium 300K Medium", &session_res).unwrap(),
            "gemini-helium-300k-medium"
        );
        // Normalized match (dots/underscores/spaces -> `-`)
        assert_eq!(
            resolve_acp_model_id("deepseek-v4-1-flash-1017-high", &session_res).unwrap(),
            "deepseek-v4.1-flash-1017-high"
        );
        assert_eq!(
            resolve_acp_model_id("claude-sonnet-4", &session_res).unwrap(),
            "claude_sonnet_4"
        );
        // Unknown model returns explicit error listing available models
        let err = resolve_acp_model_id("gemini-helium-medium", &session_res)
            .expect_err("unknown model should fail");
        assert!(err.contains("gemini-helium-medium"));
        assert!(err.contains("gemini-helium-300k-medium"));

        // When availableModels is absent, pass through so server validates it
        let no_models = json!({ "sessionId": "sess-2" });
        assert_eq!(
            resolve_acp_model_id("custom-model", &no_models).unwrap(),
            "custom-model"
        );
    }

    #[tokio::test]
    async fn acp_connect_fails_loudly_when_set_model_is_rejected() {
        let python = if crate::runtimes::find_binary("python3").is_some() {
            "python3"
        } else {
            return;
        };

        let script = r#"
import sys, json
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    m = msg.get("method")
    rid = msg.get("id")
    if m == "initialize":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":1}}), flush=True)
    elif m == "session/new":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"sessionId":"acp-sess-err"}}), flush=True)
    elif m == "session/set_model":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"error":{"code":-32602,"message":"Invalid params"}}), flush=True)
"#;

        let err = AcpSession::connect_with_command(
            "bot-model-err",
            AgentRuntime::CursorCli,
            python,
            &["-u".into(), "-c".into(), script.into()],
            &[],
            Some("gemini-helium-medium"),
            AcpModelParams::default(),
            SandboxMode::AutoApprove,
            CoordinatorMode::Direct,
            Path::new("/tmp"),
            17420,
            &[],
            None,
        )
        .await
        .err()
        .expect("connect should fail loudly when session/set_model returns Invalid params");

        assert!(err.starts_with("ACP_MODEL_ERROR:"), "got: {err}");
        assert!(err.contains("Invalid params"), "got: {err}");
    }

    #[test]
    fn detects_bracket_reasoning_param_on_acp_model_id() {
        assert!(model_id_has_bracket_reasoning_param(
            "grok-4.7[context=256k,reasoning_effort=high,fast=true]"
        ));
        assert!(model_id_has_bracket_reasoning_param(
            "gpt-5.6-sol[context=272K,reasoning=medium,fast=false]"
        ));
        assert!(model_id_has_bracket_reasoning_param(
            "grok-4.6[effort=high,fast=true]"
        ));
        assert!(!model_id_has_bracket_reasoning_param("composer-2.5[fast=true]"));
        assert!(!model_id_has_bracket_reasoning_param("deepseek-v4"));
    }

    #[tokio::test]
    async fn acp_connect_preserves_selected_parameterized_model_and_applies_config_option() {
        let python = if crate::runtimes::find_binary("python3").is_some() {
            "python3"
        } else {
            return;
        };

        // 1. Parameterized Cursor-style modelId MUST be sent verbatim even when stale Effort/Context exist on the Bot
        let script_param = r#"
import sys, json
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    m = msg.get("method")
    rid = msg.get("id")
    if m == "initialize":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":1}}), flush=True)
    elif m == "session/new":
        print(json.dumps({
            "jsonrpc":"2.0",
            "id":rid,
            "result":{
                "sessionId":"acp-sess-param",
                "models":{
                    "availableModels":[
                        {"modelId":"gemini-helium[context=300k,reasoning_effort=high]","name":"Gemini Helium 300K High"}
                    ]
                }
            }
        }), flush=True)
    elif m == "session/set_model":
        mid = msg["params"]["modelId"]
        if mid == "gemini-helium[context=300k,reasoning_effort=high]":
            print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{}}), flush=True)
        else:
            print(json.dumps({"jsonrpc":"2.0","id":rid,"error":{"code":-32602,"message":"unexpected mutated modelId: " + mid}}), flush=True)
"#;

        let s1 = AcpSession::connect_with_command(
            "bot-param",
            AgentRuntime::CursorCli,
            python,
            &["-u".into(), "-c".into(), script_param.into()],
            &[],
            Some("gemini-helium[context=300k,reasoning_effort=high]"),
            AcpModelParams {
                context_window_override: Some(600_000),
                reasoning_effort: ReasoningEffort::Medium,
                config_options: Default::default(),
            },
            SandboxMode::AutoApprove,
            CoordinatorMode::Direct,
            Path::new("/tmp"),
            17420,
            &[],
            None,
        )
        .await
        .expect("selected parameterized modelId must be sent verbatim without mutation");
        s1.terminate();

        // 2. Standard ACP v1 configOptions uses session/set_config_option for thought_level
        let script_cfg = r#"
import sys, json
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    m = msg.get("method")
    rid = msg.get("id")
    if m == "initialize":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":1}}), flush=True)
    elif m == "session/new":
        print(json.dumps({
            "jsonrpc":"2.0",
            "id":rid,
            "result":{
                "sessionId":"acp-sess-cfg",
                "configOptions":[
                    {
                        "id":"reasoning_effort",
                        "category":"thought_level",
                        "options":[{"value":"low"},{"value":"medium"},{"value":"high"}]
                    }
                ]
            }
        }), flush=True)
    elif m == "session/set_model":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{}}), flush=True)
    elif m == "session/set_config_option":
        p = msg["params"]
        if p.get("configId") == "reasoning_effort" and p.get("value") == "high":
            print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{}}), flush=True)
        else:
            print(json.dumps({"jsonrpc":"2.0","id":rid,"error":{"code":-32602,"message":"bad config option"}}), flush=True)
"#;

        let s2 = AcpSession::connect_with_command(
            "bot-cfg",
            AgentRuntime::CursorCli,
            python,
            &["-u".into(), "-c".into(), script_cfg.into()],
            &[],
            Some("deepseek-v4"),
            AcpModelParams {
                context_window_override: None,
                reasoning_effort: ReasoningEffort::High,
                config_options: Default::default(),
            },
            SandboxMode::AutoApprove,
            CoordinatorMode::Direct,
            Path::new("/tmp"),
            17420,
            &[],
            None,
        )
        .await
        .expect("session/set_config_option should succeed");
        s2.terminate();
    }

    #[test]
    fn choose_acp_session_open_plan_matches_orca_precedence() {
        // No resume_session_id -> always new
        let both = json!({
            "agentCapabilities": {
                "loadSession": true,
                "sessionCapabilities": { "resume": {} }
            }
        });
        assert_eq!(choose_acp_session_open_plan(&both, None), AcpSessionOpenPlan::New);
        assert_eq!(choose_acp_session_open_plan(&both, Some("   ")), AcpSessionOpenPlan::New);

        // Both advertised -> prefer session/resume over session/load
        assert_eq!(
            choose_acp_session_open_plan(&both, Some("sess-abc-123")),
            AcpSessionOpenPlan::Resume("sess-abc-123".into())
        );

        // Only loadSession -> session/load
        let load_only = json!({
            "agentCapabilities": {
                "loadSession": true
            }
        });
        assert_eq!(
            choose_acp_session_open_plan(&load_only, Some("sess-abc-123")),
            AcpSessionOpenPlan::Load("sess-abc-123".into())
        );

        // Explicit resume: false disables resume even if key exists
        let resume_false = json!({
            "agentCapabilities": {
                "loadSession": true,
                "sessionCapabilities": { "resume": false }
            }
        });
        assert_eq!(
            choose_acp_session_open_plan(&resume_false, Some("sess-abc-123")),
            AcpSessionOpenPlan::Load("sess-abc-123".into())
        );

        // Neither advertised -> session/new
        let neither = json!({ "agentCapabilities": {} });
        assert_eq!(
            choose_acp_session_open_plan(&neither, Some("sess-abc-123")),
            AcpSessionOpenPlan::New
        );
    }

    #[tokio::test]
    async fn acp_session_resumes_loads_and_falls_back_to_new() {
        let python = if std::process::Command::new("python3")
            .arg("--version")
            .output()
            .is_ok()
        {
            "python3"
        } else {
            return;
        };

        // 1. session/resume succeeds even when response omits sessionId
        let script_resume = r#"
import sys, json
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    m = msg.get("method")
    rid = msg.get("id")
    if m == "initialize":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":True,"sessionCapabilities":{"resume":{}}}}}), flush=True)
    elif m == "session/resume":
        assert msg["params"]["sessionId"] == "sess-resume-1"
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{}}), flush=True)
    elif m == "session/new":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"error":{"code":-32000,"message":"should not call session/new"}}), flush=True)
"#;
        let r1 = AcpSession::connect_with_command(
            "bot-resume",
            AgentRuntime::CursorCli,
            python,
            &["-u".into(), "-c".into(), script_resume.into()],
            &[],
            None,
            AcpModelParams::default(),
            SandboxMode::AutoApprove,
            CoordinatorMode::Direct,
            Path::new("/tmp"),
            17420,
            &[],
            Some("sess-resume-1"),
        )
        .await
        .expect("session/resume should succeed");
        assert_eq!(r1.session_id, "sess-resume-1");
        assert!(r1.resumed);
        r1.terminate();

        // 2. session/load succeeds with replayed session/update notifications ignored during handshake
        let script_load = r#"
import sys, json
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    m = msg.get("method")
    rid = msg.get("id")
    if m == "initialize":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":True}}}), flush=True)
    elif m == "session/load":
        assert msg["params"]["sessionId"] == "sess-load-2"
        print(json.dumps({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"sess-load-2","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"replayed"}}}}), flush=True)
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{}}), flush=True)
"#;
        let r2 = AcpSession::connect_with_command(
            "bot-load",
            AgentRuntime::CodeBuddy,
            python,
            &["-u".into(), "-c".into(), script_load.into()],
            &[],
            None,
            AcpModelParams::default(),
            SandboxMode::AutoApprove,
            CoordinatorMode::Direct,
            Path::new("/tmp"),
            17420,
            &[],
            Some("sess-load-2"),
        )
        .await
        .expect("session/load should succeed");
        assert_eq!(r2.session_id, "sess-load-2");
        assert!(r2.resumed);
        r2.terminate();

        // 3. Expired session/resume falls back cleanly to session/new
        let script_fallback = r#"
import sys, json
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    m = msg.get("method")
    rid = msg.get("id")
    if m == "initialize":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":1,"agentCapabilities":{"sessionCapabilities":{"resume":{}}}}}), flush=True)
    elif m == "session/resume":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"error":{"code":-32001,"message":"session expired"}}), flush=True)
    elif m == "session/new":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"sessionId":"sess-fresh-3"}}), flush=True)
"#;
        let r3 = AcpSession::connect_with_command(
            "bot-fallback",
            AgentRuntime::CursorCli,
            python,
            &["-u".into(), "-c".into(), script_fallback.into()],
            &[],
            None,
            AcpModelParams::default(),
            SandboxMode::AutoApprove,
            CoordinatorMode::Direct,
            Path::new("/tmp"),
            17420,
            &[],
            Some("sess-expired-0"),
        )
        .await
        .expect("expired session/resume should fall back to session/new");
        assert_eq!(r3.session_id, "sess-fresh-3");
        assert!(!r3.resumed);
        r3.terminate();
    }
}
