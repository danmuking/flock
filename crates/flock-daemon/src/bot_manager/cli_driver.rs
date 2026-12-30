//! Structured headless CLI invocation builders, stream-json parsers,
//! runtime binary resolution, ANSI stripping, and readable bot-naming helpers.

use crate::protocol::{AgentRuntime, CoordinatorMode, SandboxMode};


pub(super) fn supports_structured_headless(runtime: &AgentRuntime, custom: Option<&str>) -> bool {
    if custom.map(str::trim).is_some_and(|s| !s.is_empty()) {
        return false;
    }
    matches!(
        runtime,
        AgentRuntime::CursorCli
            | AgentRuntime::ClaudeCode
            | AgentRuntime::CodeBuddy
            | AgentRuntime::Codex
    )
}

pub(super) fn append_reasoning_effort_args(
    runtime: &AgentRuntime,
    effort: crate::protocol::ReasoningEffort,
    args: &mut Vec<String>,
) {
    if effort == crate::protocol::ReasoningEffort::Auto {
        return;
    }
    match runtime {
        AgentRuntime::ClaudeCode => {
            args.push("--effort".into());
            args.push(effort.as_str().into());
        }
        AgentRuntime::Codex => {
            let codex_val = match effort {
                crate::protocol::ReasoningEffort::Max => "xhigh",
                other => other.as_str(),
            };
            args.push("-c".into());
            args.push(format!("model_reasoning_effort=\"{codex_val}\""));
        }
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn build_structured_cli_invocation(
    runtime: &AgentRuntime,
    model: Option<&str>,
    session_id: Option<&str>,
    sandbox_mode: SandboxMode,
    reasoning_effort: crate::protocol::ReasoningEffort,
    coordinator_mode: CoordinatorMode,
    system_prompt: Option<&str>,
    mcp_config_path: Option<&str>,
    mcp_servers: &[crate::extensions::McpServerConfig],
    prompt: &str,
) -> (String, Vec<String>) {
    let clean_model = model
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"));
    let auto_approve = sandbox_mode == SandboxMode::AutoApprove;
    let is_strict_coordinator = coordinator_mode == CoordinatorMode::Strict;

    let candidates: &[&str] = match runtime {
        AgentRuntime::CursorCli => &["cursor-agent", "agent"],
        AgentRuntime::ClaudeCode => &["claude"],
        AgentRuntime::CodeBuddy => &["codebuddy", "cbc", "codebuddy-code"],
        AgentRuntime::Codex => &["codex"],
        _ => &["claude"],
    };
    let program = candidates
        .iter()
        .find(|b| crate::runtimes::find_binary(b).is_some())
        .copied()
        .unwrap_or(candidates[0])
        .to_string();

    let mut args = Vec::new();
    match runtime {
        AgentRuntime::CursorCli => {
            args.push("-p".into());
            args.push("--output-format".into());
            args.push("stream-json".into());
            args.push("--trust".into());
            if auto_approve {
                args.push("--force".into());
                args.push("--approve-mcps".into());
            }
            if let Some(m) = clean_model {
                args.push("--model".into());
                args.push(m.into());
            }
            if let Some(sid) = session_id {
                args.push("--resume".into());
                args.push(sid.into());
            }
            args.push(prompt.into());
        }
        AgentRuntime::ClaudeCode | AgentRuntime::CodeBuddy => {
            args.push("-p".into());
            args.push("--output-format".into());
            args.push("stream-json".into());
            args.push("--verbose".into());
            if auto_approve {
                args.push("--dangerously-skip-permissions".into());
            }
            if let Some(cfg_path) = mcp_config_path.filter(|s| !s.trim().is_empty()) {
                args.push("--mcp-config".into());
                args.push(cfg_path.into());
            }
            if let Some(sp) = system_prompt.filter(|s| !s.trim().is_empty()) {
                args.push("--append-system-prompt".into());
                args.push(sp.into());
            }
            if is_strict_coordinator {
                // Orca-aligned tool-level isolation: block direct file mutations and competing
                // CLI-internal subagent tools so the Coordinator delegates via `flock_spawn_bot`.
                args.push("--disallowedTools".into());
                args.push("Edit,Write,MultiEdit,NotebookEdit,Task,Agent".into());
            }
            if let Some(m) = clean_model {
                args.push("--model".into());
                args.push(m.into());
            }
            append_reasoning_effort_args(runtime, reasoning_effort, &mut args);
            if let Some(sid) = session_id {
                args.push("--resume".into());
                args.push(sid.into());
            }
            args.push(prompt.into());
        }
        AgentRuntime::Codex => {
            args.push("exec".into());
            if let Some(sid) = session_id {
                args.push("resume".into());
                args.push(sid.into());
            }
            args.push("--json".into());
            if is_strict_coordinator {
                // Orca-aligned read-only sandbox for Strict Manager Codex; MCP `flock-core` remains active.
                args.push("--sandbox".into());
                args.push("read-only".into());
            } else if auto_approve {
                args.push("--dangerously-bypass-approvals-and-sandbox".into());
            }
            if let Some(m) = clean_model {
                args.push("--model".into());
                args.push(m.into());
            }
            append_reasoning_effort_args(runtime, reasoning_effort, &mut args);
            args.extend(crate::extensions::build_codex_mcp_cli_args(mcp_servers));
            args.push(prompt.into());
        }
        AgentRuntime::GeminiCli => {
            if let Some(m) = clean_model {
                args.push("--model".into());
                args.push(m.into());
            }
            if auto_approve {
                args.push("--yolo".into());
            }
            if let Some(sid) = session_id {
                args.push("--resume".into());
                args.push(sid.into());
            }
            args.push("-p".into());
            args.push(prompt.into());
        }
        _ => {
            args.push(prompt.into());
        }
    }

    (program, args)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ParsedSubagentTask {
    pub(super) call_id: String,
    pub(super) name: String,
    pub(super) goal: String,
    pub(super) completed: bool,
    pub(super) failed: bool,
    pub(super) summary: Option<String>,
}

#[derive(Default, Debug, PartialEq, Eq)]
pub(super) struct ParsedStructuredLine {
    pub(super) session_id: Option<String>,
    pub(super) thinking_text: Option<String>,
    pub(super) assistant_text: Option<String>,
    pub(super) tool_activity: Option<String>,
    pub(super) subagent_task: Option<ParsedSubagentTask>,
    pub(super) usage_tokens: Option<u64>,
    pub(super) error_text: Option<String>,
}

pub(super) fn format_tool_label(raw_name: &str, args: Option<&serde_json::Value>) -> String {
    let clean_raw = raw_name
        .trim_end_matches("ToolCall")
        .trim_end_matches("tool_call")
        .trim();
    let lower = clean_raw.to_ascii_lowercase();
    let display_name = match lower.as_str() {
        "shell" | "bash" | "run_terminal_cmd" | "run_command" | "terminal" => "Shell",
        "read" | "read_file" | "view_file" => "Read",
        "edit" | "edit_file" | "replace_file_content" | "str_replace" => "Edit",
        "write" | "write_file" | "write_to_file" => "Write",
        "grep" | "ripgrep" | "search" | "codebase_search" => "Search",
        "glob" | "ls" | "list_dir" | "find_files" => "List",
        "task" | "agent" | "subagent" => "Task",
        "websearch" | "web_search" | "google_search" => "Web Search",
        "webfetch" | "web_fetch" | "browse" => "Fetch",
        "mcp" => "MCP",
        _ => {
            if clean_raw.is_empty() {
                "Tool"
            } else {
                clean_raw
            }
        }
    };

    let target = args.and_then(|a| {
        for key in [
            "command",
            "cmd",
            "file_path",
            "path",
            "target_file",
            "pattern",
            "glob_pattern",
            "query",
            "url",
            "description",
            "tool_name",
            "name",
        ] {
            if let Some(s) = a.get(key).and_then(|v| v.as_str()) {
                let t = s.trim();
                if !t.is_empty() {
                    return Some(truncate(t, 76));
                }
            }
        }
        None
    });

    match target {
        Some(t) => format!("{display_name}: {t}"),
        None => display_name.to_string(),
    }
}

pub(super) fn is_subagent_tool_name(raw: &str) -> bool {
    let lower = raw
        .trim_end_matches("ToolCall")
        .trim_end_matches("tool_call")
        .to_ascii_lowercase();
    lower == "task"
        || lower == "agent"
        || lower.contains("subagent")
        || lower == "dispatch_task"
        || lower == "flock_spawn_bot"
}

pub(super) fn select_cursor_tool_call(
    tc_obj: &serde_json::Map<String, serde_json::Value>,
) -> Option<(&String, &serde_json::Value)> {
    // Prefer keys explicitly ending in `ToolCall` / `tool_call` (e.g. `taskToolCall`, `shellToolCall`)
    // so metadata fields like `hookAdditionalContexts` (alphabetically earlier) are never picked instead.
    tc_obj
        .iter()
        .find(|(k, v)| {
            v.is_object()
                && (k.ends_with("ToolCall")
                    || k.ends_with("tool_call")
                    || v.get("args").is_some()
                    || v.get("result").is_some())
        })
        .or_else(|| {
            tc_obj.iter().find(|(k, v)| {
                v.is_object()
                    && !k.eq_ignore_ascii_case("hookAdditionalContexts")
                    && !k.starts_with("hook")
            })
        })
}

pub(super) fn extract_content_text(val: &serde_json::Value) -> Option<String> {
    if let Some(s) = val.as_str() {
        let t = s.trim();
        return if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        };
    }
    if let Some(arr) = val.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(s) = item.as_str() {
                if !s.trim().is_empty() {
                    parts.push(s.trim().to_string());
                }
            } else if let Some(obj) = item.as_object() {
                if obj.get("type").and_then(|v| v.as_str()) == Some("text") {
                    if let Some(t) = obj.get("text").and_then(|v| v.as_str()) {
                        if !t.trim().is_empty() {
                            parts.push(t.trim().to_string());
                        }
                    }
                }
            }
        }
        if !parts.is_empty() {
            return Some(parts.join("\n\n"));
        }
    }
    None
}

