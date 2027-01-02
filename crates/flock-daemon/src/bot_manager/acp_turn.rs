use super::*;

impl BotManager {
    /// Runs a turn over a persistent bidirectional ACP (Agent Client Protocol) child process.
    /// Reuses an existing live `AcpSession` (zero cold-start latency); if connecting fails
    /// (e.g. older CLI without `--acp`), seamlessly falls back to `StreamJsonHeadless` or `Pty`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn spawn_acp_turn(
        &self,
        bot_id: String,
        runtime: AgentRuntime,
        model: Option<String>,
        sandbox_mode: SandboxMode,
        workdir: PathBuf,
        custom_cmd: Option<String>,
        prompt: String,
        is_initial_launch: bool,
    ) {
        let manager = self.clone();
        tokio::spawn(async move {
            // 0. Resolve Orca-aligned anti-shadowed MCP servers and compute digest.
            // Keep `.flock/mcp.json` on disk secret-free; inject auth token only in-memory for ACP.
            let disk_mcp = manager.list_mcp_servers();
            let disk_filtered = crate::extensions::filter_host_mcp_servers_for_runtime(
                &disk_mcp, &runtime, &workdir,
            );
            let _ = crate::extensions::write_worktree_mcp_config(&workdir, &disk_filtered);
            let all_mcp = manager.list_mcp_servers_for_runtime();
            let filtered_mcp = crate::extensions::filter_host_mcp_servers_for_runtime(
                &all_mcp, &runtime, &workdir,
            );
            let current_mcp_digest = crate::extensions::compute_mcp_digest(&filtered_mcp);

            // 0.5 If a background prewarm_bot is already connecting this Bot's ACP session,
            //     wait for it to finish so we never race duplicate `session/load` on the same ID.
            for _ in 0..54 {
                let still_resuming = {
                    let map = manager.bots.read().await;
                    map.get(&bot_id).is_some_and(|e| e.state.resuming)
                };
                if !still_resuming {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            }

            // 1. Reuse existing live persistent ACP session if alive AND MCP digest unchanged
            let (existing, coordinator_mode, model_params, resume_sid) = {
                let mut map = manager.bots.write().await;
                if let Some(entry) = map.get_mut(&bot_id) {
                    let mode = entry.state.coordinator_mode;
                    let params = crate::acp_session::AcpModelParams {
                        context_window_override: entry.state.context_window_override,
                        reasoning_effort: entry.state.reasoning_effort,
                        config_options: entry.state.model_config_values.clone(),
                    };
                    let digest_matches =
                        entry.mcp_digest.as_deref() == Some(current_mcp_digest.as_str());
                    let live = if let Some(s) = entry.acp.clone() {
                        if s.is_alive() && digest_matches {
                            Some(s)
                        } else {
                            // MCP config changed or session died — terminate cleanly for hot-reconnect
                            if !digest_matches {
                                info!(
                                    "Host MCP config changed for bot {}; hot-reconnecting ACP session",
                                    bot_id
                                );
                            }
                            if let Some(old) = entry.acp.take() {
                                old.terminate();
                            }
                            None
                        }
                    } else {
                        None
                    };
                    let resume_sid = entry.cli_session_id.clone();
                    if live.is_none() && resume_sid.is_some() {
                        entry.state.resuming = true;
                        manager.emit_bot_updated(&entry.state);
                    }
                    (live, mode, params, resume_sid)
                } else {
                    (
                        None,
                        CoordinatorMode::Direct,
                        crate::acp_session::AcpModelParams::default(),
                        None,
                    )
                }
            };

            let session = match existing {
                Some(s) => s,
                None => match AcpSession::connect(
                    &bot_id,
                    runtime.clone(),
                    model.as_deref(),
                    model_params,
                    sandbox_mode,
                    coordinator_mode,
                    &workdir,
                    manager.daemon_port,
                    &filtered_mcp,
                    resume_sid.as_deref(),
                )
                .await
                {
                    Ok(s) => {
                        let new_sid = s.session_id.clone();
                        let should_persist_sid =
                            crate::protocol::is_safe_cli_session_id(&new_sid);
                        if let Some(entry) = manager.bots.write().await.get_mut(&bot_id) {
                            entry.acp = Some(s.clone());
                            entry.mcp_digest = Some(current_mcp_digest);
                            entry.state.hibernated = false;
                            entry.state.resuming = false;
                            if should_persist_sid {
                                entry.cli_session_id = Some(new_sid.clone());
                            }
                        }
                        if should_persist_sid {
                            let _ = manager
                                .storage
                                .update_bot_cli_session_id(&bot_id, Some(&new_sid));
                        }
                        s
                    }
                    Err(err) => {
                        {
                            let mut map = manager.bots.write().await;
                            if let Some(entry) = map.get_mut(&bot_id) {
                                entry.state.resuming = false;
                            }
                        }
                        if err.starts_with("ACP_MODEL_ERROR:") {
                            let clean = err.trim_start_matches("ACP_MODEL_ERROR:").trim();
                            let queued_count = {
                                let map = manager.bots.read().await;
                                map.get(&bot_id)
                                    .map(|e| e.state.queued_prompts.len())
                                    .unwrap_or(0)
                            };
                            warn!(
                                "ACP model selection rejected for {:?} (bot {}, queued={}): {}",
                                runtime, bot_id, queued_count, clean
                            );
                            let queue_note = if queued_count > 0 {
                                format!(" ({queued_count} queued message(s) remain paused — switch to a supported model and resend or clear queue)")
                            } else {
                                String::new()
                            };
                            manager
                                .push_step(
                                    &bot_id,
                                    "error",
                                    format!("Model switch rejected by ACP: {clean}{queue_note}"),
                                    Some(BotStatus::Error),
                                    Some(format!("Model error: {}", truncate(clean, 80))),
                                )
                                .await;
                            return;
                        }
                        warn!(
                            "ACP connect failed for {:?} (bot {}), falling back cleanly: {}",
                            runtime, bot_id, err
                        );
                        if supports_structured_headless(&runtime, custom_cmd.as_deref()) {
                            manager.spawn_structured_turn(
                                bot_id,
                                runtime,
                                model,
                                sandbox_mode,
                                workdir,
                                prompt,
                            );
                        } else {
                            manager
                                .dispatch_pty_turn(
                                    &bot_id,
                                    &runtime,
                                    model.as_deref(),
                                    sandbox_mode,
                                    &workdir,
                                    custom_cmd.as_deref(),
                                    &prompt,
                                    is_initial_launch,
                                )
                                .await;
                        }
                        return;
                    }
                },
            };

            // 2. Start `session/prompt` turn
            let (mut event_rx, mut done_rx) = match session.start_prompt(&prompt) {
                Ok(pair) => pair,
                Err(err) => {
                    warn!("ACP start_prompt failed for {bot_id}: {err}");
                    if let Some(entry) = manager.bots.write().await.get_mut(&bot_id) {
                        entry.acp = None;
                    }
                    if supports_structured_headless(&runtime, custom_cmd.as_deref()) {
                        manager.spawn_structured_turn(
                            bot_id,
                            runtime,
                            model,
                            sandbox_mode,
                            workdir,
                            prompt,
                        );
                    } else {
                        manager
                            .push_step(
                                &bot_id,
                                "error",
                                err.clone(),
                                Some(BotStatus::Error),
                                Some(truncate(&err, 80)),
                            )
                            .await;
                    }
                    return;
                }
            };

            let mut thought_buf = String::new();
            let mut message_buf = String::new();
            let mut emitted_any_reply = false;
            let mut last_draft_emit = std::time::Instant::now()
                .checked_sub(std::time::Duration::from_millis(200))
                .unwrap_or_else(std::time::Instant::now);
            let mut turn_result: Option<Result<serde_json::Value, String>> = None;
            let acp_idle_timeout =
                std::time::Duration::from_secs(manager.acp_idle_timeout_secs() as u64);
            let idle_sleep = tokio::time::sleep(acp_idle_timeout);
            tokio::pin!(idle_sleep);

            loop {
                tokio::select! {
                    maybe_ev = event_rx.recv() => {
                        idle_sleep.as_mut().reset(tokio::time::Instant::now() + acp_idle_timeout);
                        match maybe_ev {
                            Some(AcpTurnEvent::ThoughtChunk(chunk)) => {
                                thought_buf.push_str(&chunk);
                                let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                                    bot_id: bot_id.clone(),
                                    chunk,
                                });
                                if last_draft_emit.elapsed() >= std::time::Duration::from_millis(120) {
                                    manager
                                        .update_stream_draft(
                                            &bot_id,
                                            Some(thought_buf.clone()),
                                            if message_buf.is_empty() { None } else { Some(message_buf.clone()) },
                                            None,
                                        )
                                        .await;
                                    last_draft_emit = std::time::Instant::now();
                                }
                            }
                            Some(AcpTurnEvent::MessageChunk(chunk)) => {
                                if !thought_buf.trim().is_empty() {
                                    let t = std::mem::take(&mut thought_buf);
                                    manager
                                        .push_step(
                                            &bot_id,
                                            "thinking",
                                            t.trim().to_string(),
                                            Some(BotStatus::Coding),
                                            Some("Responding…".into()),
                                        )
                                        .await;
                                }
                                message_buf.push_str(&chunk);
                                let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                                    bot_id: bot_id.clone(),
                                    chunk,
                                });
                                if last_draft_emit.elapsed() >= std::time::Duration::from_millis(120) {
                                    manager
                                        .update_stream_draft(
                                            &bot_id,
                                            None,
                                            Some(message_buf.clone()),
                                            None,
                                        )
                                        .await;
                                    last_draft_emit = std::time::Instant::now();
                                }
                            }
                            Some(AcpTurnEvent::TokenUsage(tokens)) => {
                                manager
                                    .update_stream_draft(
                                        &bot_id,
                                        if thought_buf.is_empty() { None } else { Some(thought_buf.clone()) },
                                        if message_buf.is_empty() { None } else { Some(message_buf.clone()) },
                                        Some(tokens),
                                    )
                                    .await;
                            }
                            Some(AcpTurnEvent::ToolCall { tool_call_id, title, kind, status, raw_input }) => {
                                if !thought_buf.trim().is_empty() {
                                    let t = std::mem::take(&mut thought_buf);
                                    manager
                                        .push_step(
                                            &bot_id,
                                            "thinking",
                                            t.trim().to_string(),
                                            Some(BotStatus::Coding),
                                            None,
                                        )
                                        .await;
                                }
                                let is_subagent = title.eq_ignore_ascii_case("subagent")
                                    || title.eq_ignore_ascii_case("task")
                                    || kind.as_deref() == Some("subagent");
                                if is_subagent {
                                    let sub_name = raw_input
                                        .as_ref()
                                        .and_then(|v| v.get("description").and_then(|d| d.as_str()))
                                        .unwrap_or(&title)
                                        .to_string();
                                    let sub_goal = raw_input
                                        .as_ref()
                                        .and_then(|v| v.get("prompt").and_then(|p| p.as_str()))
                                        .unwrap_or(&sub_name)
                                        .to_string();
                                    let completed = matches!(
                                        status.as_deref(),
                                        Some("completed") | Some("done") | Some("failed") | Some("error")
                                    );
                                    let failed = matches!(status.as_deref(), Some("failed") | Some("error"));
                                    manager
                                        .sync_native_subagent_task(
                                            &bot_id,
                                            ParsedSubagentTask {
                                                call_id: tool_call_id.clone(),
                                                name: sub_name.clone(),
                                                goal: sub_goal,
                                                summary: Some(sub_name),
                                                completed,
                                                failed,
                                            },
                                        )
                                        .await;
                                }
                                let status_tag = status
                                    .as_deref()
                                    .map(|s| format!(" [{s}]"))
                                    .unwrap_or_default();
                                manager
                                    .push_step(
                                        &bot_id,
                                        "tool",
                                        format!("{title}{status_tag}"),
                                        Some(BotStatus::Coding),
                                        Some(truncate(&title, 64)),
                                    )
                                    .await;
                            }
                            Some(AcpTurnEvent::PermissionRequested { summary }) => {
                                let mut map = manager.bots.write().await;
                                if let Some(entry) = map.get_mut(&bot_id) {
                                    entry.state.status = BotStatus::NeedsInput;
                                    entry.state.summary = summary.clone();
                                    entry.state.pending_approval = Some(PendingApproval {
                                        prompt: summary.clone(),
                                        approve_input: "y".into(),
                                        deny_input: "n".into(),
                                    });
                                    entry.state.updated_at = Utc::now();
                                    let snap = entry.state.clone();
                                    manager.persist_bot(&snap);
                                    let _ = manager.events.send(ServerEvent::BotUpdated { bot: snap });
                                }
                            }
                            Some(AcpTurnEvent::StderrChunk(line)) => {
                                let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                                    bot_id: bot_id.clone(),
                                    chunk: format!("{line}\r\n"),
                                });
                            }
                            None => {
                                // `event_tx` is dropped right after `done_tx.send(outcome)`.
                                // Always read `done_rx` so we never lose the turn result when
                                // `select!` polls `event_rx` before `done_rx`.
                                if turn_result.is_none() {
                                    turn_result = Some(
                                        done_rx
                                            .await
                                            .unwrap_or_else(|_| Err("ACP turn channel closed".into())),
                                    );
                                }
                                break;
                            }
                        }
                    }
                    res = &mut done_rx => {
                        turn_result = Some(res.unwrap_or_else(|_| Err("ACP turn channel closed".into())));
                        // Drain any remaining buffered events
                        while let Ok(ev) = event_rx.try_recv() {
                            match ev {
                                AcpTurnEvent::ThoughtChunk(c) => thought_buf.push_str(&c),
                                AcpTurnEvent::MessageChunk(c) => message_buf.push_str(&c),
                                AcpTurnEvent::TokenUsage(t) => {
                                    manager.update_stream_draft(&bot_id, None, None, Some(t)).await;
                                }
                                _ => {}
                            }
                        }
                        break;
                    }
                    _ = &mut idle_sleep => {
                        let waiting_for_user = {
                            let map = manager.bots.read().await;
                            map.get(&bot_id)
                                .is_some_and(|e| e.state.status == BotStatus::NeedsInput)
                        };
                        if waiting_for_user {
                            idle_sleep.as_mut().reset(tokio::time::Instant::now() + acp_idle_timeout);
                            continue;
                        }
                        warn!("ACP session stalled for {}s on bot {bot_id}; terminating", acp_idle_timeout.as_secs());
                        if let Some(entry) = manager.bots.write().await.get_mut(&bot_id) {
                            if let Some(stale) = entry.acp.take() {
                                stale.terminate();
                            }
                        }
                        turn_result = Some(Err(format!(
                            "ACP session stalled (no output for {}s) — terminated",
                            acp_idle_timeout.as_secs()
                        )));
                        break;
                    }
                }
            }

            // Clear live streaming draft before persisting final steps
            manager.update_stream_draft(&bot_id, None, None, None).await;

            if !thought_buf.trim().is_empty() {
                manager
                    .push_step(&bot_id, "thinking", thought_buf.trim().to_string(), None, None)
                    .await;
            }
            if !message_buf.trim().is_empty() {
                emitted_any_reply = true;
                let reply_text = message_buf.trim().to_string();
                manager
                    .push_step(
                        &bot_id,
                        "bot",
                        reply_text.clone(),
                        None,
                        Some(truncate(&reply_text, 80)),
                    )
                    .await;
            }

            match turn_result.unwrap_or_else(|| Err("ACP stream closed unexpectedly".into())) {
                Ok(res_val) => {
                    if let Some(tokens) = res_val
                        .pointer("/usage/totalTokens")
                        .or_else(|| res_val.pointer("/usage/total_tokens"))
                        .or_else(|| res_val.pointer("/_meta/totalTokens"))
                        .and_then(|v| v.as_u64())
                        .filter(|&n| n > 0)
                    {
                        manager
                            .update_stream_draft(&bot_id, None, None, Some(tokens))
                            .await;
                    }
                    manager.finalize_native_subagent_tasks(&bot_id, true).await;
                    let mut should_schedule = false;
                    {
                        let mut map = manager.bots.write().await;
                        if let Some(entry) = map.get_mut(&bot_id) {
                            if entry.state.status != BotStatus::Error {
                                entry.state.status = BotStatus::Done;
                                entry.state.pending_approval = None;
                                entry.state.streaming_thought = None;
                                entry.state.streaming_reply = None;
                                entry.state.updated_at = Utc::now();
                                let snap = entry.state.clone();
                                manager.persist_bot(&snap);
                                let _ = manager.events.send(ServerEvent::BotUpdated { bot: snap });
                                should_schedule = true;
                            }
                        }
                    }
                    let _ = manager.get_diff(&bot_id).await;
                    manager.settle_worker_turn_end(&bot_id, true, None).await;
                    if should_schedule {
                        manager.schedule_queued_bots().await;
                    }
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
                Err(err) => {
                    manager.finalize_native_subagent_tasks(&bot_id, false).await;
                    if !session.is_alive() {
                        if let Some(entry) = manager.bots.write().await.get_mut(&bot_id) {
                            entry.acp = None;
                        }
                    }
                    if !emitted_any_reply {
                        manager
                            .push_step(
                                &bot_id,
                                "error",
                                err.clone(),
                                Some(BotStatus::Error),
                                Some(truncate(&err, 80)),
                            )
                            .await;
                    } else {
                        // Even if a partial/full reply was already emitted, always settle
                        // status out of `Coding`/`Thinking` so the UI never stays stuck in Working.
                        let mut map = manager.bots.write().await;
                        if let Some(entry) = map.get_mut(&bot_id) {
                            entry.state.status = BotStatus::Error;
                            entry.state.pending_approval = None;
                            entry.state.streaming_thought = None;
                            entry.state.streaming_reply = None;
                            entry.state.summary = truncate(&err, 80);
                            entry.state.updated_at = Utc::now();
                            let snap = entry.state.clone();
                            manager.persist_bot(&snap);
                            let _ = manager.events.send(ServerEvent::BotUpdated { bot: snap });
                        }
                    }
                    manager
                        .settle_worker_turn_end(&bot_id, false, Some(err))
                        .await;
                    manager.schedule_queued_bots().await;
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
            }
        });
    }

}
