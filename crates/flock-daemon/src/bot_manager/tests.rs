use super::*;


#[tokio::test]
async fn enforces_max_concurrency_and_wakes_queued_dependency_with_handoff() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let mgr = BotManager::with_max_concurrency(store, 17420, 1);

    let bot_a = mgr
        .create_bot(CreateBotRequest {
            name: Some("Backend-Bot".into()),
            goal: "Build REST API".into(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some("/tmp".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();
    assert_eq!(bot_a.status, BotStatus::Thinking);

    // Second bot depends on bot_a AND exceeds max_concurrency=1 -> must start Queued
    let bot_b = mgr
        .create_bot(CreateBotRequest {
            name: Some("Frontend-Bot".into()),
            goal: "Wire UI to REST API".into(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(bot_a.id.clone()),
            depends_on: vec![bot_a.id.clone()],
            repo_path: Some("/tmp".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();
    assert_eq!(bot_b.status, BotStatus::Queued);

    // Wait for bot_a to complete (~1.2s) and automatically wake bot_b with handoff context
    tokio::time::sleep(std::time::Duration::from_millis(1600)).await;
    let a_after = mgr.get_bot(&bot_a.id).await.unwrap();
    let b_after = mgr.get_bot(&bot_b.id).await.unwrap();
    assert_eq!(a_after.status, BotStatus::Done);
    assert_ne!(b_after.status, BotStatus::Queued);
    assert!(
        b_after.steps.iter().any(|s| s.kind == "handoff" && s.text.contains("Backend-Bot")),
        "Expected upstream handoff context in Frontend-Bot steps"
    );

    // Bot-to-Bot direct message (parks if Bot-B is busy, then delivers when settled)
    mgr.message_bot(Some(&bot_a.id), &bot_b.id, "Endpoint ready at /api/v1".into())
        .await
        .unwrap();
    let mut delivered = false;
    for _ in 0..80 {
        let b_msg = mgr.get_bot(&bot_b.id).await.unwrap();
        if b_msg.steps.iter().any(|s| {
            s.kind == "handoff"
                && s.text.contains("Backend-Bot")
                && s.text.contains("Endpoint ready at /api/v1")
        }) {
            delivered = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    assert!(
        delivered,
        "Expected Frontend-Bot to receive Backend-Bot direct handoff mail"
    );
}

#[tokio::test]
async fn rejects_missing_or_blank_bot_name() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let mgr = BotManager::new(store, 17420);

    let err_none = mgr
        .create_bot(CreateBotRequest {
            name: None,
            goal: "Do work".into(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some("/tmp".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap_err();
    assert_eq!(err_none, "Bot name is required");

    let err_blank = mgr
        .create_bot(CreateBotRequest {
            name: Some("   ".into()),
            goal: "Do work".into(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some("/tmp".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap_err();
    assert_eq!(err_blank, "Bot name is required");
}

#[tokio::test]
async fn creates_idle_bot_when_goal_is_empty() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let mgr = BotManager::new(store, 17420);

    let bot = mgr
        .create_bot(CreateBotRequest {
            name: Some("checkout-ui".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some("/tmp".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();
    assert_eq!(bot.name, "checkout-ui");
    assert_eq!(bot.status, BotStatus::Idle);
    assert!(bot.steps.is_empty());

    let updated = mgr
        .update_bot_model(&bot.id, Some("claude-opus-4-6".into()))
        .await
        .unwrap();
    assert_eq!(updated.model.as_deref(), Some("claude-opus-4-6"));
}

#[test]
fn resolve_runtime_command_appends_model_flag() {
    let cmd = resolve_runtime_command(
        &AgentRuntime::ClaudeCode,
        Some("claude-sonnet-4-6"),
        None,
    );
    assert!(cmd.ends_with("--model claude-sonnet-4-6"), "got: {cmd}");

    // "default" omits --model
    let cmd_default =
        resolve_runtime_command(&AgentRuntime::Codex, Some("default"), None);
    assert!(!cmd_default.contains("--model"), "got: {cmd_default}");

    // Shell runtime never appends --model
    let cmd_shell =
        resolve_runtime_command(&AgentRuntime::Shell, Some("gpt-5"), None);
    assert!(!cmd_shell.contains("--model"), "got: {cmd_shell}");
}

#[tokio::test]
async fn worker_completion_automatically_reports_result_to_parent_bot() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let mgr = BotManager::new(store, 17420);

    let lead = mgr
        .create_bot(CreateBotRequest {
            name: Some("lead-architect".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: Some("claude-opus-4-6".into()),
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some("/tmp".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let worker = mgr
        .create_bot(CreateBotRequest {
            name: Some("worker-tests".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: Some("gpt-5.2-codex".into()),
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(lead.id.clone()),
            depends_on: vec![],
            repo_path: Some("/tmp".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    mgr.push_step(
        &worker.id,
        "bot",
        "Added 12 unit tests covering OAuth refresh flow.".into(),
        Some(BotStatus::Done),
        Some("All 12 tests passing".into()),
    )
    .await;

    // Wait briefly for the spawned get_diff + notify_parent_on_done task
    let mut handoff_found = false;
    for _ in 0..30 {
        if let Some(parent_state) = mgr.get_bot(&lead.id).await {
            if let Some(step) = parent_state
                .steps
                .iter()
                .find(|s| s.kind == "handoff" && s.text.contains("worker-tests"))
            {
                assert!(step.text.contains("[WORKER_DONE (succeeded) FROM worker-tests"));
                assert!(step.text.contains("gpt-5.2-codex"));
                assert!(step.text.contains("All 12 tests passing"));
                assert!(step.text.contains("flock_get_bot_diff"));
                handoff_found = true;
                break;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert!(
        handoff_found,
        "Expected parent Lead Bot to receive automatic handoff report from finished Worker Bot"
    );
}

#[tokio::test]
async fn rewind_to_checkpoint_restores_worktree_and_truncates_steps() {
    let tmp = std::env::temp_dir().join(format!("flock-rewind-mgr-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(&tmp)
        .args(["init", "-b", "main"])
        .status()
        .unwrap()
        .success());
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(&tmp)
        .args(["config", "user.email", "test@flock.dev"])
        .status()
        .unwrap()
        .success());
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(&tmp)
        .args(["config", "user.name", "Flock Test"])
        .status()
        .unwrap()
        .success());
    std::fs::write(tmp.join("index.ts"), "export const v = 1;\n").unwrap();
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(&tmp)
        .args(["add", "."])
        .status()
        .unwrap()
        .success());
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(&tmp)
        .args(["commit", "-m", "init"])
        .status()
        .unwrap()
        .success());

    let store = Arc::new(Storage::open_in_memory().unwrap());
    let mgr = BotManager::new(store, 17420);

    let bot = mgr
        .create_bot(CreateBotRequest {
            name: Some("rewind-bot".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some(tmp.to_string_lossy().to_string()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let workdir = PathBuf::from(&bot.workdir);
    mgr.send_message(&bot.id, "Refactor index.ts".into())
        .await
        .unwrap();

    let after_msg = mgr.get_bot(&bot.id).await.unwrap();
    assert_eq!(after_msg.checkpoints.len(), 1);
    let ckpt_id = after_msg.checkpoints[0].id.clone();

    // Simulate agent editing index.ts and creating an extra file
    std::fs::write(workdir.join("index.ts"), "export const v = 999;\n").unwrap();
    std::fs::write(workdir.join("temp.ts"), "bad\n").unwrap();

    let rewound = mgr.rewind_to_checkpoint(&bot.id, &ckpt_id).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(workdir.join("index.ts")).unwrap(),
        "export const v = 1;\n"
    );
    assert!(!workdir.join("temp.ts").exists());
    assert!(rewound.checkpoints.is_empty());
    assert!(rewound
        .steps
        .iter()
        .any(|s| s.kind == "system" && s.text.contains("Rewound workspace")));

    let _ = mgr.remove_bot(&bot.id).await;
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn structured_cli_invocation_and_stream_json_parsing() {
    let (_, args_t1) = build_structured_cli_invocation(
        &AgentRuntime::CursorCli,
        Some("claude-4.6-sonnet"),
        None,
        SandboxMode::Standard,
        crate::protocol::ReasoningEffort::Auto,
        CoordinatorMode::Direct,
        None,
        None,
        &[],
        "Explain main.rs",
    );
    assert!(args_t1.contains(&"-p".to_string()));
    assert!(args_t1.contains(&"stream-json".to_string()));
    assert!(args_t1.contains(&"--model".to_string()));
    assert!(args_t1.contains(&"claude-4.6-sonnet".to_string()));
    assert!(!args_t1.contains(&"--resume".to_string()));
    assert!(!args_t1.contains(&"--force".to_string()));

    let (_, args_t2) = build_structured_cli_invocation(
        &AgentRuntime::CursorCli,
        None,
        Some("sess-abc-123"),
        SandboxMode::AutoApprove,
        crate::protocol::ReasoningEffort::High,
        CoordinatorMode::Direct,
        None,
        None,
        &[],
        "Now add unit tests",
    );
    assert!(args_t2.contains(&"--resume".to_string()));
    assert!(args_t2.contains(&"sess-abc-123".to_string()));
    assert!(args_t2.contains(&"--force".to_string()));
    assert!(!args_t2.contains(&"--effort".to_string()));

    // Claude Code in Strict Manager mode receives --mcp-config + --effort + --append-system-prompt + --disallowedTools
    let sample_mcp = vec![crate::extensions::builtin_flock_mcp(17420)];
    let (_, claude_args) = build_structured_cli_invocation(
        &AgentRuntime::ClaudeCode,
        None,
        None,
        SandboxMode::AutoApprove,
        crate::protocol::ReasoningEffort::High,
        CoordinatorMode::Strict,
        Some("Pure Manager System Prompt"),
        Some("/tmp/wt/.flock/mcp.json"),
        &sample_mcp,
        "Audit repo",
    );
    assert!(claude_args.contains(&"--mcp-config".to_string()));
    assert!(claude_args.contains(&"/tmp/wt/.flock/mcp.json".to_string()));
    assert!(claude_args.contains(&"--effort".to_string()));
    assert!(claude_args.contains(&"high".to_string()));
    assert!(claude_args.contains(&"--append-system-prompt".to_string()));
    assert!(claude_args.contains(&"Pure Manager System Prompt".to_string()));
    assert!(claude_args.contains(&"--disallowedTools".to_string()));
    assert!(claude_args.contains(&"Edit,Write,MultiEdit,NotebookEdit,Task,Agent".to_string()));

    // Codex in Strict Manager mode uses --sandbox read-only + flock-core MCP (no full bypass)
    let (_, codex_args) = build_structured_cli_invocation(
        &AgentRuntime::Codex,
        None,
        None,
        SandboxMode::AutoApprove,
        crate::protocol::ReasoningEffort::Max,
        CoordinatorMode::Strict,
        None,
        None,
        &sample_mcp,
        "Audit repo",
    );
    assert!(codex_args
        .iter()
        .any(|a| a.contains("mcp_servers.flock-core.url=\"http://127.0.0.1:17420/mcp\"")));
    assert!(codex_args
        .iter()
        .any(|a| a == "model_reasoning_effort=\"xhigh\""));
    assert!(codex_args.contains(&"--sandbox".to_string()));
    assert!(codex_args.contains(&"read-only".to_string()));
    assert!(!codex_args.contains(&"--dangerously-bypass-approvals-and-sandbox".to_string()));

    let parsed = parse_structured_cli_line(
        r#"{"type":"assistant","session_id":"sess-abc-123","message":{"content":[{"type":"text","text":"Hello from Cursor CLI"}]}}"#,
    );
    assert_eq!(parsed.session_id.as_deref(), Some("sess-abc-123"));
    assert_eq!(
        parsed.assistant_text.as_deref(),
        Some("Hello from Cursor CLI")
    );

    let parsed_codex = parse_structured_cli_line(
        r#"{"type":"item.completed","thread_id":"th-99","item":{"type":"agent_message","text":"Done!"}}"#,
    );
    assert_eq!(parsed_codex.session_id.as_deref(), Some("th-99"));
    assert_eq!(parsed_codex.assistant_text.as_deref(), Some("Done!"));

    let parsed_think = parse_structured_cli_line(
        r#"{"type":"thinking","text":"Inspecting project files first"}"#,
    );
    assert_eq!(
        parsed_think.thinking_text.as_deref(),
        Some("Inspecting project files first")
    );

    let parsed_shell = parse_structured_cli_line(
        r#"{"type":"tool_call","subtype":"started","call_id":"c1","tool_call":{"shellToolCall":{"args":{"command":"cargo test"}}}}"#,
    );
    assert_eq!(
        parsed_shell.tool_activity.as_deref(),
        Some("Shell: cargo test")
    );

    let parsed_subagent = parse_structured_cli_line(
        r#"{"type":"tool_call","subtype":"started","call_id":"t1","tool_call":{"hookAdditionalContexts":[{"source":"hook"}],"taskToolCall":{"args":{"description":"Check env","prompt":"Inspect node & npm"}}}}"#,
    );
    assert_eq!(
        parsed_subagent.tool_activity.as_deref(),
        Some("Task: Check env")
    );
    let sub = parsed_subagent.subagent_task.expect("expected subagent task");
    assert_eq!(sub.name, "Check env");
    assert!(!sub.completed);

    assert!(supports_structured_headless(&AgentRuntime::CodeBuddy, None));
    let (_, cb_args) = build_structured_cli_invocation(
        &AgentRuntime::CodeBuddy,
        Some("deepseek-v4-pro"),
        Some("cb-sess-9"),
        SandboxMode::AutoApprove,
        crate::protocol::ReasoningEffort::Auto,
        CoordinatorMode::Strict,
        Some("CodeBuddy Manager Prompt"),
        Some("/tmp/wt/.flock/mcp.json"),
        &sample_mcp,
        "Audit repo",
    );
    assert!(cb_args.contains(&"--mcp-config".to_string()));
    assert!(cb_args.contains(&"--disallowedTools".to_string()));
    assert!(cb_args.contains(&"--append-system-prompt".to_string()));
    assert!(cb_args.contains(&"-p".to_string()));
    assert!(cb_args.contains(&"stream-json".to_string()));
    assert!(cb_args.contains(&"--dangerously-skip-permissions".to_string()));
    assert!(cb_args.contains(&"--model".to_string()));
    assert!(cb_args.contains(&"deepseek-v4-pro".to_string()));
    assert!(cb_args.contains(&"--resume".to_string()));
    assert!(cb_args.contains(&"cb-sess-9".to_string()));
}

#[tokio::test]
async fn orchestration_worker_done_fences_duplicates_and_coalesces_busy_parent_burst() {
    let storage = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::with_max_concurrency(storage, 17420, 4);

    let lead = manager
        .create_bot(CreateBotRequest {
            name: Some("Lead-Coordinator".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let worker_a = manager
        .create_bot(CreateBotRequest {
            name: Some("Worker-API".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(lead.id.clone()),
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let worker_b = manager
        .create_bot(CreateBotRequest {
            name: Some("Worker-UI".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(lead.id.clone()),
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    // Mark Lead as busy so incoming worker_done reports park in SQLite
    {
        let mut map = manager.bots.write().await;
        map.get_mut(&lead.id).unwrap().state.status = BotStatus::Coding;
    }

    // Worker A reports explicit worker_done (omitting to_bot_id -> defaults to parent Lead)
    let msg_a = manager
        .send_orchestration_message(OrchestrationSendRequest {
            to_bot_id: None,
            from_bot_id: Some(worker_a.id.clone()),
            kind: Some("worker_done".into()),
            outcome: Some("succeeded".into()),
            subject: Some("API endpoints implemented".into()),
            body: "Added /api/health and unit tests. All green.".into(),
            dispatch_id: None,
            reply_to_id: None,
            files_modified: vec!["src/api.rs".into()],
            report_path: None,
        })
        .await
        .unwrap();
    assert_eq!(msg_a.to_bot_id, lead.id);
    assert_eq!(msg_a.status, "pending");

    // Duplicate worker_done for same active dispatch must be fenced
    let dup = manager
        .send_orchestration_message(OrchestrationSendRequest {
            to_bot_id: None,
            from_bot_id: Some(worker_a.id.clone()),
            kind: Some("worker_done".into()),
            outcome: Some("succeeded".into()),
            subject: Some("Duplicate".into()),
            body: "Should be rejected".into(),
            dispatch_id: None,
            reply_to_id: None,
            files_modified: vec![],
            report_path: None,
        })
        .await;
    assert!(dup.is_err(), "Expected duplicate worker_done to be fenced");

    // Worker B settles with a failure fallback -> parks alongside Worker A in Lead's inbox
    manager
        .settle_worker_turn_end(&worker_b.id, false, Some("tsc failed".into()))
        .await;

    let pending = manager.list_inbox(&lead.id, true, 20).await.unwrap();
    assert_eq!(pending.len(), 2, "Both reports should park while Lead is busy");

    // Lead settles -> drains both pending messages in ONE coalesced Mail Card
    {
        let mut map = manager.bots.write().await;
        map.get_mut(&lead.id).unwrap().state.status = BotStatus::Done;
    }
    manager.drain_mailbox_if_settled(&lead.id).await;

    let remaining = manager.list_inbox(&lead.id, true, 20).await.unwrap();
    assert!(remaining.is_empty(), "Pending inbox should be drained");

    let lead_after = manager.get_bot(&lead.id).await.unwrap();
    let handoff_steps: Vec<_> = lead_after
        .steps
        .iter()
        .filter(|s| s.kind == "handoff")
        .collect();
    assert_eq!(
        handoff_steps.len(),
        1,
        "Burst of 2 worker reports must coalesce into 1 coordinator wake card"
    );
    assert!(handoff_steps[0].text.contains("2 updates coalesced"));
    assert!(handoff_steps[0].text.contains("API endpoints implemented"));
    assert!(handoff_steps[0].text.contains("WORKER_DONE (failed)"));
}

#[tokio::test]
async fn orchestration_question_and_reply_wakes_worker() {
    let storage = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::with_max_concurrency(storage, 17420, 4);

    let lead = manager
        .create_bot(CreateBotRequest {
            name: Some("Lead-Bot".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let worker = manager
        .create_bot(CreateBotRequest {
            name: Some("Worker-DB".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(lead.id.clone()),
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    // Worker asks parent a question
    let q = manager
        .send_orchestration_message(OrchestrationSendRequest {
            to_bot_id: None,
            from_bot_id: Some(worker.id.clone()),
            kind: Some("question".into()),
            outcome: None,
            subject: Some("Migration strategy".into()),
            body: "Should we add an index on created_at?".into(),
            dispatch_id: None,
            reply_to_id: None,
            files_modified: vec![],
            report_path: None,
        })
        .await
        .unwrap();

    // Parent replies by message ID -> automatically routes back to Worker
    let reply = manager
        .reply_orchestration_message(OrchestrationReplyRequest {
            reply_to_id: q.id.clone(),
            from_bot_id: Some(lead.id.clone()),
            body: "Yes, add a composite index on (to_bot_id, status, created_at).".into(),
        })
        .await
        .unwrap();
    assert_eq!(reply.to_bot_id, worker.id);
    assert_eq!(reply.kind, "reply");
    assert_eq!(reply.reply_to_id.as_deref(), Some(q.id.as_str()));

    // Wait for burst-coalesce wake timer (120ms) to deliver reply to Worker
    tokio::time::sleep(std::time::Duration::from_millis(260)).await;
    let worker_after = manager.get_bot(&worker.id).await.unwrap();
    assert!(
        worker_after
            .steps
            .iter()
            .any(|s| s.kind == "handoff" && s.text.contains("composite index")),
        "Expected worker to receive coordinator reply wake card"
    );
}

#[tokio::test]
async fn queue_steer_streaming_draft_and_compact_lifecycle() {
    let storage = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::with_max_concurrency(storage, 17420, 4);

    let bot = manager
        .create_bot(CreateBotRequest {
            name: Some("Coder".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: Some("claude-sonnet-4-6".into()),
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();
    assert_eq!(bot.context_window, 200_000);

    // Simulate active turn + live streaming draft + token usage
    {
        let mut map = manager.bots.write().await;
        map.get_mut(&bot.id).unwrap().state.status = BotStatus::Coding;
    }
    manager
        .update_stream_draft(
            &bot.id,
            Some("Inspecting auth middleware…".into()),
            Some("Here is the fix:".into()),
            Some(24_500),
        )
        .await;

    let snap = manager.get_bot(&bot.id).await.unwrap();
    assert_eq!(
        snap.streaming_thought.as_deref(),
        Some("Inspecting auth middleware…")
    );
    assert_eq!(snap.streaming_reply.as_deref(), Some("Here is the fix:"));
    assert_eq!(snap.context_tokens, 24_500);

    // Sending while active queues FIFO instead of competing
    manager
        .send_message(&bot.id, "Follow-up task 1".into())
        .await
        .unwrap();
    manager
        .send_message(&bot.id, "Follow-up task 2".into())
        .await
        .unwrap();
    let queued = manager.get_bot(&bot.id).await.unwrap();
    let queued_texts: Vec<&str> = queued.queued_prompts.iter().map(|q| q.text.as_str()).collect();
    assert_eq!(queued_texts, vec!["Follow-up task 1", "Follow-up task 2"]);

    // Edit first queued item in-place
    let first_id = queued.queued_prompts[0].id.clone();
    let second_id = queued.queued_prompts[1].id.clone();
    let edited = manager
        .update_queued_prompt(&bot.id, &first_id, "Follow-up task 1 (edited)".into())
        .await
        .unwrap();
    assert_eq!(edited.queued_prompts[0].text, "Follow-up task 1 (edited)");

    // Remove second queued item individually
    let after_rm = manager
        .remove_queued_prompt(&bot.id, &second_id)
        .await
        .unwrap();
    assert_eq!(after_rm.queued_prompts.len(), 1);

    // Send remaining queued item immediately (interrupt & steer)
    let sent_now = manager
        .send_queued_prompt_now(&bot.id, &first_id)
        .await
        .unwrap();
    assert!(sent_now.queued_prompts.is_empty());
    assert!(sent_now
        .steps
        .iter()
        .any(|s| s.kind == "user" && s.text.contains("Follow-up task 1 (edited)")));

    // Clear queue still works cleanly
    let cleared = manager.clear_queued_prompts(&bot.id).await.unwrap();
    assert!(cleared.queued_prompts.is_empty());

    // Steer interrupts active turn immediately
    manager
        .steer_bot(&bot.id, "Switch to OAuth2 PKCE".into())
        .await
        .unwrap();
    let steered = manager.get_bot(&bot.id).await.unwrap();
    assert!(steered
        .steps
        .iter()
        .any(|s| s.kind == "user" && s.text.contains("[Steer] Switch to OAuth2 PKCE")));

    // Compact resets context_tokens and logs system step
    {
        let mut map = manager.bots.write().await;
        map.get_mut(&bot.id).unwrap().state.status = BotStatus::Done;
    }
    let compacted = manager.compact_bot(&bot.id).await.unwrap();
    assert_eq!(compacted.context_tokens, 0);
    assert!(compacted
        .steps
        .iter()
        .any(|s| s.kind == "system" && s.text.contains("Compacted context")));
}

#[tokio::test]
async fn lead_coordinator_mode_defaults_and_preamble_switch() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store, 17420);

    // Top-level Lead Bot defaults to Orca-style Strict Manager
    let lead = manager
        .create_bot(CreateBotRequest {
            name: Some("Lead-Arch".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some(".".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();
    assert_eq!(lead.coordinator_mode, CoordinatorMode::Strict);

    // Dispatched Worker Bot defaults to Direct
    let worker = manager
        .create_bot(CreateBotRequest {
            name: Some("Worker-1".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(lead.id.clone()),
            depends_on: vec![],
            repo_path: Some(".".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();
    assert_eq!(worker.coordinator_mode, CoordinatorMode::Direct);

    // Preamble & per-turn reminder helpers reflect mode cleanly
    let first_preamble = build_lead_coordinator_preamble(
        &lead.id,
        &lead.name,
        CoordinatorMode::CoordinatorFirst,
        17420,
        "Build OAuth login",
    );
    assert!(first_preamble.contains("DELEGATION POLICY"));
    assert!(first_preamble.contains("flock_spawn_bot"));
    assert!(first_preamble.contains("Build OAuth login"));

    let strict_preamble = build_lead_coordinator_preamble(
        &lead.id,
        &lead.name,
        CoordinatorMode::Strict,
        17420,
        "Build OAuth login",
    );
    assert!(strict_preamble.contains("Pure Manager / Coordinator Bot"));
    assert!(strict_preamble.contains("NEVER edit"));

    let reminder = build_lead_turn_reminder(
        &lead.id,
        CoordinatorMode::Strict,
        17420,
        "Fix failing tests",
    );
    assert!(reminder.contains("FLOCK STRICT MANAGER"));
    assert!(reminder.contains("flock_spawn_bot"));
    assert!(reminder.contains("Fix failing tests"));

    let direct_preamble = build_lead_coordinator_preamble(
        &lead.id,
        &lead.name,
        CoordinatorMode::Direct,
        17420,
        "Build OAuth login",
    );
    assert_eq!(direct_preamble, "Build OAuth login");

    // Switching mode updates state and resets lead_preamble_injected
    let updated = manager
        .update_bot_coordinator_mode(&lead.id, CoordinatorMode::CoordinatorFirst)
        .await
        .unwrap();
    assert_eq!(updated.coordinator_mode, CoordinatorMode::CoordinatorFirst);
}

#[tokio::test]
async fn child_inherits_parent_runtime_and_redispatch_cancels_previous_task() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store, 17420);

    let lead = manager
        .create_bot(CreateBotRequest {
            name: Some("Lead-CodeBuddy".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::CodeBuddy),
            model: Some("deepseek-v4".into()),
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: Some(SandboxMode::AutoApprove),
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some(".".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    // Dispatch child WITHOUT runtime/model/sandbox -> must inherit CodeBuddy + deepseek-v4 + AutoApprove
    let child1 = manager
        .create_bot(CreateBotRequest {
            name: Some("Audit-Worker".into()),
            goal: String::new(),
            runtime: None,
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(lead.id.clone()),
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();
    assert_eq!(child1.runtime, AgentRuntime::CodeBuddy);
    assert_eq!(child1.model.as_deref(), Some("deepseek-v4"));
    assert_eq!(child1.sandbox_mode, SandboxMode::AutoApprove);

    // Mark child1 active, then re-dispatch same task name under the same parent
    {
        let mut map = manager.bots.write().await;
        map.get_mut(&child1.id).unwrap().state.status = BotStatus::Coding;
    }
    let child2 = manager
        .create_bot(CreateBotRequest {
            name: Some("audit-worker".into()),
            goal: String::new(),
            runtime: None,
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(lead.id.clone()),
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();
    assert_eq!(child2.runtime, AgentRuntime::CodeBuddy);

    let old = manager.get_bot(&child1.id).await.unwrap();
    assert_eq!(old.status, BotStatus::Cancelled);
    assert!(old.summary.contains("Cancelled"));
}

#[tokio::test]
async fn explicit_worker_done_not_duplicated_by_active_step_and_turn_end() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store.clone(), 17420);

    let lead = manager
        .create_bot(CreateBotRequest {
            name: Some("Lead-Dedup".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some(".".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let worker = manager
        .create_bot(CreateBotRequest {
            name: Some("Worker-Dedup".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(lead.id.clone()),
            depends_on: vec![],
            repo_path: Some(".".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    // 1. Worker explicitly calls flock_report_done
    let msg = manager
        .send_orchestration_message(OrchestrationSendRequest {
            to_bot_id: None,
            from_bot_id: Some(worker.id.clone()),
            kind: Some("worker_done".into()),
            outcome: Some("succeeded".into()),
            subject: Some("Done".into()),
            body: "Finished cleanly".into(),
            dispatch_id: None,
            reply_to_id: None,
            files_modified: vec![],
            report_path: None,
        })
        .await
        .unwrap();
    let dispatch_id = msg.dispatch_id.clone().unwrap();

    // 2. Worker emits one more active step before turn exits (previously reset notified_parent = false!)
    manager
        .push_step(
            &worker.id,
            "bot",
            "Reported completion to coordinator.".into(),
            Some(BotStatus::Coding),
            None,
        )
        .await;

    // 3. Turn-end fallback runs
    manager.settle_worker_turn_end(&worker.id, true, None).await;

    // Assert ONLY ONE worker_done exists in SQLite for this dispatch
    assert!(store
        .has_worker_done_for_dispatch(&worker.id, &dispatch_id)
        .unwrap());
    let all_msgs = store.list_mailbox_messages(&lead.id, 50).unwrap();
    let done_count = all_msgs
        .iter()
        .filter(|m| {
            m.kind == "worker_done"
                && m.from_bot_id.as_deref() == Some(worker.id.as_str())
                && m.dispatch_id.as_deref() == Some(dispatch_id.as_str())
        })
        .count();
    assert_eq!(done_count, 1, "worker_done must never be duplicated on turn end");
}

#[test]
fn row46_hex_and_ellipsis_follow_up_names_are_detected_and_replaced() {
    assert!(is_auto_generated_bot_name("b3209c1"));
    assert!(is_auto_generated_bot_name("b3209c1-fresh-2"));
    assert!(is_auto_generated_bot_name("6a27b0e…-fresh"));
    assert!(is_auto_generated_bot_name("6a27b0e...-retry-3"));
    assert!(is_auto_generated_bot_name("bot-deadbeef"));
    assert!(is_auto_generated_bot_name(
        "deadbeef-1234-5678-90ab-cdef12345678"
    ));

    assert!(!is_auto_generated_bot_name("Auth Reviewer"));
    assert!(!is_auto_generated_bot_name("fix-login-fresh"));
    assert!(!is_auto_generated_bot_name("UI Polish"));
    assert!(!is_auto_generated_bot_name("日报分析"));
    assert!(!is_auto_generated_bot_name("日报分析-fresh-2"));
    assert!(!is_auto_generated_bot_name("机器人任务"));

    assert_eq!(
        follow_up_bot_name("b3209c1-fresh-2", "修复侧边栏排序问题"),
        "修复侧边栏排序问题"
    );
    assert_eq!(
        follow_up_bot_name("日报分析", "补充周报汇总"),
        "日报分析-fresh"
    );
    assert_eq!(
        follow_up_bot_name("6a27b0e…-fresh", "Add pagination to bot timeline"),
        "Add pagination to bot timeline"
    );
    assert_eq!(
        follow_up_bot_name("Auth Reviewer-fresh-2", "Re-check token refresh"),
        "Auth Reviewer-fresh"
    );
    assert_eq!(
        normalize_requested_bot_name("6a27b0e…-fresh", "Investigate WS flicker"),
        "Investigate WS flicker"
    );
    assert_eq!(
        normalize_requested_bot_name("Auth Reviewer", "Investigate WS flicker"),
        "Auth Reviewer"
    );
    assert_eq!(
        normalize_requested_bot_name("日报分析", "汇总今日指标"),
        "日报分析"
    );
}

#[tokio::test]
async fn row62_maybe_auto_compact_triggers_at_threshold_respects_cooldown_and_skips_shell() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store, 17420);

    let bot = manager
        .create_bot(CreateBotRequest {
            name: Some("Compact-Test".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: Some(1000),
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some(".".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    // Below threshold -> does not compact
    {
        let mut map = manager.bots.write().await;
        let entry = map.get_mut(&bot.id).unwrap();
        entry.state.context_tokens = 800;
        entry.state.context_window = 1000;
    }
    assert!(!manager.maybe_auto_compact(&bot.id).await);

    // At/above threshold -> compacts once
    {
        let mut map = manager.bots.write().await;
        let entry = map.get_mut(&bot.id).unwrap();
        entry.state.context_tokens = 1000;
    }
    assert!(manager.maybe_auto_compact(&bot.id).await);

    // Within 60s cooldown -> skipped even if tokens rise again
    {
        let mut map = manager.bots.write().await;
        let entry = map.get_mut(&bot.id).unwrap();
        entry.state.context_tokens = 1200;
    }
    assert!(!manager.maybe_auto_compact(&bot.id).await);

    // Shell runtime -> always skipped
    let shell_bot = manager
        .create_bot(CreateBotRequest {
            name: Some("Shell-NoCompact".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Shell),
            model: None,
            context_window: Some(1000),
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some(".".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();
    {
        let mut map = manager.bots.write().await;
        let entry = map.get_mut(&shell_bot.id).unwrap();
        entry.state.context_tokens = 1000;
        entry.state.context_window = 1000;
    }
    assert!(!manager.maybe_auto_compact(&shell_bot.id).await);
}

#[tokio::test]
async fn reply_to_historical_message_persists_truncates_and_blocks_cross_bot() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store.clone(), 17420);

    let bot_a = manager
        .create_bot(CreateBotRequest {
            name: Some("Alpha".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some(".".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let bot_b = manager
        .create_bot(CreateBotRequest {
            name: Some("Beta".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: Some(".".into()),
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let long_text = "引用测试".repeat(160); // 640 Unicode chars (> 500)
    let orig_a = BotTimelineStep {
        id: "step-orig-a".into(),
        kind: "bot".into(),
        text: long_text,
        attachments: vec![],
        reply_to: None,
        timestamp: Utc::now(),
    };
    let orig_b = BotTimelineStep {
        id: "step-orig-b".into(),
        kind: "bot".into(),
        text: "Secret from beta".into(),
        attachments: vec![],
        reply_to: None,
        timestamp: Utc::now(),
    };
    store.insert_step(&bot_a.id, &orig_a).unwrap();
    store.insert_step(&bot_b.id, &orig_b).unwrap();

    // Cross-Bot quote MUST be rejected
    let cross_err = manager
        .send_message_with_options(&bot_a.id, "Trying cross-bot".into(), vec![], Some("step-orig-b".into()))
        .await;
    assert!(cross_err.is_err());

    // Nonexistent step quote MUST be rejected
    let missing_err = manager
        .send_message_with_options(&bot_a.id, "Trying missing".into(), vec![], Some("step-does-not-exist".into()))
        .await;
    assert!(missing_err.is_err());

    // Valid quote of historical step stored only in SQLite succeeds and truncates to 500 Unicode chars
    manager
        .send_message_with_options(&bot_a.id, "Follow up on that".into(), vec![], Some("step-orig-a".into()))
        .await
        .unwrap();

    let updated_a = manager.get_bot(&bot_a.id).await.unwrap();
    let reply_step = updated_a
        .steps
        .iter()
        .find(|s| s.kind == "user" && s.text == "Follow up on that")
        .unwrap();
    let meta = reply_step.reply_to.as_ref().unwrap();
    assert_eq!(meta.step_id, "step-orig-a");
    assert_eq!(meta.author_label, "Alpha");
    assert_eq!(meta.excerpt.chars().count(), crate::reply::REPLY_EXCERPT_MAX_CHARS);
    assert!(meta.excerpt.ends_with('…'));

    // Verify SQLite persistence round-trip
    let persisted = store.get_step(&bot_a.id, &reply_step.id).unwrap().unwrap();
    assert_eq!(persisted.reply_to.as_ref(), Some(meta));
}

#[tokio::test]
async fn orca_dispatch_reuse_session_persistence_and_busy_conflict() {
    // 1. cli_session_id whitelist prevents flag/shell injection
    assert!(crate::protocol::is_safe_cli_session_id("sess_abc-123.v2"));
    assert!(!crate::protocol::is_safe_cli_session_id("--exec=evil"));
    assert!(!crate::protocol::is_safe_cli_session_id("id with spaces"));
    assert!(!crate::protocol::is_safe_cli_session_id("id;rm -rf /"));
    assert!(!crate::protocol::is_safe_cli_session_id(&"a".repeat(257)));

    // 2. Create Lead + idle Worker, persist cli_session_id, and verify reload
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store.clone(), 0);
    let lead = manager
        .create_bot(CreateBotRequest {
            name: Some("Lead".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            allow_simulated: Some(true),
            ..Default::default()
        })
        .await
        .unwrap();
    let worker = manager
        .create_bot(CreateBotRequest {
            name: Some("AuthWorker".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            allow_simulated: Some(true),
            parent_bot_id: Some(lead.id.clone()),
            ..Default::default()
        })
        .await
        .unwrap();

    // Persist a session ID and verify reload into a fresh BotManager instance
    store
        .update_bot_cli_session_id(&worker.id, Some("sess-persisted-99"))
        .unwrap();
    let reloaded = BotManager::new(store.clone(), 0);
    {
        let map = reloaded.bots.read().await;
        assert_eq!(
            map.get(&worker.id).unwrap().cli_session_id.as_deref(),
            Some("sess-persisted-99")
        );
    }

    // 3. Reusable workers context includes the idle child worker
    let ctx = manager
        .build_reusable_workers_context(&lead.id)
        .await
        .expect("idle child worker should be surfaced in reusable workers context");
    assert!(ctx.contains(&worker.id));
    assert!(ctx.contains("AuthWorker"));
    assert!(ctx.contains("flock_dispatch_send"));

    // 4. Claim follow-up dispatch on idle worker -> succeeds, does NOT deadlock in queued_prompts, and records bot_dispatches
    let disp1 = manager
        .claim_dispatch_follow_up(
            &worker.id,
            "Add unit test for token refresh".into(),
            Some(lead.id.clone()),
        )
        .await
        .unwrap();
    assert_eq!(disp1.worker_bot_id, worker.id);
    assert_eq!(disp1.status, "active");

    {
        let map = manager.bots.read().await;
        let entry = map.get(&worker.id).unwrap();
        assert!(
            entry.state.queued_prompts.is_empty(),
            "claimed follow-up must execute immediately instead of deadlocking in queued_prompts"
        );
    }

    // 5. Concurrent follow-up while worker is still active -> rejected with CONFLICT
    let conflict = manager
        .claim_dispatch_follow_up(
            &disp1.id,
            "Second competing follow-up".into(),
            Some(lead.id.clone()),
        )
        .await;
    assert!(conflict.is_err());
    assert!(conflict.unwrap_err().starts_with("CONFLICT:"));

    // 6. List dispatches returns derived liveness
    let dispatches = manager.list_bot_dispatches(&worker.id, 50).await.unwrap();
    assert!(dispatches.iter().any(|d| d.id == disp1.id && d.liveness == "active"));

    // 7. Wait for Simulated worker to actually finish the follow-up turn (proving no hang)
    let mut finished = false;
    for _ in 0..60 {
        if let Some(b) = manager.get_bot(&worker.id).await {
            if !b.status.is_active() {
                finished = true;
                break;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(finished, "reused worker must complete its follow-up turn instead of hanging in Thinking");

    // 8. WORKER_DONE mail card includes flock_dispatch_send reuse hint
    let mail = OrchestrationMessage {
        id: "msg-1".into(),
        from_bot_id: Some(worker.id.clone()),
        to_bot_id: lead.id.clone(),
        kind: "worker_done".into(),
        subject: "AuthWorker finished".into(),
        body: "Added unit tests".into(),
        outcome: Some("succeeded".into()),
        dispatch_id: Some(disp1.id.clone()),
        files_modified: vec!["src/auth.rs".into()],
        report_path: None,
        reply_to_id: None,
        status: "pending".into(),
        created_at: Utc::now(),
        delivered_at: None,
        origin_node_id: None,
        target_node_id: None,
    };
    let mut names = HashMap::new();
    names.insert(worker.id.clone(), "AuthWorker".into());
    let formatted = format_single_orchestration_mail(&mail, &names);
    assert!(formatted.contains("flock_dispatch_send"));
    assert!(formatted.contains(&worker.id));
}

#[tokio::test]
async fn remove_root_bot_cascades_to_descendant_tasks() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::with_max_concurrency(store.clone(), 17420, 4);

    let root = manager
        .create_bot(CreateBotRequest {
            name: Some("RootBot".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let child = manager
        .create_bot(CreateBotRequest {
            name: Some("ChildTask".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(root.id.clone()),
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let grandchild = manager
        .create_bot(CreateBotRequest {
            name: Some("GrandchildTask".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: Some(child.id.clone()),
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    let other = manager
        .create_bot(CreateBotRequest {
            name: Some("OtherRoot".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            model: None,
            context_window: None,
            reasoning_effort: None,
            sandbox_mode: None,
            coordinator_mode: None,
            parent_name: None,
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: None,
            preview_url: None,
            command: None,
            enable_cdp: Some(false),
            node_id: None,
            parent_runtime: None,
            allow_simulated: Some(true),
            use_main_worktree: None,
        })
        .await
        .unwrap();

    manager.remove_bot(&root.id).await.unwrap();

    let remaining_ids: Vec<String> = manager.list_bots().await.into_iter().map(|b| b.id).collect();
    assert!(!remaining_ids.contains(&root.id));
    assert!(!remaining_ids.contains(&child.id));
    assert!(!remaining_ids.contains(&grandchild.id));
    assert!(remaining_ids.contains(&other.id));

    let persisted_ids: Vec<String> = store
        .load_all_bots()
        .unwrap()
        .into_iter()
        .map(|b| b.id)
        .collect();
    assert_eq!(persisted_ids, vec![other.id]);
}

#[tokio::test]
async fn rejects_silent_simulated_and_unknown_runtime() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store, 17420);

    let err_default = manager
        .create_bot(CreateBotRequest {
            name: Some("SilentSim".into()),
            goal: "Should fail".into(),
            ..Default::default()
        })
        .await
        .unwrap_err();
    assert!(
        err_default.contains("Real runtime required"),
        "unexpected error: {err_default}"
    );

    let err_explicit = manager
        .create_bot(CreateBotRequest {
            name: Some("ExplicitSimNoFlag".into()),
            goal: "Should fail".into(),
            runtime: Some(AgentRuntime::Simulated),
            ..Default::default()
        })
        .await
        .unwrap_err();
    assert!(
        err_explicit.contains("Real runtime required"),
        "unexpected error: {err_explicit}"
    );

    assert!(AgentRuntime::try_from_str("nonexistent-cli").is_err());
    assert_eq!(
        AgentRuntime::try_from_str("codebuddy").unwrap(),
        AgentRuntime::CodeBuddy
    );
}

#[tokio::test]
async fn enrich_remote_create_request_inherits_parent_runtime_and_model() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store, 17420);

    let parent = manager
        .create_bot(CreateBotRequest {
            name: Some("HubLead".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::CodeBuddy),
            model: Some("hy4std".into()),
            context_window: Some(300_000),
            sandbox_mode: Some(SandboxMode::AutoApprove),
            ..Default::default()
        })
        .await
        .unwrap();

    let mut req = CreateBotRequest {
        name: Some("RemoteWorker".into()),
        goal: "Run commit on macbook".into(),
        node_id: Some("macbook".into()),
        parent_bot_id: Some(parent.id.clone()),
        ..Default::default()
    };

    manager.enrich_remote_create_request(&mut req).await;

    assert_eq!(req.runtime, Some(AgentRuntime::CodeBuddy));
    assert_eq!(req.parent_runtime, Some(AgentRuntime::CodeBuddy));
    assert_eq!(req.model.as_deref(), Some("hy4std"));
    assert_eq!(req.context_window, Some(300_000));
    assert_eq!(req.sandbox_mode, Some(SandboxMode::AutoApprove));
}

#[tokio::test]
async fn use_main_worktree_requires_auto_approve_and_skips_isolation() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store, 17420);

    let tmp = std::env::temp_dir().join(format!("flock-main-wt-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let init = std::process::Command::new("git")
        .arg("init")
        .arg(&tmp)
        .output()
        .unwrap();
    assert!(init.status.success());

    let repo_str = tmp.to_string_lossy().to_string();

    let err = manager
        .create_bot(CreateBotRequest {
            name: Some("UnsafeMainWt".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            allow_simulated: Some(true),
            repo_path: Some(repo_str.clone()),
            sandbox_mode: Some(SandboxMode::Standard),
            use_main_worktree: Some(true),
            ..Default::default()
        })
        .await
        .unwrap_err();
    assert!(err.contains("auto_approve"), "unexpected error: {err}");

    let bot = manager
        .create_bot(CreateBotRequest {
            name: Some("SafeMainWt".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::Simulated),
            allow_simulated: Some(true),
            repo_path: Some(repo_str.clone()),
            sandbox_mode: Some(SandboxMode::AutoApprove),
            use_main_worktree: Some(true),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(bot.workdir, repo_str);
    assert!(!bot.is_worktree);
    assert!(bot.branch.is_none());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn gemini_cli_structured_invocation_includes_resume_flag() {
    let (_prog, args) = build_structured_cli_invocation(
        &AgentRuntime::GeminiCli,
        Some("gemini-2.5-pro"),
        Some("gem-sess-123"),
        SandboxMode::AutoApprove,
        crate::protocol::ReasoningEffort::Auto,
        CoordinatorMode::Direct,
        None,
        None,
        &[],
        "continue fixing tests",
    );
    assert!(args.contains(&"--model".to_string()));
    assert!(args.contains(&"gemini-2.5-pro".to_string()));
    assert!(args.contains(&"--yolo".to_string()));
    let resume_pos = args.iter().position(|a| a == "--resume").expect("missing --resume");
    assert_eq!(args.get(resume_pos + 1).map(String::as_str), Some("gem-sess-123"));
    assert!(args.contains(&"-p".to_string()));
    assert_eq!(args.last().map(String::as_str), Some("continue fixing tests"));
}

#[tokio::test]
async fn idle_hibernation_sweep_matches_orca_policy() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let manager = BotManager::new(store, 17420);

    // Default matches Orca's DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES = 30
    assert_eq!(manager.idle_hibernate_minutes(), 30);

    let parent = manager
        .create_bot(CreateBotRequest {
            name: Some("Parent-Idle".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::CursorCli),
            repo_path: Some(".".into()),
            ..Default::default()
        })
        .await
        .unwrap();

    let child = manager
        .create_bot(CreateBotRequest {
            name: Some("Child-Active".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::CursorCli),
            parent_bot_id: Some(parent.id.clone()),
            repo_path: Some(".".into()),
            ..Default::default()
        })
        .await
        .unwrap();

    let now = Utc::now();
    let old_ts = now - chrono::Duration::minutes(45);

    // Attach dummy PtyHandle and mark parent Done + expired, child Coding (active)
    let attach_dummy_pty = |entry: &mut LiveBotEntry| {
        let pair = portable_pty::native_pty_system()
            .openpty(portable_pty::PtySize::default())
            .expect("openpty");
        let writer = pair.master.take_writer().expect("writer");
        entry.pty = Some(PtyHandle {
            writer: Arc::new(StdMutex::new(writer)),
            master: Arc::new(StdMutex::new(pair.master)),
        });
    };

    {
        let mut map = manager.bots.write().await;
        let p = map.get_mut(&parent.id).unwrap();
        p.state.status = BotStatus::Done;
        p.state.updated_at = old_ts;
        p.cli_session_id = Some("sess-parent-1".into());
        attach_dummy_pty(p);

        let c = map.get_mut(&child.id).unwrap();
        c.state.status = BotStatus::Coding;
        c.state.updated_at = old_ts;
        c.cli_session_id = Some("sess-child-1".into());
    }

    // 1. Sweep skips parent while child is active
    let swept = manager.run_idle_hibernation_sweep(now).await;
    assert!(swept.is_empty(), "parent with active child must not be hibernated");

    // 2. Setting timeout to 0 (Never) disables sweep even when child is Done
    {
        let mut map = manager.bots.write().await;
        map.get_mut(&child.id).unwrap().state.status = BotStatus::Done;
    }
    manager.set_idle_hibernate_minutes(0);
    let swept_never = manager.run_idle_hibernation_sweep(now).await;
    assert!(swept_never.is_empty(), "timeout=0 must disable idle hibernation");

    // 3. Re-enable 30m: sweep hibernates expired parent and preserves cli_session_id
    manager.set_idle_hibernate_minutes(30);
    let swept_ok = manager.run_idle_hibernation_sweep(now).await;
    assert_eq!(swept_ok, vec![parent.id.clone()]);

    let map = manager.bots.read().await;
    let p = map.get(&parent.id).unwrap();
    assert!(p.pty.is_none());
    assert!(p.state.hibernated);
    assert_eq!(p.cli_session_id.as_deref(), Some("sess-parent-1"));
}

#[tokio::test]
async fn settings_persist_across_restart_and_unviewed_early_release() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let mgr1 = BotManager::new(store.clone(), 17420);
    mgr1.set_max_concurrency(9).await;
    mgr1.set_idle_hibernate_minutes(60);

    // Simulated daemon restart reusing the same SQLite store
    let mgr2 = BotManager::new(store.clone(), 17420);
    assert_eq!(mgr2.max_concurrency(), 9);
    assert_eq!(mgr2.idle_hibernate_minutes(), 60);

    // Unviewed settled Bot releases early (<= 5m) when another Bot is actively viewed
    let viewed = mgr2
        .create_bot(CreateBotRequest {
            name: Some("Viewed-Bot".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::CursorCli),
            repo_path: Some(".".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    let unviewed = mgr2
        .create_bot(CreateBotRequest {
            name: Some("Unviewed-Bot".into()),
            goal: String::new(),
            runtime: Some(AgentRuntime::CursorCli),
            repo_path: Some(".".into()),
            ..Default::default()
        })
        .await
        .unwrap();

    mgr2.mark_bot_viewed(&viewed.id);
    let now = Utc::now();
    let ten_mins_ago = now - chrono::Duration::minutes(10);
    let attach_dummy_pty = |entry: &mut LiveBotEntry| {
        let pair = portable_pty::native_pty_system()
            .openpty(portable_pty::PtySize::default())
            .expect("openpty");
        let writer = pair.master.take_writer().expect("writer");
        entry.pty = Some(PtyHandle {
            writer: Arc::new(StdMutex::new(writer)),
            master: Arc::new(StdMutex::new(pair.master)),
        });
    };
    {
        let mut map = mgr2.bots.write().await;
        for (id, sid) in [(&viewed.id, "sid-viewed"), (&unviewed.id, "sid-unviewed")] {
            let e = map.get_mut(id).unwrap();
            e.state.status = BotStatus::Done;
            e.state.updated_at = ten_mins_ago;
            e.cli_session_id = Some(sid.into());
            attach_dummy_pty(e);
        }
    }

    let swept = mgr2.run_idle_hibernation_sweep(now).await;
    assert_eq!(swept, vec![unviewed.id.clone()]);
    assert!(mgr2.get_bot(&unviewed.id).await.unwrap().hibernated);
    assert!(!mgr2.get_bot(&viewed.id).await.unwrap().hibernated);
}

struct MockRelay {
    self_id: String,
    online: Arc<std::sync::atomic::AtomicBool>,
    remote_bots: HashMap<String, String>,
    delivered: Arc<StdMutex<Vec<OrchestrationMessage>>>,
}

impl orchestration::OrchestrationRelay for MockRelay {
    fn self_node_id(&self) -> String {
        self.self_id.clone()
    }

    fn resolve_bot_owner<'a>(&'a self, bot_id: &'a str) -> orchestration::BoxFuture<'a, Option<String>> {
        let owner = self.remote_bots.get(bot_id).cloned();
        Box::pin(async move { owner })
    }

    fn bot_exists<'a>(&'a self, bot_id: &'a str) -> orchestration::BoxFuture<'a, bool> {
        let exists = self.remote_bots.contains_key(bot_id);
        Box::pin(async move { exists })
    }

    fn deliver<'a>(&'a self, msg: &'a OrchestrationMessage) -> orchestration::BoxFuture<'a, Result<(), String>> {
        let online = self.online.load(std::sync::atomic::Ordering::SeqCst);
        let msg = msg.clone();
        let delivered = self.delivered.clone();
        Box::pin(async move {
            if !online {
                return Err("relay offline".into());
            }
            delivered.lock().unwrap().push(msg);
            Ok(())
        })
    }

    fn fetch_inbox<'a>(
        &'a self,
        bot_id: &'a str,
        _pending_only: bool,
        _limit: usize,
    ) -> orchestration::BoxFuture<'a, Result<Vec<OrchestrationMessage>, String>> {
        let bot_id = bot_id.to_string();
        let delivered = self.delivered.clone();
        Box::pin(async move {
            let list = delivered
                .lock()
                .unwrap()
                .iter()
                .filter(|m| m.to_bot_id == bot_id)
                .cloned()
                .collect();
            Ok(list)
        })
    }

    fn get_message<'a>(
        &'a self,
        message_id: &'a str,
    ) -> orchestration::BoxFuture<'a, Result<Option<OrchestrationMessage>, String>> {
        let message_id = message_id.to_string();
        let delivered = self.delivered.clone();
        Box::pin(async move {
            Ok(delivered
                .lock()
                .unwrap()
                .iter()
                .find(|m| m.id == message_id)
                .cloned())
        })
    }
}

#[tokio::test]
async fn cross_node_worker_done_outbox_retry_and_dedup() {
    let store = Arc::new(Storage::open_in_memory().unwrap());
    let mgr = BotManager::new(store.clone(), 17420);
    let online = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let delivered = Arc::new(StdMutex::new(Vec::new()));
    let mut remote_bots = HashMap::new();
    remote_bots.insert("hub-parent-1".to_string(), "hub".to_string());
    mgr.set_orchestration_relay(Arc::new(MockRelay {
        self_id: "macbook".into(),
        online: online.clone(),
        remote_bots,
        delivered: delivered.clone(),
    }))
    .await;

    let tmp = std::env::temp_dir().join(format!("flock-xnode-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let worker = mgr
        .create_bot(CreateBotRequest {
            name: Some("RemoteWorker".into()),
            goal: "Do remote task".into(),
            runtime: Some(AgentRuntime::Simulated),
            allow_simulated: Some(true),
            parent_bot_id: Some("hub-parent-1".into()),
            parent_name: Some("HubLead".into()),
            repo_path: Some(tmp.to_string_lossy().to_string()),
            ..Default::default()
        })
        .await
        .unwrap();

    // Send worker_done while relay is offline -> should enqueue into durable outbox
    let msg = mgr
        .send_orchestration_message(OrchestrationSendRequest {
            to_bot_id: Some("hub-parent-1".into()),
            from_bot_id: Some(worker.id.clone()),
            kind: Some("worker_done".into()),
            outcome: Some("succeeded".into()),
            subject: Some("Done remotely".into()),
            body: "All checks green".into(),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(msg.origin_node_id.as_deref(), Some("macbook"));
    assert_eq!(msg.target_node_id.as_deref(), Some("hub"));
    assert_eq!(delivered.lock().unwrap().len(), 0);
    assert_eq!(
        store.count_orchestration_outbox().unwrap(),
        1,
        "message must remain in outbox while offline"
    );

    // Duplicate explicit worker_done for same dispatch must be fenced
    let dup = mgr
        .send_orchestration_message(OrchestrationSendRequest {
            to_bot_id: Some("hub-parent-1".into()),
            from_bot_id: Some(worker.id.clone()),
            kind: Some("worker_done".into()),
            outcome: Some("succeeded".into()),
            subject: Some("Dup".into()),
            body: "Dup body".into(),
            ..Default::default()
        })
        .await;
    assert!(dup.is_err());

    // Bring relay back online and wait for 1s backoff window to become due
    online.store(true, std::sync::atomic::Ordering::SeqCst);
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    mgr.flush_orchestration_outbox_once().await;

    assert_eq!(delivered.lock().unwrap().len(), 1);
    assert_eq!(store.count_orchestration_outbox().unwrap(), 0);

    // Remote inbox lookup routes via relay
    let inbox = mgr.list_inbox("hub-parent-1", false, 10).await.unwrap();
    assert_eq!(inbox.len(), 1);
    assert_eq!(inbox[0].id, msg.id);

    // Incoming replay dedup (same id + same dispatch_id)
    let hub_store = Arc::new(Storage::open_in_memory().unwrap());
    let hub_mgr = BotManager::new(hub_store.clone(), 17421);
    assert!(hub_mgr
        .deliver_incoming_orchestration_message(msg.clone())
        .await
        .unwrap());
    assert!(!hub_mgr
        .deliver_incoming_orchestration_message(msg.clone())
        .await
        .unwrap());
    let mut msg2 = msg.clone();
    msg2.id = "msg-other-id".into();
    assert!(!hub_mgr
        .deliver_incoming_orchestration_message(msg2)
        .await
        .unwrap());
    assert_eq!(
        hub_store.list_mailbox_messages("hub-parent-1", 10).unwrap().len(),
        1
    );

    // Unsafe command body rejected
    let mut bad = msg.clone();
    bad.id = "msg-bad".into();
    bad.body = "rm -rf /".into();
    assert!(hub_mgr
        .deliver_incoming_orchestration_message(bad)
        .await
        .is_err());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn builtin_mcp_runtime_auth_and_acp_timeout_persistence() {
    let tmp = std::env::temp_dir().join(format!("flock-auth-timeout-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let db_path = tmp.join("test.db");

    {
        let storage = Arc::new(Storage::open_path(&db_path).unwrap());
        let mgr = BotManager::new(storage, 17420);

        // Default timeout is 600s; clamping enforces [60, 3600]
        assert_eq!(mgr.acp_idle_timeout_secs(), 600);
        mgr.set_acp_idle_timeout_secs(10);
        assert_eq!(mgr.acp_idle_timeout_secs(), 60);
        mgr.set_acp_idle_timeout_secs(9999);
        assert_eq!(mgr.acp_idle_timeout_secs(), 3600);
        mgr.set_acp_idle_timeout_secs(900);
        assert_eq!(mgr.acp_idle_timeout_secs(), 900);

        // Public REST list never leaks auth token; internal runtime list injects it on builtin-flock-mcp
        mgr.set_daemon_auth_token(Some("secret-hub-tok".into()));
        let public_builtin = mgr
            .list_mcp_servers()
            .into_iter()
            .find(|s| s.id == "builtin-flock-mcp")
            .unwrap();
        assert!(!public_builtin.headers.contains_key("Authorization"));

        let runtime_builtin = mgr
            .list_mcp_servers_for_runtime()
            .into_iter()
            .find(|s| s.id == "builtin-flock-mcp")
            .unwrap();
        assert_eq!(
            runtime_builtin.headers.get("Authorization").map(String::as_str),
            Some("Bearer secret-hub-tok")
        );
    }

    // Reload verifies acp_idle_timeout_secs persists across restarts
    {
        let storage = Arc::new(Storage::open_path(&db_path).unwrap());
        let mgr = BotManager::new(storage, 17420);
        assert_eq!(mgr.acp_idle_timeout_secs(), 900);
    }

    let _ = std::fs::remove_dir_all(&tmp);
}


