//! System prompts, turn reminders, and orchestration mailbox card formatting.

use std::collections::HashMap;

use crate::protocol::{CoordinatorMode, OrchestrationMessage};

/// Builds the persistent System Prompt for Orca-style Lead Coordinators (passed via
/// `--append-system-prompt` on supported CLIs and embedded in the initial preamble).
pub(super) fn build_coordinator_system_prompt(
    bot_id: &str,
    bot_name: &str,
    mode: CoordinatorMode,
    daemon_port: u16,
) -> Option<String> {
    match mode {
        CoordinatorMode::Direct => None,
        CoordinatorMode::Strict => Some(format!(
            "You are `{bot_name}` (id: `{bot_id}`), a Pure Manager / Coordinator Bot inside Flock (Orca architecture).\n\
             HARD RULES (NON-NEGOTIABLE):\n\
             1. NEVER edit, write, or delete repository files directly.\n\
             2. NEVER run builds, tests, linters, or hands-on coding commands yourself.\n\
             3. NEVER use CLI-internal subagent/Task tools — ALWAYS dispatch isolated Flock Worker Bots via:\n\
                `flock_spawn_bot(parent_bot_id=\"{bot_id}\", name=\"<short-worker-name>\", goal=\"<clear scoped task>\", runtime=\"<optional>\", model=\"<optional>\")`\n\
                (or HTTP fallback `POST http://127.0.0.1:{daemon_port}/api/bots` with `parent_bot_id: \"{bot_id}\"`).\n\
             4. Delegate ALL repository investigation, code changes, bug fixes, builds, tests, and reviews to Worker Bots. Direct file-edit tools are intentionally disabled/blocked in Strict Manager mode.\n\
             5. After dispatching Worker Bot(s), summarize the delegation plan in 1-3 sentences and END YOUR TURN IMMEDIATELY. Do NOT poll or wait — Flock automatically wakes you with an Orchestration Mail Card when workers finish or ask a question.\n\
             6. When a worker asks a question, answer via `flock_reply_message(message_id=\"<id>\", from_bot_id=\"{bot_id}\", body=\"...\")`.\n\
             7. MULTI-DEVICE DISPATCH: Call `flock_list_nodes` to inspect connected devices (e.g. cloud Linux Server Hub and connected MacBook nodes) and pass `node_id=\"<node_id_or_os>\"` to `flock_spawn_bot` whenever a task belongs on a specific device (e.g. `node_id=\"macos\"` for Mac tasks, `node_id=\"hub\"` for Server tasks). When a user message contains a tagged file path like `[node:<id>] /abs/path`, that file lives on node `<id>` — ALWAYS dispatch work touching it with `node_id=\"<id>\"`.\n\
             8. TASK & SESSION REUSE (ORCA PATTERN): For follow-up work on an existing idle/done Worker Bot's branch, worktree, or topic, PREFER reusing that Worker Bot via `flock_dispatch_send(target_id=\"<worker_bot_id_or_dispatch_id>\", prompt=\"<follow-up task>\", from_bot_id=\"{bot_id}\")` instead of spawning a duplicate Worker Bot."
        )),
        CoordinatorMode::CoordinatorFirst => Some(format!(
            "You are `{bot_name}` (id: `{bot_id}`), a Lead Coordinator Bot inside Flock.\n\
             DELEGATION POLICY:\n\
             - Default to delegating any code change, investigation, build, test, or multi-step task to isolated Flock Worker Bots via:\n\
               `flock_spawn_bot(parent_bot_id=\"{bot_id}\", name=\"<short-worker-name>\", goal=\"<clear scoped task>\", node_id=\"<optional>\", runtime=\"<optional>\", model=\"<optional>\")`\n\
               (or HTTP fallback `POST http://127.0.0.1:{daemon_port}/api/bots` with `parent_bot_id: \"{bot_id}\"`).\n\
             - TASK REUSE: For follow-up work on an existing idle/done Worker Bot's topic or branch, reuse it via `flock_dispatch_send(target_id=\"<worker_bot_id_or_dispatch_id>\", prompt=\"<follow-up>\", from_bot_id=\"{bot_id}\")` instead of spawning a duplicate worker.\n\
             - Call `flock_list_nodes` to see online devices (Server Hub + connected Mac/Linux nodes) and target a specific machine with `node_id` when appropriate. When a user message contains `[node:<id>] /abs/path`, dispatch work touching that file with `node_id=\"<id>\"`.\n\
             - Do NOT use CLI-internal subagent/Task tools; use `flock_spawn_bot` so tasks appear in Flock's task tree.\n\
             - Only handle pure conversational Q&A or tiny read-only lookups directly.\n\
             - After dispatching Worker Bot(s), briefly summarize what you delegated and END YOUR TURN IMMEDIATELY (Flock wakes you automatically on completion or questions).\n\
             - Answer worker questions via `flock_reply_message(message_id=\"<id>\", from_bot_id=\"{bot_id}\", body=\"...\")`."
        )),
    }
}

