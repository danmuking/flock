use super::*;

impl BotManager {
    /// Executes a single turn for CLIs that support structured JSONL streaming (`cursor-agent`,
    /// `claude`, `codex`), automatically capturing and resuming the CLI's session/thread ID
    /// across multi-turn conversations.
    pub(super) fn spawn_structured_turn(
        &self,
        bot_id: String,
        runtime: AgentRuntime,
        model: Option<String>,
        sandbox_mode: SandboxMode,
        workdir: PathBuf,
        prompt: String,
    ) {
        let manager = self.clone();
        tokio::spawn(async move {
            let (existing_session_id, reasoning_effort, coordinator_mode, bot_name, is_top_level) = {
                let map = manager.bots.read().await;
                map.get(&bot_id)
                    .map(|e| {
                        (
                            e.cli_session_id.clone(),
                            e.state.reasoning_effort,
                            e.state.coordinator_mode,
                            e.state.name.clone(),
                            e.state.parent_bot_id.is_none(),
                        )
                    })
                    .unwrap_or((
                        None,
                        crate::protocol::ReasoningEffort::Auto,
                        CoordinatorMode::Direct,
                        String::new(),
                        false,
                    ))
            };

            let coordinator_system_prompt = if is_top_level {
                build_coordinator_system_prompt(
                    &bot_id,
                    &bot_name,
                    coordinator_mode,
                    manager.daemon_port,
                )
            } else {
                None
            };

            let all_mcp = manager.list_mcp_servers();
            let filtered_mcp = crate::extensions::filter_host_mcp_servers_for_runtime(
                &all_mcp, &runtime, &workdir,
            );
            let mcp_config_path =
                crate::extensions::write_worktree_mcp_config(&workdir, &filtered_mcp);

            let (program, args) = build_structured_cli_invocation(
                &runtime,
                model.as_deref(),
                existing_session_id.as_deref(),
                sandbox_mode,
                reasoning_effort,
                coordinator_mode,
                coordinator_system_prompt.as_deref(),
                mcp_config_path.as_deref(),
                &filtered_mcp,
                &prompt,
            );

            let resolved = crate::runtimes::find_binary(&program);
            let exec_bin = match resolved {
                Some(p) => p.display().to_string(),
                None => {
                    manager
                        .push_step(
                            &bot_id,
                            "error",
                            format!(
                                "CLI `{program}` was not found on PATH. Install it from Settings → Agent CLIs and click Refresh."
                            ),
                            Some(BotStatus::Error),
                            Some(format!("CLI `{program}` not installed")),
                        )
                        .await;
                    return;
                }
            };

            let mut cmd = build_std_command(
                &exec_bin,
                &args,
                &workdir,
                sandbox_mode,
                &bot_id,
                manager.daemon_port,
            );
            cmd.stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

            let (line_tx, mut line_rx) =
                tokio::sync::mpsc::unbounded_channel::<ParsedStructuredLine>();
            let bot_id_bg = bot_id.clone();
            let mgr_bg = manager.clone();

            let reader_handle =
                tokio::task::spawn_blocking(move || -> Result<(bool, String), String> {
                    let mut child = cmd
                        .spawn()
                        .map_err(|e| format!("Failed to spawn `{exec_bin}`: {e}"))?;

                    let stdout = child
                        .stdout
                        .take()
                        .ok_or_else(|| "Failed to capture CLI stdout".to_string())?;
                    let mut stderr = child.stderr.take();

                    let stderr_handle = std::thread::spawn(move || {
                        let mut buf = String::new();
                        if let Some(mut pipe) = stderr.take() {
                            let _ = pipe.read_to_string(&mut buf);
                        }
                        buf
                    });

                    let reader = BufReader::new(stdout);
                    for line_res in reader.lines() {
                        let Ok(line) = line_res else { break };
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }

                        let _ = mgr_bg.events.send(ServerEvent::BotTerminalChunk {
                            bot_id: bot_id_bg.clone(),
                            chunk: format!("{line}\r\n"),
                        });

                        let parsed = parse_structured_cli_line(trimmed);
                        let _ = line_tx.send(parsed);
                    }

                    drop(line_tx);
                    let status = child
                        .wait()
                        .map_err(|e| format!("Failed waiting for CLI exit: {e}"))?;
                    let stderr_text = stderr_handle.join().unwrap_or_default();
                    Ok((status.success(), strip_ansi_basic(&stderr_text)))
                });

            // Consume every parsed CLI event strictly in-order BEFORE awaiting process exit,
            // preventing late tasks from overwriting `BotStatus::Done` back to `Coding`/`Thinking`.
            let mut emitted_bot_reply = false;
            let mut last_assistant_text = String::new();
            while let Some(parsed) = line_rx.recv().await {
                if let Some(sid) = parsed.session_id {
                    if crate::protocol::is_safe_cli_session_id(&sid) {
                        let mut map = manager.bots.write().await;
                        if let Some(entry) = map.get_mut(&bot_id) {
                            entry.cli_session_id = Some(sid.clone());
                        }
                        let _ = manager
                            .storage
                            .update_bot_cli_session_id(&bot_id, Some(&sid));
                    }
                }

                if let Some(thought) = parsed.thinking_text {
                    manager.append_thinking_chunk(&bot_id, thought).await;
                }

                if let Some(subtask) = parsed.subagent_task {
                    manager.sync_native_subagent_task(&bot_id, subtask).await;
                }

                if let Some(tool_msg) = parsed.tool_activity {
                    manager
                        .push_step(
                            &bot_id,
                            "tool",
                            tool_msg.clone(),
                            Some(BotStatus::Coding),
                            Some(truncate(&tool_msg, 80)),
                        )
                        .await;
                }

                if let Some(err_msg) = parsed.error_text {
                    emitted_bot_reply = true;
                    manager
                        .push_step(
                            &bot_id,
                            "error",
                            err_msg.clone(),
                            Some(BotStatus::Error),
                            Some(truncate(&err_msg, 80)),
                        )
                        .await;
                }

                if let Some(tokens) = parsed.usage_tokens {
                    manager
                        .update_stream_draft(&bot_id, None, None, Some(tokens))
                        .await;
                }

                if let Some(reply_text) = parsed.assistant_text {
                    let clean = reply_text.trim().to_string();
                    if !clean.is_empty() && clean != last_assistant_text {
                        last_assistant_text = clean.clone();
                        emitted_bot_reply = true;
                        manager
                            .push_step(
                                &bot_id,
                                "bot",
                                clean.clone(),
                                Some(BotStatus::Thinking),
                                Some(truncate(&clean, 80)),
                            )
                            .await;
                    }
                }
            }

            let result = reader_handle.await.map(|r| {
                r.map(|(ok, stderr_text)| (ok, stderr_text, emitted_bot_reply))
            });

            match result {
                Ok(Ok((ok, stderr_text, emitted_reply))) => {
                    if !stderr_text.trim().is_empty() {
                        let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                            bot_id: bot_id.clone(),
                            chunk: format!("{stderr_text}\r\n"),
                        });
                    }
                    manager.finalize_native_subagent_tasks(&bot_id, ok).await;
                    if !ok {
                        let msg = if stderr_text.trim().is_empty() {
                            "CLI exited with a non-zero status without output.".to_string()
                        } else {
                            stderr_text.trim().to_string()
                        };
                        if !emitted_reply {
                            manager
                                .push_step(
                                    &bot_id,
                                    "error",
                                    msg.clone(),
                                    Some(BotStatus::Error),
                                    Some(truncate(&msg, 80)),
                                )
                                .await;
                        } else {
                            let mut map = manager.bots.write().await;
                            if let Some(entry) = map.get_mut(&bot_id) {
                                entry.state.status = BotStatus::Error;
                                entry.state.streaming_thought = None;
                                entry.state.streaming_reply = None;
                                entry.state.updated_at = Utc::now();
                                let snapshot = entry.state.clone();
                                manager.persist_bot(&snapshot);
                                let _ = manager
                                    .events
                                    .send(ServerEvent::BotUpdated { bot: snapshot });
                            }
                        }
                        manager
                            .settle_worker_turn_end(&bot_id, false, Some(msg))
                            .await;
                        manager.schedule_queued_bots().await;
                    } else {
                        let mut should_schedule = false;
                        {
                            let mut map = manager.bots.write().await;
                            if let Some(entry) = map.get_mut(&bot_id) {
                                if entry.state.status != BotStatus::Error {
                                    entry.state.status = BotStatus::Done;
                                    entry.state.streaming_thought = None;
                                    entry.state.streaming_reply = None;
                                    entry.state.updated_at = Utc::now();
                                    let snapshot = entry.state.clone();
                                    manager.persist_bot(&snapshot);
                                    let _ = manager
                                        .events
                                        .send(ServerEvent::BotUpdated { bot: snapshot });
                                    should_schedule = true;
                                }
                            }
                        }
                        let _ = manager.get_diff(&bot_id).await;
                        manager.settle_worker_turn_end(&bot_id, true, None).await;
                        if should_schedule {
                            manager.schedule_queued_bots().await;
                        }
                    }
                    // Drain next queued prompt or parked orchestration mail
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
                Ok(Err(err)) => {
                    manager.finalize_native_subagent_tasks(&bot_id, false).await;
                    manager
                        .push_step(
                            &bot_id,
                            "error",
                            err.clone(),
                            Some(BotStatus::Error),
                            Some(truncate(&err, 80)),
                        )
                        .await;
                    manager
                        .settle_worker_turn_end(&bot_id, false, Some(err))
                        .await;
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
                Err(join_err) => {
                    let err_msg = format!("CLI runner task panicked: {join_err}");
                    manager.finalize_native_subagent_tasks(&bot_id, false).await;
                    manager
                        .push_step(
                            &bot_id,
                            "error",
                            err_msg.clone(),
                            Some(BotStatus::Error),
                            Some("CLI runner failed".into()),
                        )
                        .await;
                    manager
                        .settle_worker_turn_end(&bot_id, false, Some(err_msg))
                        .await;
                    manager.drain_next_queued_or_mailbox(&bot_id).await;
                }
            }
        });
    }

}
