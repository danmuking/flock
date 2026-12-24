use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// High-level lifecycle status of a Bot shown in the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BotStatus {
    Idle,
    Thinking,
    Coding,
    InspectingUi,
    NeedsInput,
    Done,
    Error,
}

/// Supported backing agent runtime for a Bot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentRuntime {
    ClaudeCode,
    Codex,
    Shell,
    /// Built-in lightweight simulator so the UI & annotation loop can be tested without external CLIs.
    Simulated,
}

impl Default for AgentRuntime {
    fn default() -> Self {
        Self::Simulated
    }
}

/// Normalized bounding box (0.0..=1.0) drawn on top of a Bot's live browser viewport.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Visual feedback created by the user drawing a box/pin on the Bot's live preview.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisualAnnotation {
    pub id: String,
    pub rect: NormalizedRect,
    pub note: String,
    pub url: Option<String>,
    pub selector: Option<String>,
    pub created_at: DateTime<Utc>,
}

/// Compact human-readable timeline step (replaces noisy raw terminal walls by default).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BotTimelineStep {
    pub id: String,
    pub kind: String, // "user" | "bot" | "annotation" | "system" | "guard"
    pub text: String,
    pub timestamp: DateTime<Utc>,
}

/// Core Bot state synchronized to the Electron/Web UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BotState {
    pub id: String,
    pub name: String,
    pub goal: String,
    pub runtime: AgentRuntime,
    pub status: BotStatus,
    /// Single-line distilled status shown on the Bot Wall card.
    pub summary: String,
    /// Project root requested by the user.
    pub repo_path: String,
    /// Actual isolated working directory (auto-managed git worktree or repo_path).
    pub workdir: String,
    pub branch: Option<String>,
    /// Live browser URL rendered inside the Bot's viewport.
    pub preview_url: String,
    /// Optional CDP WebSocket endpoint if attached to a live Chromium/Electron target.
    pub cdp_endpoint: Option<String>,
    pub steps: Vec<BotTimelineStep>,
    pub annotations: Vec<VisualAnnotation>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Request payload from UI to create a new Bot.
#[derive(Debug, Clone, Deserialize)]
pub struct CreateBotRequest {
    pub name: Option<String>,
    pub goal: String,
    pub runtime: Option<AgentRuntime>,
    pub repo_path: Option<String>,
    pub preview_url: Option<String>,
    pub command: Option<String>,
}

/// Incoming client commands over WebSocket.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientCommand {
    Ping,
    CreateBot {
        request: CreateBotRequest,
    },
    SendMessage {
        bot_id: String,
        text: String,
    },
    SendAnnotation {
        bot_id: String,
        rect: NormalizedRect,
        note: String,
        url: Option<String>,
        selector: Option<String>,
    },
    SetPreviewUrl {
        bot_id: String,
        url: String,
    },
    StopBot {
        bot_id: String,
    },
    RemoveBot {
        bot_id: String,
    },
}

/// Outgoing server events broadcast over WebSocket.
#[allow(dead_code)]
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerEvent {
    Pong,
    Snapshot {
        bots: Vec<BotState>,
    },
    BotUpdated {
        bot: BotState,
    },
    BotTerminalChunk {
        bot_id: String,
        chunk: String,
    },
    BotRemoved {
        bot_id: String,
    },
    Error {
        message: String,
    },
}