pub(super) fn parse_structured_cli_line(line: &str) -> ParsedStructuredLine {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return ParsedStructuredLine::default();
    }

    let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        let clean = strip_ansi_basic(trimmed);
        if clean.trim().is_empty() {
            return ParsedStructuredLine::default();
        }
        return ParsedStructuredLine {
            assistant_text: Some(clean.trim().to_string()),
            ..Default::default()
        };
    };

    let mut out = ParsedStructuredLine::default();

    // Capture session_id / thread_id for multi-turn --resume
    for key in ["session_id", "sessionId", "thread_id", "threadId", "chatId"] {
        if let Some(sid) = val.get(key).and_then(|v| v.as_str()) {
            if !sid.trim().is_empty() {
                out.session_id = Some(sid.trim().to_string());
                break;
            }
        }
    }

    // Capture cumulative token usage for context window indicator
    if let Some(usage) = val
        .get("usage")
        .or_else(|| val.pointer("/message/usage"))
        .or_else(|| val.pointer("/result/usage"))
    {
        let total = usage
            .get("total_tokens")
            .or_else(|| usage.get("totalTokens"))
            .and_then(|v| v.as_u64())
            .unwrap_or_else(|| {
                let inp = usage.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let outp = usage.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let cache_read = usage
                    .get("cache_read_input_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                inp + outp + cache_read
            });
        if total > 0 {
            out.usage_tokens = Some(total);
        }
    }

    let event_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");

    match event_type {
        "error" => {
            if let Some(msg) = val
                .get("message")
                .or_else(|| val.get("error"))
                .and_then(|v| v.as_str())
            {
                out.error_text = Some(msg.to_string());
            }
        }
        "thinking" | "reasoning" => {
            let text = val
                .get("text")
                .or_else(|| val.get("thinking"))
                .or_else(|| val.get("content"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(t) = text {
                out.thinking_text = Some(t.to_string());
            }
        }
        "assistant" => {
            if let Some(msg) = val.get("message") {
                if let Some(content) = msg.get("content") {
                    if let Some(arr) = content.as_array() {
                        let mut thoughts = Vec::new();
                        for item in arr {
                            let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            if item_type == "thinking" || item_type == "reasoning" {
                                if let Some(t) = item
                                    .get("thinking")
                                    .or_else(|| item.get("text"))
                                    .and_then(|v| v.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                {
                                    thoughts.push(t.to_string());
                                }
                            } else if item_type == "tool_use" {
                                if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                                    let input = item.get("input");
                                    out.tool_activity = Some(format_tool_label(name, input));
                                    if is_subagent_tool_name(name) {
                                        let call_id = item
                                            .get("id")
                                            .and_then(|v| v.as_str())
                                            .unwrap_or("task")
                                            .to_string();
                                        let desc = input
                                            .and_then(|i| i.get("description").or_else(|| i.get("name")))
                                            .and_then(|v| v.as_str())
                                            .unwrap_or("Sub-agent Task")
                                            .to_string();
                                        let prompt = input
                                            .and_then(|i| i.get("prompt").or_else(|| i.get("goal")))
                                            .and_then(|v| v.as_str())
                                            .unwrap_or(&desc)
                                            .to_string();
                                        out.subagent_task = Some(ParsedSubagentTask {
                                            call_id,
                                            name: desc,
                                            goal: prompt,
                                            completed: false,
                                            failed: false,
                                            summary: None,
                                        });
                                    }
                                }
                            }
                        }
                        if !thoughts.is_empty() {
                            out.thinking_text = Some(thoughts.join("\n"));
                        }
                    }
                    out.assistant_text = extract_content_text(content);
                }
            } else if let Some(text) = val
                .get("text")
                .or_else(|| val.get("content"))
                .and_then(extract_content_text)
            {
                out.assistant_text = Some(text);
            }
        }
        "tool_call" | "tool_use" => {
            let subtype = val.get("subtype").and_then(|v| v.as_str()).unwrap_or("");
            let is_completed = subtype.eq_ignore_ascii_case("completed");
            let call_id = val
                .get("call_id")
                .or_else(|| val.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("call")
                .to_string();

            // Cursor CLI wraps tool details under `tool_call: { <toolName>ToolCall: { args, result } }`
            // alongside metadata keys such as `hookAdditionalContexts`.
            if let Some(tc_obj) = val.get("tool_call").and_then(|v| v.as_object()) {
                if let Some((tc_key, tc_val)) = select_cursor_tool_call(tc_obj) {
                    let args = tc_val.get("args");
                    if !is_completed {
                        out.tool_activity = Some(format_tool_label(tc_key, args));
                    }
                    if is_subagent_tool_name(tc_key) {
                        let desc = args
                            .and_then(|a| {
                                a.get("description")
                                    .or_else(|| a.get("name"))
                                    .or_else(|| a.get("subagent_type"))
                            })
                            .and_then(|v| v.as_str())
                            .unwrap_or("Sub-agent Task")
                            .to_string();
                        let prompt = args
                            .and_then(|a| a.get("prompt").or_else(|| a.get("goal")))
                            .and_then(|v| v.as_str())
                            .unwrap_or(&desc)
                            .to_string();
                        let result_obj = tc_val.get("result");
                        let failed = result_obj
                            .and_then(|r| r.get("rejected").or_else(|| r.get("error")))
                            .is_some();
                        let summary = result_obj.and_then(|r| {
                            r.get("success")
                                .and_then(|s| s.get("output").or_else(|| s.get("summary")).or_else(|| s.get("result")))
                                .or_else(|| r.get("error"))
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string())
                        });
                        out.subagent_task = Some(ParsedSubagentTask {
                            call_id,
                            name: desc,
                            goal: prompt,
                            completed: is_completed,
                            failed,
                            summary,
                        });
                    }
                }
            } else if !is_completed {
                let name = val
                    .get("name")
                    .or_else(|| val.get("tool_name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Tool");
                let args = val.get("input").or_else(|| val.get("args"));
                out.tool_activity = Some(format_tool_label(name, args));
                if is_subagent_tool_name(name) {
                    let desc = args
                        .and_then(|a| a.get("description").or_else(|| a.get("name")))
                        .and_then(|v| v.as_str())
                        .unwrap_or("Sub-agent Task")
                        .to_string();
                    let prompt = args
                        .and_then(|a| a.get("prompt").or_else(|| a.get("goal")))
                        .and_then(|v| v.as_str())
                        .unwrap_or(&desc)
                        .to_string();
                    out.subagent_task = Some(ParsedSubagentTask {
                        call_id,
                        name: desc,
                        goal: prompt,
                        completed: false,
                        failed: false,
                        summary: None,
                    });
                }
            }
        }
        "result" => {
            if val.get("is_error").and_then(|v| v.as_bool()) == Some(true) {
                if let Some(res) = val.get("result").and_then(|v| v.as_str()) {
                    out.error_text = Some(res.to_string());
                }
            } else if let Some(res) = val.get("result").and_then(extract_content_text) {
                out.assistant_text = Some(res);
            }
        }
        "item.completed" | "item.created" => {
            if let Some(item) = val.get("item") {
                let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if item_type == "agent_message" || item_type == "message" {
                    out.assistant_text = item
                        .get("text")
                        .or_else(|| item.get("content"))
                        .and_then(extract_content_text);
                } else if item_type == "reasoning" || item_type == "thinking" {
                    out.thinking_text = item
                        .get("text")
                        .or_else(|| item.get("summary"))
                        .and_then(extract_content_text);
                } else if item_type == "command_execution" {
                    if let Some(cmd) = item.get("command").and_then(|v| v.as_str()) {
                        out.tool_activity = Some(format!("Shell: {}", truncate(cmd, 76)));
                    }
                } else if item_type == "file_change" {
                    if let Some(path) = item.get("path").and_then(|v| v.as_str()) {
                        out.tool_activity = Some(format!("Edit: {}", truncate(path, 76)));
                    }
                }
            }
        }
        _ => {}
    }

    out
}

pub(super) fn resolve_runtime_binary_and_args(
    runtime: &AgentRuntime,
    model: Option<&str>,
    custom: Option<&str>,
    sandbox_mode: SandboxMode,
    reasoning_effort: crate::protocol::ReasoningEffort,
) -> (String, Vec<String>) {
    if let Some(c) = custom.filter(|s| !s.trim().is_empty()) {
        let mut parts = c.split_whitespace();
        let prog = parts.next().unwrap_or("").to_string();
        let mut args: Vec<String> = parts.map(String::from).collect();
        if !matches!(runtime, AgentRuntime::Shell | AgentRuntime::Simulated) {
            if let Some(m) = model
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
            {
                if !args.iter().any(|a| a == "--model" || a == "-m") {
                    args.push("--model".into());
                    args.push(m.into());
                }
            }
        }
        return (prog, args);
    }

    if *runtime == AgentRuntime::Shell {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "bash".into());
        let prog = crate::runtimes::find_binary(&shell)
            .map(|p| p.display().to_string())
            .unwrap_or(shell);
        return (prog, vec![]);
    }
    if *runtime == AgentRuntime::Simulated {
        return (String::new(), vec![]);
    }

    let candidates: &[&str] = match runtime {
        AgentRuntime::Antigravity => &["agy"],
        AgentRuntime::CodeBuddy => &["codebuddy", "cbc", "codebuddy-code"],
        AgentRuntime::CursorCli => &["cursor-agent", "agent"],
        AgentRuntime::ClaudeCode => &["claude"],
        AgentRuntime::Codex => &["codex"],
        AgentRuntime::GeminiCli => &["gemini"],
        AgentRuntime::OpenCode => &["opencode"],
        AgentRuntime::Aider => &["aider"],
        AgentRuntime::Shell | AgentRuntime::Simulated => &[],
    };

    let mut prog = candidates.first().copied().unwrap_or("").to_string();
    for bin in candidates {
        if let Some(path) = crate::runtimes::find_binary(bin) {
            prog = path.display().to_string();
            break;
        }
    }

    let mut args = Vec::new();
    // Mirror Orca's YOLO_TUI_AGENT_ARGS permission flags when AutoApprove is enabled
    if sandbox_mode == SandboxMode::AutoApprove {
        match runtime {
            AgentRuntime::ClaudeCode | AgentRuntime::CodeBuddy | AgentRuntime::Antigravity => {
                args.push("--dangerously-skip-permissions".into());
            }
            AgentRuntime::Codex => {
                args.push("--dangerously-bypass-approvals-and-sandbox".into());
            }
            AgentRuntime::CursorCli => {
                args.push("--force".into());
            }
            AgentRuntime::GeminiCli => {
                args.push("--yolo".into());
            }
            AgentRuntime::Aider => {
                args.push("--yes-always".into());
            }
            AgentRuntime::OpenCode | AgentRuntime::Shell | AgentRuntime::Simulated => {}
        }
    }

    if let Some(m) = model
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
    {
        args.push("--model".into());
        args.push(m.into());
    }

    append_reasoning_effort_args(runtime, reasoning_effort, &mut args);

    (prog, args)
}

#[allow(dead_code)]
pub(super) fn resolve_runtime_command(
    runtime: &AgentRuntime,
    model: Option<&str>,
    custom: Option<&str>,
) -> String {
    let (prog, args) = resolve_runtime_binary_and_args(
        runtime,
        model,
        custom,
        SandboxMode::AutoApprove,
        crate::protocol::ReasoningEffort::Auto,
    );
    if args.is_empty() {
        prog
    } else {
        format!("{prog} {}", args.join(" "))
    }
}

pub(super) fn truncate(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

pub(super) fn strip_ansi_basic(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if matches!(chars.peek(), Some('[')) {
                chars.next();
                for next in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
            }
        } else if !c.is_control() || c == '\n' {
            out.push(c);
        }
    }
    out
}

/// Strips trailing follow-up / retry suffixes (`-fresh`, `-retry`, `-followup`, `-follow-up`,
/// `-<digits>`) and ellipsis (`…`, `...`) from a Bot name stem.
pub fn strip_follow_up_suffixes(name: &str) -> &str {
    let mut s = name.trim();
    loop {
        let trimmed = s
            .trim_end_matches('…')
            .trim_end_matches("...")
            .trim();
        if trimmed.len() != s.len() {
            s = trimmed;
            continue;
        }
        if let Some(idx) = s.rfind('-') {
            let suffix = &s[idx + 1..];
            let lower = suffix.to_ascii_lowercase();
            let is_numeric = !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit());
            if is_numeric
                || matches!(lower.as_str(), "fresh" | "retry" | "followup" | "up")
            {
                if lower == "up" {
                    let prefix = &s[..idx];
                    if prefix.to_ascii_lowercase().ends_with("-follow") {
                        s = &prefix[..prefix.len() - "-follow".len()];
                        continue;
                    }
                } else {
                    s = &s[..idx];
                    continue;
                }
            }
        }
        break;
    }
    s.trim()
}

