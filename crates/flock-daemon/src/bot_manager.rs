use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};

use chrono::Utc;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use tokio::sync::{broadcast, RwLock};
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::guard::{evaluate_command, GuardDecision};
use crate::protocol::{
    AgentRuntime, BotState, BotStatus, BotTimelineStep, CreateBotRequest, NormalizedRect,
    ServerEvent, VisualAnnotation,
};
use crate::vision::format_annotation_prompt;
use crate::workspace::{cleanup_workspace, provision_workspace};

struct LiveBotEntry {
    state: BotState,
    is_worktree: bool,
    pty_writer: Option<Arc<StdMutex<Box<dyn Write + Send>>>>,
}

#[derive(Clone)]
pub struct BotManager {
    bots: Arc<RwLock<HashMap<String, LiveBotEntry>>>,
    events: broadcast::Sender<ServerEvent>,
}

impl BotManager {
    pub fn new() -> Self {
        let (events, _) = broadcast::channel(512);
        Self {
            bots: Arc::new(RwLock::new(HashMap::new())),
            events,
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ServerEvent> {
        self.events.subscribe()
    }

    pub async fn list_bots(&self) -> Vec<BotState> {
        let map = self.bots.read().await;
        let mut list: Vec<BotState> = map.values().map(|e| e.state.clone()).collect();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    }

    pub async fn create_bot(&self, req: CreateBotRequest) -> Result<BotState, String> {
        let bot_id = Uuid::new_v4().to_string();
        let short_id = &bot_id[..6];
        let name = req
            .name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("Bot-{short_id}"));

        let runtime = req.runtime.unwrap_or_default();
        let repo_path = req
            .repo_path
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                std::env::current_dir()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|_| ".".to_string())
            });

        let preview_url = req
            .preview_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "about:blank".to_string());

        let isolated = provision_workspace(&PathBuf::from(&repo_path), &bot_id);
        let now = Utc::now();

        let initial_step = BotTimelineStep {
            id: Uuid::new_v4().to_string(),
            kind: "user".to_string(),
            text: req.goal.clone(),
            timestamp: now,
        };

        let bot_state = BotState {
            id: bot_id.clone(),
            name,
            goal: req.goal.clone(),
            runtime: runtime.clone(),
            status: BotStatus::Thinking,
            summary: format!("Starting task: {}", truncate(&req.goal, 64)),
            repo_path: repo_path.clone(),
            workdir: isolated.workdir.to_string_lossy().to_string(),
            branch: isolated.branch,
            preview_url,
            cdp_endpoint: None,
            steps: vec![initial_step],
            annotations: vec![],
            created_at: now,
            updated_at: now,
        };

        let pty_writer = match runtime {
            AgentRuntime::Simulated => None,
            AgentRuntime::ClaudeCode | AgentRuntime::Codex | AgentRuntime::Shell => {
                let cmd_line = req.command.unwrap_or_else(|| match runtime {
                    AgentRuntime::ClaudeCode => "claude".to_string(),
                    AgentRuntime::Codex => "codex".to_string(),
                    AgentRuntime::Shell => std::env::var("SHELL").unwrap_or_else(|_| "bash".into()),
                    AgentRuntime::Simulated => String::new(),
                });

                match self.spawn_pty_process(&bot_id, &isolated.workdir, &cmd_line) {
                    Ok(writer) => Some(writer),
                    Err(err) => {
                        warn!("PTY spawn failed for {bot_id}: {err}; falling back to simulated");
                        None
                    }
                }
            }
        };

        {
            let mut map = self.bots.write().await;
            map.insert(
                bot_id.clone(),
                LiveBotEntry {
                    state: bot_state.clone(),
                    is_worktree: isolated.is_worktree,
                    pty_writer: pty_writer.clone(),
                },
            );
        }

        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: bot_state.clone(),
        });

        // Kick off initial goal either through PTY or simulated loop
        if let Some(writer) = pty_writer {
            if let Ok(mut guard) = writer.lock() {
                let _ = writeln!(guard, "{}", req.goal);
                let _ = guard.flush();
            }
        } else {
            self.spawn_simulated_turn(bot_id.clone(), req.goal.clone());
        }

        info!("Created bot {} ({:?})", bot_state.id, bot_state.runtime);
        Ok(bot_state)
    }

    pub async fn send_message(&self, bot_id: &str, text: String) -> Result<(), String> {
        if let GuardDecision::Block { reason } = evaluate_command(&text) {
            self.push_step(bot_id, "guard", format!("Blocked: {reason}"), Some(BotStatus::NeedsInput), Some(reason.clone()))
                .await;
            return Err(reason);
        }

        let writer = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
            let now = Utc::now();
            entry.state.steps.push(BotTimelineStep {
                id: Uuid::new_v4().to_string(),
                kind: "user".to_string(),
                text: text.clone(),
                timestamp: now,
            });
            entry.state.status = BotStatus::Thinking;
            entry.state.summary = format!("Processing: {}", truncate(&text, 60));
            entry.state.updated_at = now;
            let snapshot = entry.state.clone();
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
            entry.pty_writer.clone()
        };

        if let Some(writer) = writer {
            if let Ok(mut guard) = writer.lock() {
                let _ = writeln!(guard, "{text}");
                let _ = guard.flush();
            }
        } else {
            self.spawn_simulated_turn(bot_id.to_string(), text);
        }

        Ok(())
    }

    pub async fn send_annotation(
        &self,
        bot_id: &str,
        rect: NormalizedRect,
        note: String,
        url: Option<String>,
        selector: Option<String>,
    ) -> Result<VisualAnnotation, String> {
        let now = Utc::now();
        let annotation = VisualAnnotation {
            id: Uuid::new_v4().to_string(),
            rect,
            note: note.clone(),
            url,
            selector,
            created_at: now,
        };

        let formatted_prompt = format_annotation_prompt(&annotation);

        let writer = {
            let mut map = self.bots.write().await;
            let entry = map
                .get_mut(bot_id)
                .ok_or_else(|| format!("Bot not found: {bot_id}"))?;

            entry.state.annotations.push(annotation.clone());
            entry.state.steps.push(BotTimelineStep {
                id: Uuid::new_v4().to_string(),
                kind: "annotation".to_string(),
                text: format!("Pinned UI feedback: {}", note.trim()),
                timestamp: now,
            });
            entry.state.status = BotStatus::InspectingUi;
            entry.state.summary = format!("Inspecting highlighted UI: {}", truncate(&note, 52));
            entry.state.updated_at = now;
            let snapshot = entry.state.clone();
            let _ = self.events.send(ServerEvent::BotUpdated { bot: snapshot });
            entry.pty_writer.clone()
        };

        if let Some(writer) = writer {
            if let Ok(mut guard) = writer.lock() {
                let _ = writeln!(guard, "{formatted_prompt}");
                let _ = guard.flush();
            }
        } else {
            self.spawn_simulated_visual_fix(bot_id.to_string(), note);
        }

        Ok(annotation)
    }

    pub async fn set_preview_url(&self, bot_id: &str, url: String) -> Result<(), String> {
        let mut map = self.bots.write().await;
        let entry = map
            .get_mut(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        entry.state.preview_url = url;
        entry.state.updated_at = Utc::now();
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: entry.state.clone(),
        });
        Ok(())
    }

    pub async fn stop_bot(&self, bot_id: &str) -> Result<(), String> {
        let mut map = self.bots.write().await;
        let entry = map
            .get_mut(bot_id)
            .ok_or_else(|| format!("Bot not found: {bot_id}"))?;
        if let Some(writer) = &entry.pty_writer {
            if let Ok(mut guard) = writer.lock() {
                // Send Ctrl+C
                let _ = guard.write_all(&[0x03]);
                let _ = guard.flush();
            }
        }
        entry.state.status = BotStatus::Idle;
        entry.state.summary = "Paused by user".to_string();
        entry.state.updated_at = Utc::now();
        let _ = self.events.send(ServerEvent::BotUpdated {
            bot: entry.state.clone(),
        });
        Ok(())
    }

    pub async fn remove_bot(&self, bot_id: &str) -> Result<(), String> {
        let removed = {
            let mut map = self.bots.write().await;
            map.remove(bot_id)
        };

        if let Some(entry) = removed {
            cleanup_workspace(
                &PathBuf::from(&entry.state.repo_path),
                &PathBuf::from(&entry.state.workdir),
                entry.is_worktree,
            );
            let _ = self.events.send(ServerEvent::BotRemoved {
                bot_id: bot_id.to_string(),
            });
            Ok(())
        } else {
            Err(format!("Bot not found: {bot_id}"))
        }
    }

    fn spawn_pty_process(
        &self,
        bot_id: &str,
        workdir: &PathBuf,
        command_line: &str,
    ) -> Result<Arc<StdMutex<Box<dyn Write + Send>>>, String> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 36,
                cols: 120,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;

        let mut parts = command_line.split_whitespace();
        let program = parts.next().ok_or_else(|| "Empty command".to_string())?;
        let mut cmd = CommandBuilder::new(program);
        for arg in parts {
            cmd.arg(arg);
        }
        cmd.cwd(workdir);

        let _child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn `{program}`: {e}"))?;

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let writer_arc = Arc::new(StdMutex::new(writer));

        let manager = self.clone();
        let bot_id_owned = bot_id.to_string();
        let rt_handle = tokio::runtime::Handle::current();

        tokio::task::spawn_blocking(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
                        let clean = strip_ansi_basic(&chunk);
                        let _ = manager.events.send(ServerEvent::BotTerminalChunk {
                            bot_id: bot_id_owned.clone(),
                            chunk,
                        });
                        if let Some(line) = clean
                            .lines()
                            .map(str::trim)
                            .find(|l| l.len() > 4)
                        {
                            let summary = truncate(line, 72);
                            let bot_id_c = bot_id_owned.clone();
                            let mgr_c = manager.clone();
                            rt_handle.spawn(async move {
                                mgr_c.update_summary(&bot_id_c, BotStatus::Coding, summary).await;
                            });
                        }
                    }
                    Err(err) => {
                        error!("PTY read error for {bot_id_owned}: {err}");
                        break;
                    }
                }
            }
        });

        Ok(writer_arc)
    }

    async fn update_summary(&self, bot_id: &str, status: BotStatus, summary: String) {
        let mut map = self.bots.write().await;
        if let Some(entry) = map.get_mut(bot_id) {
            entry.state.status = status;
            entry.state.summary = summary;
            entry.state.updated_at = Utc::now();
            let _ = self.events.send(ServerEvent::BotUpdated {
                bot: entry.state.clone(),
            });
        }
    }

    async fn push_step(
        &self,
        bot_id: &str,
        kind: &str,
        text: String,
        status: Option<BotStatus>,
        summary: Option<String>,
    ) {
        let mut map = self.bots.write().await;
        if let Some(entry) = map.get_mut(bot_id) {
            let now = Utc::now();
            entry.state.steps.push(BotTimelineStep {
                id: Uuid::new_v4().to_string(),
                kind: kind.to_string(),
                text,
                timestamp: now,
            });
            if let Some(st) = status {
                entry.state.status = st;
            }
            if let Some(sum) = summary {
                entry.state.summary = sum;
            }
            entry.state.updated_at = now;
            let _ = self.events.send(ServerEvent::BotUpdated {
                bot: entry.state.clone(),
            });
        }
    }

    fn spawn_simulated_turn(&self, bot_id: String, goal: String) {
        let manager = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    format!("Analyzing codebase for: {}", truncate(&goal, 50)),
                    Some(BotStatus::Coding),
                    Some("Editing components and wiring state…".into()),
                )
                .await;

            tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    "Opened live browser viewport to verify layout and interactions.".into(),
                    Some(BotStatus::InspectingUi),
                    Some("Inspecting live preview UI…".into()),
                )
                .await;

            tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    "Changes verified in preview. Ready for your review or visual annotations.".into(),
                    Some(BotStatus::Done),
                    Some("Ready for review — draw on preview to refine".into()),
                )
                .await;
        });
    }

    fn spawn_simulated_visual_fix(&self, bot_id: String, note: String) {
        let manager = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    format!("Located UI element for feedback: \"{}\"", truncate(&note, 48)),
                    Some(BotStatus::Coding),
                    Some("Applying visual fix to source…".into()),
                )
                .await;

            tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
            manager
                .push_step(
                    &bot_id,
                    "bot",
                    "Hot-reloaded preview and verified highlighted region.".into(),
                    Some(BotStatus::Done),
                    Some("Visual fix applied — ready to verify".into()),
                )
                .await;
        });
    }
}

fn truncate(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn strip_ansi_basic(input: &str) -> String {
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