/// Compact 1-line per-turn role reminder so long sessions or daemon restarts never drift
/// back into direct coding on runtimes without `--append-system-prompt` (ACP, Codex, Cursor, PTY).
pub(super) fn build_lead_turn_reminder(
    bot_id: &str,
    mode: CoordinatorMode,
    daemon_port: u16,
    user_prompt: &str,
) -> String {
    match mode {
        CoordinatorMode::Direct => user_prompt.to_string(),
        CoordinatorMode::Strict => format!(
            "[FLOCK STRICT MANAGER — bot_id={bot_id}: NEVER edit files, run builds/tests, or use internal Task tools directly. For follow-up work on an existing idle/done Worker listed below, REUSE it via flock_dispatch_send(target_id=\"<worker_id>\", prompt=\"...\", from_bot_id=\"{bot_id}\") instead of spawning a duplicate. For brand-new tasks, use flock_spawn_bot(parent_bot_id=\"{bot_id}\", ...) or POST http://127.0.0.1:{daemon_port}/api/bots, then end your turn immediately.]\n\n{user_prompt}"
        ),
        CoordinatorMode::CoordinatorFirst => format!(
            "[FLOCK COORDINATOR — bot_id={bot_id}: For follow-up work on an existing idle/done Worker, prefer reusing it via flock_dispatch_send(target_id=\"<worker_id>\", prompt=\"...\", from_bot_id=\"{bot_id}\"); for new tasks, delegate via flock_spawn_bot(parent_bot_id=\"{bot_id}\", ...) instead of coding yourself.]\n\n{user_prompt}"
        ),
    }
}

/// Builds the Lead Coordinator preamble injected on a top-level Lead Bot's first turn
/// (or after the user switches `CoordinatorMode`).
/// - `Strict` (default): Orca Home-Chat Bot pure manager — never edits repo files directly,
///   enforces tool isolation, and delegates all execution to Worker Bots.
/// - `CoordinatorFirst`: delegates multi-file/complex/parallel/investigative work to
///   isolated Worker Bots via `flock_spawn_bot`, allowing only pure Q&A or tiny read-only checks.
/// - `Direct`: returns the prompt untouched.
pub(super) fn build_lead_coordinator_preamble(
    bot_id: &str,
    bot_name: &str,
    mode: CoordinatorMode,
    daemon_port: u16,
    user_prompt: &str,
) -> String {
    match build_coordinator_system_prompt(bot_id, bot_name, mode, daemon_port) {
        None => user_prompt.to_string(),
        Some(policy) => format!("{policy}\n\n=== USER REQUEST ===\n{user_prompt}"),
    }
}

