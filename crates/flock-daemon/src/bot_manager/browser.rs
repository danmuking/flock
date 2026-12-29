use super::*;

impl BotManager {
    pub async fn send_annotation(
        &self,
        bot_id: &str,
        rect: NormalizedRect,
        note: String,
        url: Option<String>,
        explicit_selector: Option<String>,
    ) -> Result<VisualAnnotation, String> {
        let writer = self.ensure_pty_writer(bot_id).await?;

        let (cdp_opt, workdir) = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            (entry.cdp.clone(), PathBuf::from(&entry.state.workdir))
        };

        let mut resolved_selector = explicit_selector;
        let mut element_text = None;
        let mut screenshot_path = None;
        let mut console_errors = Vec::new();
        let mut resolved_url = url;

        let ann_id = Uuid::new_v4().to_string();

        if let Some(cdp) = cdp_opt {
            let cx = rect.x + rect.width / 2.0;
            let cy = rect.y + rect.height / 2.0;

            if resolved_selector.is_none() {
                let inspected = cdp.inspect_element_at(cx, cy).await;
                resolved_selector = inspected.selector;
                element_text = inspected.element_text;
            }

            if resolved_url.is_none() {
                resolved_url = Some(cdp.current_url().await);
            }

            console_errors = cdp.get_console_errors().await;

            if let Ok(b64) = cdp.capture_screenshot(80).await {
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                    let shots_dir = workdir.join(".flock").join("screenshots");
                    if std::fs::create_dir_all(&shots_dir).is_ok() {
                        let path = shots_dir.join(format!("{}.jpg", &ann_id[..8]));
                        if std::fs::write(&path, bytes).is_ok() {
                            screenshot_path = Some(path.to_string_lossy().to_string());
                        }
                    }
                }
                let _ = self.events.send(ServerEvent::BotViewportFrame {
                    bot_id: bot_id.to_string(),
                    mime: "image/jpeg".into(),
                    data_base64: b64,
                    url: resolved_url.clone().unwrap_or_default(),
                });
            }
        }

        let now = Utc::now();
        let annotation = VisualAnnotation {
            id: ann_id,
            rect,
            note: note.clone(),
            url: resolved_url,
            selector: resolved_selector.clone(),
            element_text,
            screenshot_path,
            console_errors,
            created_at: now,
        };

        let formatted_prompt = format_annotation_prompt(&annotation);
        let step_label = match &resolved_selector {
            Some(sel) => format!("Pinned `{sel}`: {}", note.trim()),
            None => format!("Pinned UI feedback: {}", note.trim()),
        };

        let step = BotTimelineStep {
            id: Uuid::new_v4().to_string(),
            kind: "annotation".to_string(),
            text: step_label,
            attachments: vec![],
            reply_to: None,
            timestamp: now,
        };

        {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;

            entry.state.annotations.push(annotation.clone());
            entry.state.steps.push(step.clone());
            entry.state.status = BotStatus::InspectingUi;
            entry.state.summary = format!("Inspecting highlighted UI: {}", truncate(&note, 52));
            entry.state.updated_at = now;
            let snapshot = entry.state.clone();
            let _ = self.storage.upsert_bot(&snapshot);
            let _ = self.storage.insert_step(bot_id, &step);
            let _ = self.storage.insert_annotation(bot_id, &annotation);
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
        }

        if let Some(writer) = writer {
            if let Ok(mut guard) = writer.lock() {
                let _ = writeln!(guard, "{formatted_prompt}");
                let _ = guard.flush();
            }
        } else {
            self.spawn_simulated_visual_fix(bot_id.to_string(), note, resolved_selector);
        }

        Ok(annotation)
    }

    pub async fn set_preview_url(&self, bot_id: &str, url: String) -> Result<(), String> {
        let cdp_opt = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            entry.state.preview_url = url.clone();
            entry.state.updated_at = Utc::now();
            let snapshot = entry.state.clone();
            let _ = self.storage.upsert_bot(&snapshot);
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
            entry.cdp.clone()
        };

        if let Some(cdp) = cdp_opt {
            cdp.navigate(&url).await?;
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            self.capture_and_broadcast_frame(bot_id, &cdp).await;
        } else if url.starts_with("http://") || url.starts_with("https://") || url.starts_with("data:") {
            let mgr = self.clone();
            let id_c = bot_id.to_string();
            let url_c = url.clone();
            tokio::spawn(async move {
                mgr.attach_cdp_session(&id_c, &url_c).await;
            });
        }

        Ok(())
    }

    pub async fn browser_interact(
        &self,
        bot_id: &str,
        action: BrowserAction,
    ) -> Result<Option<String>, String> {
        let cdp = {
            let map = self.bots.read().await;
            let entry = map
                .get(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            entry
                .cdp
                .clone()
                .ok_or_else(|| "No active CDP browser session attached to this Bot".to_string())?
        };

        match action {
            BrowserAction::Click { x, y } => cdp.click_at(x, y).await?,
            BrowserAction::Type { text } => cdp.type_text(&text).await?,
            BrowserAction::KeyPress { key } => cdp.press_key(&key).await?,
            BrowserAction::Scroll { delta_x, delta_y } => cdp.scroll(delta_x, delta_y).await?,
            BrowserAction::Reload => cdp.reload().await?,
            BrowserAction::Capture => {}
        }

        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        let frame = self.capture_and_broadcast_frame(bot_id, &cdp).await;
        Ok(frame)
    }

    pub async fn get_browser_errors(&self, bot_id: &str) -> Result<Vec<String>, String> {
        let map = self.bots.read().await;
        let entry = map
            .get(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        if let Some(cdp) = &entry.cdp {
            Ok(cdp.get_console_errors().await)
        } else {
            Ok(vec![])
        }
    }

    /// Adds a Bot-authored on-screen highlight overlay (Skydive guidance) and broadcasts it to UI.
    pub async fn add_bot_highlight(
        &self,
        bot_id: &str,
        rect: NormalizedRect,
        label: String,
        color: String,
    ) -> Result<BotOverlayHighlight, String> {
        let now = Utc::now();
        let highlight = BotOverlayHighlight {
            id: Uuid::new_v4().to_string(),
            rect,
            label: label.clone(),
            color,
            created_at: now,
        };

        let mut map = self.bots.write().await;
        let entry = map
            .get_mut(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        entry.state.bot_highlights.push(highlight.clone());
        if entry.state.bot_highlights.len() > 8 {
            entry.state.bot_highlights.remove(0);
        }
        entry.state.updated_at = now;
        let snapshot = entry.state.clone();
        let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
        Ok(highlight)
    }

    pub async fn clear_bot_highlights(&self, bot_id: &str) -> Result<(), String> {
        let mut map = self.bots.write().await;
        let entry = map
            .get_mut(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        entry.state.bot_highlights.clear();
        entry.state.updated_at = Utc::now();
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: entry.state.clone(),
        });
        Ok(())
    }

    pub async fn get_visual_trace(&self, bot_id: &str) -> Result<Vec<VisualTraceFrame>, String> {
        let map = self.bots.read().await;
        let entry = map
            .get(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        Ok(entry.trace.iter().cloned().collect())
    }

    async fn record_trace_frame(&self, bot_id: &str, data_base64: String, url: String) {
        let mut map = self.bots.write().await;
        if let Some(entry) = map.get_mut(bot_id) {
            let now = Utc::now();
            if let Some(last) = entry.trace.back() {
                if (now - last.captured_at).num_milliseconds() < 700 {
                    return;
                }
            }
            if entry.trace.len() >= 12 {
                entry.trace.pop_front();
            }
            entry.trace.push_back(VisualTraceFrame {
                mime: "image/jpeg".into(),
                data_base64,
                url,
                captured_at: now,
            });
        }
    }

    pub(super) async fn attach_cdp_session(&self, bot_id: &str, url: &str) {
        let events_tx = self.events.clone();
        let mgr_for_cb = self.clone();
        let bot_id_for_cb = bot_id.to_string();
        let rt_handle = tokio::runtime::Handle::current();

        let on_frame: FrameCallback = Arc::new(move |data_base64, page_url| {
            let _ = events_tx.send(ServerEvent::BotViewportFrame {
                bot_id: bot_id_for_cb.clone(),
                mime: "image/jpeg".into(),
                data_base64: data_base64.clone(),
                url: page_url.clone(),
            });
            let mgr_c = mgr_for_cb.clone();
            let id_c = bot_id_for_cb.clone();
            rt_handle.spawn(async move {
                mgr_c.record_trace_frame(&id_c, data_base64, page_url).await;
            });
        });

        match CdpSession::launch(bot_id, url, Some(on_frame)).await {
            Ok(session) => {
                let port = session.port;
                {
                    let mut map = self.bots.write().await;
                    if let Some(entry) = map.get_mut(bot_id) {
                        entry.cdp = Some(session.clone());
                        entry.state.cdp_connected = true;
                        entry.state.cdp_port = Some(port);
                        entry.state.updated_at = Utc::now();
                        let _ = self.events.send(ServerEvent::BotUpdated {
                            bot: entry.state.clone(),
                        });
                    } else {
                        session.shutdown().await;
                        return;
                    }
                }

                tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                self.capture_and_broadcast_frame(bot_id, &session).await;
            }
            Err(err) => {
                warn!("CDP launch skipped/failed for bot {bot_id}: {err}");
            }
        }
    }

    async fn capture_and_broadcast_frame(&self, bot_id: &str, cdp: &CdpSession) -> Option<String> {
        match cdp.capture_screenshot(68).await {
            Ok(b64) => {
                let url = cdp.current_url().await;
                self.record_trace_frame(bot_id, b64.clone(), url.clone())
                    .await;
                let _ = self.events.send(ServerEvent::BotViewportFrame {
                    bot_id: bot_id.to_string(),
                    mime: "image/jpeg".into(),
                    data_base64: b64.clone(),
                    url,
                });
                Some(b64)
            }
            Err(_) => None,
        }
    }

}