/// Returns true when `name` looks like an auto-generated hex / UUID / truncated-hex identifier
/// (including 6+ hex chars such as 7-char `b3209c1-fresh-2` or `6a27b0e…-fresh`, solving Row 46).
pub fn is_auto_generated_bot_name(name: &str) -> bool {
    let mut stem = strip_follow_up_suffixes(name);
    for prefix in ["bot-", "worker-", "task-"] {
        if stem.len() > prefix.len()
            && stem
                .get(..prefix.len())
                .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
        {
            stem = &stem[prefix.len()..];
            break;
        }
    }
    stem = stem.trim_end_matches('…').trim_end_matches("...").trim();
    if stem.is_empty() {
        return true;
    }
    let hex_count = stem.chars().filter(|c| c.is_ascii_hexdigit()).count();
    let all_hex_or_dash = stem.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    all_hex_or_dash && hex_count >= 6
}

pub(super) fn derive_readable_name_from_goal(goal: &str) -> String {
    let first_line = goal
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .trim_start_matches(['#', '-', '*', '>', '`', ' '])
        .trim();
    if first_line.is_empty() {
        return "Follow-up Bot".to_string();
    }
    truncate(first_line, 36)
}

/// Computes a human-readable follow-up Bot name, never inheriting hex/ellipsis auto-IDs.
#[allow(dead_code)]
pub fn follow_up_bot_name(previous_name: &str, goal: &str) -> String {
    if is_auto_generated_bot_name(previous_name) {
        return derive_readable_name_from_goal(goal);
    }
    let base = strip_follow_up_suffixes(previous_name);
    if base.is_empty() {
        derive_readable_name_from_goal(goal)
    } else {
        format!("{base}-fresh")
    }
}

pub(super) fn normalize_requested_bot_name(raw_name: &str, goal: &str) -> String {
    if is_auto_generated_bot_name(raw_name) && !goal.trim().is_empty() {
        derive_readable_name_from_goal(goal)
    } else {
        raw_name.trim().to_string()
    }
}

