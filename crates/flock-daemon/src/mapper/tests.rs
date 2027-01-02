    use super::*;

    #[test]
    fn persists_and_restores_bots_orchestration_steps_and_annotations() {
        let store = Storage::open_in_memory().unwrap();
        let now = Utc::now();
        let bot = BotState {
            id: "bot-1".into(),
            node_id: None,
            name: "UI-Polisher".into(),
            goal: "Fix header alignment".into(),
            runtime: AgentRuntime::ClaudeCode,
            model: Some("claude-sonnet-4-6".into()),
            sandbox_mode: SandboxMode::AutoApprove,
            coordinator_mode: CoordinatorMode::Strict,
            status: BotStatus::Coding,
            summary: "Editing header.tsx".into(),
            parent_bot_id: Some("lead-0".into()),
            depends_on: vec!["api-bot".into()],
            repo_path: "/tmp/repo".into(),
            workdir: "/tmp/repo/.flock/worktrees/bot-1".into(),
            branch: Some("flock/bot-1".into()),
            is_worktree: true,
            preview_url: "http://localhost:5173".into(),
            cdp_connected: false,
            cdp_port: None,
            pending_approval: None,
            rate_limited: false,
            diff_files: 0,
            diff_additions: 0,
            diff_deletions: 0,
            queued_prompts: vec![],
            streaming_thought: None,
            streaming_reply: None,
            context_tokens: 0,
            context_window: crate::protocol::default_context_window(),
            context_window_override: Some(400_000),
            reasoning_effort: crate::protocol::ReasoningEffort::High,
            model_config_values: Default::default(),
            steps: vec![],
            steps_total: 0,
            steps_has_more: false,
            hibernated: false,
            resuming: false,
            checkpoints: vec![],
            annotations: vec![],
            bot_highlights: vec![],
            created_at: now,
            updated_at: now,
        };

        store.upsert_bot(&bot).unwrap();
        store
            .insert_step(
                "bot-1",
                &BotTimelineStep {
                    id: "step-1".into(),
                    kind: "user".into(),
                    text: "Fix header alignment".into(),
                    attachments: vec![],
                    reply_to: None,
                    timestamp: now,
                },
            )
            .unwrap();
        store
            .insert_annotation(
                "bot-1",
                &VisualAnnotation {
                    id: "ann-1".into(),
                    rect: NormalizedRect {
                        x: 0.1,
                        y: 0.2,
                        width: 0.3,
                        height: 0.1,
                    },
                    note: "Move left by 8px".into(),
                    url: Some("http://localhost:5173".into()),
                    selector: Some("header > nav".into()),
                    element_text: Some("Home".into()),
                    screenshot_path: None,
                    console_errors: vec!["TypeError: undefined".into()],
                    created_at: now,
                },
            )
            .unwrap();

        let restored = store.load_all_bots().unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].name, "UI-Polisher");
        assert_eq!(restored[0].parent_bot_id.as_deref(), Some("lead-0"));
        assert_eq!(restored[0].depends_on, vec!["api-bot"]);
        assert_eq!(restored[0].status, BotStatus::Idle);
        assert_eq!(restored[0].steps.len(), 1);
        assert_eq!(restored[0].annotations.len(), 1);

        let mut bot_with_queue = restored[0].clone();
        bot_with_queue.queued_prompts.push(crate::protocol::QueuedPrompt {
            id: "q-1".into(),
            text: "Follow up while active".into(),
            created_at: now,
        });
        store.upsert_bot(&bot_with_queue).unwrap();
        let restored2 = store.load_all_bots().unwrap();
        assert_eq!(restored2[0].queued_prompts.len(), 1);
        assert_eq!(restored2[0].queued_prompts[0].text, "Follow up while active");

        store.delete_bot("bot-1").unwrap();
        assert!(store.load_all_bots().unwrap().is_empty());
    }

    #[test]
    fn load_all_bots_summary_and_keyset_step_pagination() {
        let store = Storage::open_in_memory().unwrap();
        let base_ts = Utc::now();

        let bot = BotState {
            id: "bot-lazy".into(),
            node_id: None,
            name: "Lazy-Bot".into(),
            goal: "Verify lazy step loading".into(),
            runtime: AgentRuntime::ClaudeCode,
            model: None,
            sandbox_mode: SandboxMode::Standard,
            coordinator_mode: CoordinatorMode::Strict,
            status: BotStatus::Done,
            summary: "Done".into(),
            parent_bot_id: None,
            depends_on: vec![],
            repo_path: "/tmp/repo".into(),
            workdir: "/tmp/repo".into(),
            branch: Some("main".into()),
            is_worktree: false,
            preview_url: String::new(),
            cdp_connected: false,
            cdp_port: None,
            pending_approval: None,
            rate_limited: false,
            diff_files: 0,
            diff_additions: 0,
            diff_deletions: 0,
            queued_prompts: vec![],
            streaming_thought: None,
            streaming_reply: None,
            context_tokens: 0,
            context_window: 200_000,
            context_window_override: None,
            reasoning_effort: crate::protocol::ReasoningEffort::Auto,
            model_config_values: Default::default(),
            steps: vec![],
            steps_total: 0,
            steps_has_more: false,
            hibernated: false,
            resuming: false,
            checkpoints: vec![],
            annotations: vec![],
            bot_highlights: vec![],
            created_at: base_ts,
            updated_at: base_ts,
        };
        store.upsert_bot(&bot).unwrap();
        for i in 0..5 {
            store
                .insert_step(
                    "bot-lazy",
                    &BotTimelineStep {
                        id: format!("s-{i}"),
                        kind: "bot".into(),
                        text: format!("message {i}"),
                        attachments: vec![],
                        reply_to: None,
                        timestamp: base_ts + chrono::Duration::seconds(i as i64),
                    },
                )
                .unwrap();
        }

        let summary = store.load_all_bots_summary().unwrap();
        assert_eq!(summary.len(), 1);
        assert!(summary[0].steps.is_empty());
        assert_eq!(summary[0].steps_total, 5);
        assert!(summary[0].steps_has_more);

        let latest = store.load_bot_steps_page("bot-lazy", None, 2).unwrap();
        assert_eq!(latest.total, 5);
        assert!(latest.has_more);
        assert_eq!(
            latest.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s-3", "s-4"]
        );

        let older = store.load_bot_steps_page("bot-lazy", Some("s-3"), 2).unwrap();
        assert_eq!(older.total, 5);
        assert!(older.has_more);
        assert_eq!(
            older.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s-1", "s-2"]
        );

        let oldest = store.load_bot_steps_page("bot-lazy", Some("s-1"), 2).unwrap();
        assert_eq!(oldest.total, 5);
        assert!(!oldest.has_more);
        assert_eq!(
            oldest.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s-0"]
        );

        let missing = store
            .load_bot_steps_page("bot-lazy", Some("unknown"), 2)
            .unwrap();
        assert!(missing.steps.is_empty());
        assert!(!missing.has_more);
    }