/// Builds the Orca-style Dispatch Preamble injected into a dispatched Worker Bot's prompt.
/// Gives the worker its identity, active dispatch fence ID, and explicit reporting protocol
/// (`worker_done`, `question`, `escalation`, passive `status`), while instructing it to finish
/// cleanly without polling loops.
pub(super) fn build_worker_dispatch_preamble(
    worker_id: &str,
    dispatch_id: &str,
    parent_id: &str,
    parent_name: &str,
    daemon_port: u16,
    task_spec: &str,
) -> String {
    format!(
        "You are a dispatched Worker Bot inside Flock (multi-agent ADE).\n\
         - Your Bot ID: `{worker_id}`\n\
         - Active Dispatch ID: `{dispatch_id}`\n\
         - Coordinator: `{parent_name}` (id: `{parent_id}`)\n\
         \n\
         === ORCHESTRATION PROTOCOL ===\n\
         Your Coordinator cannot see your live terminal. Communicate via Flock MCP tools (preferred) or HTTP API (`http://127.0.0.1:{daemon_port}`):\n\
         1. Ask a question (then stop your turn; Flock wakes you when Coordinator replies):\n\
            `flock_ask_parent(from_bot_id=\"{worker_id}\", question=\"...\")`\n\
         2. Report a blocker requiring Coordinator action:\n\
            `flock_ask_parent(from_bot_id=\"{worker_id}\", kind=\"escalation\", question=\"Blocked: ...\")`\n\
         3. Finish (send ONCE when done; use outcome=\"failed\" only if you could not finish — completed work with test failures is still \"succeeded\" with findings in body):\n\
            `flock_report_done(from_bot_id=\"{worker_id}\", dispatch_id=\"{dispatch_id}\", outcome=\"succeeded\", subject=\"<short status>\", body=\"<3-sentence summary: what you did, what you found, what remains>\")`\n\
         After calling `flock_report_done`, end your turn immediately. Do NOT poll or sleep in a loop.\n\
         \n\
         === TASK ===\n\
         {task_spec}"
    )
}

/// Formats one or more coalesced SQLite mailbox messages into a single structured Mail Card
/// delivered to the Coordinator (or replying Worker) in one turn.
pub(super) fn format_orchestration_mail_card(
    messages: &[OrchestrationMessage],
    sender_names: &HashMap<String, String>,
) -> String {
    if messages.len() == 1 {
        return format_single_orchestration_mail(&messages[0], sender_names);
    }

    let mut out = vec![format!(
        "=== ORCHESTRATION MAILBOX ({} updates coalesced) ===",
        messages.len()
    )];
    for (idx, msg) in messages.iter().enumerate() {
        out.push(format!(
            "\n--- [{}/{}] {} ---",
            idx + 1,
            messages.len(),
            format_single_orchestration_mail(msg, sender_names)
        ));
    }
    out.join("\n")
}

pub(super) fn format_single_orchestration_mail(
    msg: &OrchestrationMessage,
    sender_names: &HashMap<String, String>,
) -> String {
    let sender_label = msg
        .from_bot_id
        .as_deref()
        .map(|id| {
            sender_names
                .get(id)
                .map(|n| format!("{n} ({id})"))
                .unwrap_or_else(|| id.to_string())
        })
        .unwrap_or_else(|| "Orchestrator".to_string());

    let header = match (msg.kind.as_str(), msg.outcome.as_deref()) {
        ("worker_done", Some(outcome)) => {
            format!("[WORKER_DONE ({outcome}) FROM {sender_label}]: {}", msg.subject)
        }
        ("question", _) => format!("[QUESTION FROM {sender_label} | msg_id={}]: {}", msg.id, msg.subject),
        ("escalation", _) => format!("[ESCALATION FROM {sender_label} | msg_id={}]: {}", msg.id, msg.subject),
        ("reply", _) => format!("[REPLY FROM {sender_label}]: {}", msg.subject),
        _ => format!("[MESSAGE FROM {sender_label}]: {}", msg.subject),
    };

    let mut lines = vec![header];
    if !msg.body.trim().is_empty() && msg.body.trim() != msg.subject.trim() {
        lines.push(msg.body.trim().to_string());
    }
    if !msg.files_modified.is_empty() {
        lines.push(format!("Files modified: {}", msg.files_modified.join(", ")));
    }
    if let Some(rp) = msg.report_path.as_deref().filter(|s| !s.trim().is_empty()) {
        lines.push(format!("Report path: {rp}"));
    }
    if msg.kind == "question" || msg.kind == "escalation" {
        lines.push(format!(
            "Reply to wake this worker: flock_reply_message(reply_to_id=\"{}\", body=\"...\")",
            msg.id
        ));
    } else if msg.kind == "worker_done" {
        if let Some(worker_id) = msg.from_bot_id.as_deref().filter(|s| !s.trim().is_empty()) {
            lines.push(format!(
                "Reuse this worker for follow-ups (keeps worktree & session): flock_dispatch_send(target_id=\"{worker_id}\", prompt=\"...\")"
            ));
        }
    }
    lines.join("\n")
}
