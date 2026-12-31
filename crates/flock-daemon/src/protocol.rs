use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// High-level lifecycle status of a Bot shown in the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BotStatus {
    Queued,
    Idle,
    Thinking,
    Coding,
    InspectingUi,
    NeedsInput,
    Done,
    Cancelled,
    Error,
}

impl BotStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Idle => "idle",
            Self::Thinking => "thinking",
            Self::Coding => "coding",
            Self::InspectingUi => "inspecting_ui",
            Self::NeedsInput => "needs_input",
            Self::Done => "done",
            Self::Cancelled => "cancelled",
            Self::Error => "error",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "queued" => Self::Queued,
            "thinking" => Self::Thinking,
            "coding" => Self::Coding,
            "inspecting_ui" => Self::InspectingUi,
            "needs_input" => Self::NeedsInput,
            "done" => Self::Done,
            "cancelled" => Self::Cancelled,
            "error" => Self::Error,
            _ => Self::Idle,
        }
    }

    pub fn is_active(&self) -> bool {
        matches!(self, Self::Thinking | Self::Coding | Self::InspectingUi)
    }
}

/// Supported backing agent runtime for a Bot.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentRuntime {
    Antigravity,
    #[serde(rename = "codebuddy")]
    CodeBuddy,
    CursorCli,
    ClaudeCode,
    Codex,
    GeminiCli,
    OpenCode,
    Aider,
    Shell,
    /// Built-in lightweight simulator so the UI & annotation loop can be tested without external CLIs.
    #[default]
    Simulated,
}

impl AgentRuntime {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Antigravity => "antigravity",
            Self::CodeBuddy => "codebuddy",
            Self::CursorCli => "cursor_cli",
            Self::ClaudeCode => "claude_code",
            Self::Codex => "codex",
            Self::GeminiCli => "gemini_cli",
            Self::OpenCode => "open_code",
            Self::Aider => "aider",
            Self::Shell => "shell",
            Self::Simulated => "simulated",
        }
    }

    pub fn try_from_str(s: &str) -> Result<Self, String> {
        match s.trim().to_ascii_lowercase().as_str() {
            "antigravity" => Ok(Self::Antigravity),
            "codebuddy" => Ok(Self::CodeBuddy),
            "cursor_cli" | "cursor" => Ok(Self::CursorCli),
            "claude_code" | "claude" => Ok(Self::ClaudeCode),
            "codex" => Ok(Self::Codex),
            "gemini_cli" | "gemini" => Ok(Self::GeminiCli),
            "open_code" | "opencode" => Ok(Self::OpenCode),
            "aider" => Ok(Self::Aider),
            "shell" => Ok(Self::Shell),
            "simulated" => Ok(Self::Simulated),
            other => Err(format!("Unknown runtime '{other}'")),
        }
    }

    pub fn from_str(s: &str) -> Self {
        Self::try_from_str(s).unwrap_or(Self::Simulated)
    }
}

/// Execution permission policy applied to a Bot's Agent CLI inside its isolated Git worktree.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SandboxMode {
    /// CLI read-only / non-forced mode (headless CLIs like `cursor-agent -p` will reject Shell/Edit calls).
    #[serde(alias = "strict")]
    Standard,
    /// Native CLI auto-approve flags (`--force --approve-mcps`, `--dangerously-skip-permissions`, `--full-auto`) inside isolated Git worktree.
    #[default]
    AutoApprove,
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
    pub element_text: Option<String>,
    pub screenshot_path: Option<String>,
    pub console_errors: Vec<String>,
    pub created_at: DateTime<Utc>,
}

/// On-screen highlight box drawn BY the Bot to point out changes or guide the user (Skydive overlay).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BotOverlayHighlight {
    pub id: String,
    pub rect: NormalizedRect,
    pub label: String,
    pub color: String,
    pub created_at: DateTime<Utc>,
}

/// Captured CDP frame stored in the Bot's ring buffer for Visual Trace playback during Review.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisualTraceFrame {
    pub mime: String,
    pub data_base64: String,
    pub url: String,
    pub captured_at: DateTime<Utc>,
}

/// Image or file attachment attached to a user prompt in the Chat Composer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepAttachment {
    pub id: String,
    pub filename: String,
    pub mime_type: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
}

/// Automatic Git worktree snapshot taken before a user turn so the user can Rewind.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BotCheckpoint {
    pub id: String,
    pub step_id: String,
    pub label: String,
    pub commit_sha: String,
    pub created_at: DateTime<Utc>,
}

/// Payload for uploading an image attachment into a Bot's isolated `.flock/attachments/` folder.
#[derive(Debug, Clone, Deserialize)]
pub struct UploadAttachmentRequest {
    pub filename: String,
    pub mime_type: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadAttachmentResponse {
    pub id: String,
    pub filename: String,
    pub mime_type: String,
    pub path: String,
    pub rel_path: String,
    pub size_bytes: usize,
}

/// Compact human-readable timeline step (replaces noisy raw terminal walls by default).
/// A pending user prompt waiting in a Bot's serial turn queue.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QueuedPrompt {
    pub id: String,
    pub text: String,
    pub created_at: DateTime<Utc>,
}

/// Snapshot of a quoted historical message attached to a user reply (Orca-aligned).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct StepReplyTo {
    pub step_id: String,
    pub author_label: String,
    pub excerpt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BotTimelineStep {
    pub id: String,
    pub kind: String, // "user" | "bot" | "annotation" | "system" | "guard" | "approval" | "handoff"
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<StepAttachment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<StepReplyTo>,
    pub timestamp: DateTime<Utc>,
}

/// Pending interactive approval prompt detected from Claude Code / Codex CLI output.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingApproval {
    pub prompt: String,
    pub approve_input: String,
    pub deny_input: String,
}

/// Compact Git diff file entry for the minimal Review & Merge drawer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffFileStat {
    pub path: String,
    pub status: String, // "added" | "modified" | "deleted" | "renamed"
    pub additions: usize,
    pub deletions: usize,
}

/// Result of inspecting a Bot's isolated worktree changes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BotDiffSummary {
    pub bot_id: String,
    pub branch: Option<String>,
    pub files: Vec<DiffFileStat>,
    pub unified_diff: String,
    pub has_changes: bool,
}

/// Result of merging a Bot's worktree branch back into the main branch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeResult {
    pub bot_id: String,
    pub merged: bool,
    pub target_branch: String,
    pub commit_message: Option<String>,
    pub message: String,
}

/// Result of pushing a Bot's branch and opening a GitHub Pull Request via `gh`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrResult {
    pub bot_id: String,
    pub created: bool,
    pub url: Option<String>,
    pub branch: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreatePrRequest {
    pub title: Option<String>,
    pub body: Option<String>,
    #[serde(default)]
    pub draft: bool,
}

/// Resolved directory and Git branch info shown above the dialog composer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceGitInfo {
    pub path: String,
    pub folder_name: String,
    pub is_git_repo: bool,
    pub branch: Option<String>,
}

/// Result of running `.flock.json` setup or verify lifecycle hooks.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HookRunResult {
    pub ran: bool,
    pub passed: bool,
    pub commands: Vec<String>,
    pub output: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct VerifyBotRequest {
    #[serde(default = "default_true")]
    pub auto_fix: bool,
}

fn default_true() -> bool {
    true
}

/// Delegation role for top-level Lead Bots (default: Strict — Orca Manager architecture).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CoordinatorMode {
    /// Orca-Bot strict manager mode (default for top-level Lead Bots): never edit repo files,
    /// run builds/tests, or invoke CLI-internal subagents; enforce tool isolation and delegate
    /// 100% of repository execution to isolated Flock Worker Bots via `flock_spawn_bot`.
    #[default]
    Strict,
    /// Hybrid mode: delegate multi-file, investigative, parallel, or cross-model work
    /// to Worker Bots via `flock_spawn_bot`, while handling quick Q&A or read-only checks directly.
    CoordinatorFirst,
    /// Direct solo coder mode: do not inject coordinator delegation rules or tool restrictions.
    Direct,
}

impl CoordinatorMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            CoordinatorMode::CoordinatorFirst => "coordinator_first",
            CoordinatorMode::Strict => "strict",
            CoordinatorMode::Direct => "direct",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "coordinator_first" => CoordinatorMode::CoordinatorFirst,
            "direct" => CoordinatorMode::Direct,
            _ => CoordinatorMode::Strict,
        }
    }
}

/// Core Bot state synchronized to the Electron/Web UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BotState {
    pub id: String,
    /// Device node ID owning this Bot (`None` or `"hub"` = local Hub daemon; e.g. `"macbook-pro"` = remote Node).
    #[serde(default)]
    pub node_id: Option<String>,
    pub name: String,
    pub goal: String,
    pub runtime: AgentRuntime,
    #[serde(default)]
    pub model: Option<String>,
    pub sandbox_mode: SandboxMode,
    #[serde(default)]
    pub coordinator_mode: CoordinatorMode,
    pub status: BotStatus,
    /// Single-line distilled status shown on the Bot Wall card.
    pub summary: String,
    /// Optional Lead Bot ID when this Bot was spawned as a Worker in a swarm.
    pub parent_bot_id: Option<String>,
    /// Optional list of upstream Bot IDs that must reach `Done` before this Bot starts.
    pub depends_on: Vec<String>,
    /// Project root requested by the user.
    pub repo_path: String,
    /// Actual isolated working directory (auto-managed git worktree or repo_path).
    pub workdir: String,
    pub branch: Option<String>,
    pub is_worktree: bool,
    /// Live browser URL rendered inside the Bot's viewport.
    pub preview_url: String,
    /// Whether a real headless Chromium CDP session is attached to this Bot.
    pub cdp_connected: bool,
    pub cdp_port: Option<u16>,
    /// Optional pending approval prompt (e.g. Claude Code asking [y/n]).
    pub pending_approval: Option<PendingApproval>,
    /// Telemetry: true when the backing CLI reported a 429 / rate limit.
    #[serde(default)]
    pub rate_limited: bool,
    /// Telemetry: latest diff stats for the Bot Wall card.
    #[serde(default)]
    pub diff_files: usize,
    #[serde(default)]
    pub diff_additions: usize,
    #[serde(default)]
    pub diff_deletions: usize,
    /// Pending user prompts queued while this Bot is actively running a turn.
    #[serde(default)]
    pub queued_prompts: Vec<QueuedPrompt>,
    /// Live in-flight thinking draft (synced on WS Snapshot so tab switches/refreshes never lose text).
    #[serde(default)]
    pub streaming_thought: Option<String>,
    /// Live in-flight assistant reply draft (synced on WS Snapshot).
    #[serde(default)]
    pub streaming_reply: Option<String>,
    /// Latest cumulative context token count reported by ACP / stream-json.
    #[serde(default)]
    pub context_tokens: u64,
    /// Estimated context window capacity for the active model (defaults to 200_000).
    #[serde(default = "default_context_window")]
    pub context_window: u64,
    /// Optional user-selected context window override (None = auto-inferred from model/runtime).
    #[serde(default)]
    pub context_window_override: Option<u64>,
    /// Reasoning / thinking intensity preference for supported CLIs (Auto = CLI default).
    #[serde(default)]
    pub reasoning_effort: ReasoningEffort,
    /// Per-model ACP config option selections (e.g. `context`, `reasoning_effort`, `reasoning`, `fast`, `optimize_for`).
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub model_config_values: std::collections::BTreeMap<String, String>,
    pub steps: Vec<BotTimelineStep>,
    /// Total number of persisted timeline steps for this Bot (may exceed `steps.len()` when windowed).
    #[serde(default)]
    pub steps_total: usize,
    /// True when older steps exist before `steps[0]` and can be fetched via `GET /api/bots/{id}/steps`.
    #[serde(default)]
    pub steps_has_more: bool,
    /// True when this Bot's live CLI/ACP subprocess was hibernated to save resources
    /// and a valid `cli_session_id` is preserved for seamless resume/load on the next message.
    #[serde(default)]
    pub hibernated: bool,
    /// True while a hibernated Bot is actively reconnecting/reloading its session.
    #[serde(default)]
    pub resuming: bool,
    #[serde(default)]
    pub checkpoints: Vec<BotCheckpoint>,
    pub annotations: Vec<VisualAnnotation>,
    #[serde(default)]
    pub bot_highlights: Vec<BotOverlayHighlight>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Single selectable option inside an ACP model `configOptions` entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelConfigChoice {
    pub value: String,
    pub name: String,
}

/// Dynamic parameter advertised by an ACP model (e.g. `context`, `reasoning_effort`, `reasoning`, `fast`, `optimize_for`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelConfigOption {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(rename = "type", default = "default_select_type")]
    pub option_type: String,
    #[serde(rename = "currentValue", default, skip_serializing_if = "Option::is_none")]
    pub current_value: Option<String>,
    #[serde(default)]
    pub options: Vec<ModelConfigChoice>,
}

fn default_select_type() -> String {
    "select".to_string()
}

/// Capability matrix entry for a model returned by `cursor/list_available_models`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelCapability {
    pub value: String,
    pub name: String,
    #[serde(rename = "configOptions", default)]
    pub config_options: Vec<ModelConfigOption>,
}

/// Reasoning / thinking intensity level forwarded to CLIs that support it (e.g. Claude Code `--effort`, Codex `model_reasoning_effort`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ReasoningEffort {
    #[default]
    Auto,
    Low,
    Medium,
    High,
    Max,
}

impl ReasoningEffort {
    pub fn as_str(&self) -> &'static str {
        match self {
            ReasoningEffort::Auto => "auto",
            ReasoningEffort::Low => "low",
            ReasoningEffort::Medium => "medium",
            ReasoningEffort::High => "high",
            ReasoningEffort::Max => "max",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "low" => ReasoningEffort::Low,
            "medium" | "med" => ReasoningEffort::Medium,
            "high" => ReasoningEffort::High,
            "max" | "xhigh" => ReasoningEffort::Max,
            _ => ReasoningEffort::Auto,
        }
    }
}

pub fn default_context_window() -> u64 {
    200_000
}

pub fn infer_context_window(runtime: &AgentRuntime, model: Option<&str>) -> u64 {
    let m = model.unwrap_or("").to_ascii_lowercase();
    if m.contains("gemini") || m.contains("1m") || *runtime == AgentRuntime::GeminiCli {
        return 1_000_000;
    }
    if m.contains("gpt-5") || m.contains("codex") || m.contains("o3") || m.contains("o4") {
        return 400_000;
    }
    if m.contains("deepseek") {
        return 128_000;
    }
    200_000
}

/// Request payload from UI, MCP, or CLI to create a new Bot.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateBotRequest {
    pub name: Option<String>,
    #[serde(default)]
    pub goal: String,
    /// Optional target DeviceNode ID (e.g. `"hub"` or `"macbook-pro"`). Omit for local Hub.
    #[serde(default)]
    pub node_id: Option<String>,
    pub runtime: Option<AgentRuntime>,
    /// Parent Bot runtime forwarded by Hub when creating a child task on a remote DeviceNode.
    #[serde(default)]
    pub parent_runtime: Option<AgentRuntime>,
    pub model: Option<String>,
    #[serde(default)]
    pub context_window: Option<u64>,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    pub sandbox_mode: Option<SandboxMode>,
    pub coordinator_mode: Option<CoordinatorMode>,
    pub parent_bot_id: Option<String>,
    /// Parent Bot display name forwarded by Hub when creating a child task on a remote DeviceNode.
    #[serde(default)]
    pub parent_name: Option<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    pub repo_path: Option<String>,
    pub preview_url: Option<String>,
    pub command: Option<String>,
    /// If true (default when preview_url is http/https), attach a dedicated CDP browser session.
    pub enable_cdp: Option<bool>,
    /// Must be explicitly true to allow creating a Simulated Bot (prevents silent fake-done runs).
    #[serde(default)]
    pub allow_simulated: Option<bool>,
    /// When true (requires sandbox_mode=auto_approve), use `repo_path` directly instead of provisioning an isolated worktree.
    #[serde(default)]
    pub use_main_worktree: Option<bool>,
}

/// Schedule trigger mode for an automated Routine (Orca-compatible).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleKind {
    #[default]
    Interval,
    Hourly,
    Daily,
    Weekdays,
    Weekly,
    Once,
    Cron,
}

impl ScheduleKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ScheduleKind::Interval => "interval",
            ScheduleKind::Hourly => "hourly",
            ScheduleKind::Daily => "daily",
            ScheduleKind::Weekdays => "weekdays",
            ScheduleKind::Weekly => "weekly",
            ScheduleKind::Once => "once",
            ScheduleKind::Cron => "cron",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "hourly" => ScheduleKind::Hourly,
            "daily" => ScheduleKind::Daily,
            "weekdays" => ScheduleKind::Weekdays,
            "weekly" => ScheduleKind::Weekly,
            "once" => ScheduleKind::Once,
            "cron" => ScheduleKind::Cron,
            _ => ScheduleKind::Interval,
        }
    }
}

fn default_interval_minutes() -> u64 {
    60
}

fn default_precheck_timeout() -> u64 {
    60
}

/// Scheduled automation rule that dispatches a Bot automatically on a schedule,
/// with optional shell precheck and persistent run history.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Routine {
    pub id: String,
    pub name: String,
    pub goal: String,
    pub runtime: AgentRuntime,
    #[serde(default)]
    pub model: Option<String>,
    pub sandbox_mode: SandboxMode,
    pub repo_path: String,
    pub preview_url: Option<String>,
    #[serde(default)]
    pub schedule_kind: ScheduleKind,
    #[serde(default)]
    pub cron_expr: Option<String>,
    #[serde(default = "default_interval_minutes")]
    pub interval_minutes: u64,
    #[serde(default)]
    pub run_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub timezone_offset_minutes: i32,
    #[serde(default)]
    pub precheck_cmd: Option<String>,
    #[serde(default = "default_precheck_timeout")]
    pub precheck_timeout_secs: u64,
    pub enabled: bool,
    pub last_run_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub last_run_status: Option<String>,
    pub next_run_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

/// Execution history record for a Routine run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutineRun {
    pub id: String,
    pub routine_id: String,
    /// "scheduled" | "manual"
    pub trigger_source: String,
    /// "dispatched" | "skipped_precheck" | "failed"
    pub status: String,
    pub bot_id: Option<String>,
    pub precheck_output: Option<String>,
    pub error_message: Option<String>,
    pub started_at: DateTime<Utc>,
    pub finished_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateRoutineRequest {
    pub name: Option<String>,
    pub goal: String,
    pub runtime: Option<AgentRuntime>,
    pub model: Option<String>,
    pub sandbox_mode: Option<SandboxMode>,
    pub repo_path: Option<String>,
    pub preview_url: Option<String>,
    pub schedule_kind: Option<ScheduleKind>,
    pub cron_expr: Option<String>,
    #[serde(default = "default_interval_minutes")]
    pub interval_minutes: u64,
    pub run_at: Option<DateTime<Utc>>,
    pub timezone_offset_minutes: Option<i32>,
    pub precheck_cmd: Option<String>,
    pub precheck_timeout_secs: Option<u64>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateRoutineRequest {
    pub name: Option<String>,
    pub goal: Option<String>,
    pub runtime: Option<AgentRuntime>,
    pub model: Option<String>,
    pub sandbox_mode: Option<SandboxMode>,
    pub repo_path: Option<String>,
    pub preview_url: Option<String>,
    pub schedule_kind: Option<ScheduleKind>,
    pub cron_expr: Option<String>,
    pub interval_minutes: Option<u64>,
    pub run_at: Option<DateTime<Utc>>,
    pub timezone_offset_minutes: Option<i32>,
    pub precheck_cmd: Option<String>,
    pub precheck_timeout_secs: Option<u64>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DiffCommentRequest {
    pub file_path: String,
    pub line_number: usize,
    pub line_content: String,
    pub comment: String,
}

/// Browser remote interaction actions sent from UI Interact mode or Bot MCP/HTTP tools.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum BrowserAction {
    Click { x: f64, y: f64 },
    Type { text: String },
    KeyPress { key: String },
    Scroll { delta_x: f64, delta_y: f64 },
    Reload,
    Capture,
}

/// Incoming client commands over WebSocket.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientCommand {
    Ping,
    /// Opt-in WebSocket subscription filter: limits high-frequency streaming events
    /// (`BotStreamDraft`, `BotTerminalChunk`, `BotViewportFrame`) to `bot_id`, while also
    /// informing the daemon which Bots are actively viewed by a client.
    Subscribe {
        #[serde(default)]
        bot_id: Option<String>,
    },
    CreateBot {
        request: CreateBotRequest,
    },
    SendMessage {
        bot_id: String,
        text: String,
        #[serde(default)]
        attachments: Vec<StepAttachment>,
        #[serde(default)]
        reply_to_step_id: Option<String>,
    },
    SendTerminalInput {
        bot_id: String,
        data: String,
    },
    ResizeTerminal {
        bot_id: String,
        cols: u16,
        rows: u16,
    },
    RespondApproval {
        bot_id: String,
        approve: bool,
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
    BrowserInteract {
        bot_id: String,
        interaction: BrowserAction,
    },
    StopBot {
        bot_id: String,
    },
    SteerBot {
        bot_id: String,
        text: String,
    },
    CompactBot {
        bot_id: String,
    },
    RemoveBot {
        bot_id: String,
    },
}

/// Registered compute device node in a multi-device Flock Hub + Node topology
/// (e.g. the cloud Linux Server Hub itself, or a connected MacBook Pro running `flock-daemon node`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceNode {
    pub id: String,
    pub name: String,
    /// Operating system identifier (`"macos"`, `"linux"`, `"windows"`).
    pub os: String,
    /// CPU architecture (`"aarch64"`, `"x86_64"`).
    pub arch: String,
    pub online: bool,
    pub is_local: bool,
    #[serde(default)]
    pub runtimes: Vec<crate::runtimes::RuntimeInfo>,
    #[serde(default)]
    pub default_workdir: Option<String>,
    #[serde(default)]
    pub bot_count: usize,
    pub connected_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
}

/// Safe whitelist validation for persisted CLI session IDs (`--resume <id>`),
/// preventing argument injection (e.g. leading `--` flags, spaces, or shell chars).
pub fn is_safe_cli_session_id(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.starts_with('-') {
        return false;
    }
    trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
}

/// Durable Orca-style dispatch record tracking a worker execution or follow-up reuse turn.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BotDispatchSummary {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_bot_id: Option<String>,
    pub worker_bot_id: String,
    pub prompt: String,
    /// `"active" | "settled" | "cancelled" | "failed"`
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub reused_session: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_session_id: Option<String>,
    /// Derived runtime liveness (`"active" | "hibernated" | "settled" | "stale"`).
    #[serde(default)]
    pub liveness: String,
    /// Whether this worker can be resumed cleanly via `--resume <cli_session_id>`.
    #[serde(default)]
    pub resume_available: bool,
    #[serde(default)]
    pub work_links: Vec<String>,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled_at: Option<String>,
}

/// Outgoing server events broadcast over WebSocket.
#[allow(dead_code, clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerEvent {
    Pong,
    Snapshot {
        bots: Vec<BotState>,
        #[serde(default)]
        nodes: Vec<DeviceNode>,
    },
    NodesUpdated {
        nodes: Vec<DeviceNode>,
    },
    BotUpdated {
        bot: BotState,
    },
    /// Lightweight throttled streaming draft update so UI stays live without full BotUpdated churn.
    BotStreamDraft {
        bot_id: String,
        streaming_thought: Option<String>,
        streaming_reply: Option<String>,
        context_tokens: u64,
    },
    BotTerminalChunk {
        bot_id: String,
        chunk: String,
    },
    /// Live JPEG/PNG frame captured from the Bot's dedicated CDP Chromium viewport.
    BotViewportFrame {
        bot_id: String,
        mime: String,
        data_base64: String,
        url: String,
    },
    BotRemoved {
        bot_id: String,
    },
    MemoryUpdated {
        bot_id: String,
        path: String,
    },
    UsageUpdated {
        usage: crate::usage::AccountUsageSnapshot,
    },
    DispatchUpdated {
        dispatch: BotDispatchSummary,
    },
    CommandError {
        command: String,
        error: String,
    },
    Error {
        message: String,
    },
}

/// Reverse-tunnel messages sent FROM a remote DeviceNode (e.g. Mac) TO the central Server Hub over `/ws/node`.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NodeToHubMessage {
    Hello {
        node_id: String,
        name: String,
        os: String,
        arch: String,
        #[serde(default)]
        runtimes: Vec<crate::runtimes::RuntimeInfo>,
        #[serde(default)]
        default_workdir: Option<String>,
        #[serde(default)]
        bots: Vec<BotState>,
    },
    Heartbeat {
        bot_count: usize,
    },
    Event {
        event: ServerEvent,
    },
    RpcResponse {
        request_id: String,
        ok: bool,
        #[serde(default)]
        payload: Option<serde_json::Value>,
        #[serde(default)]
        error: Option<String>,
    },
    /// Durable cross-node orchestration mailbox message forwarded from DeviceNode to Hub.
    OrchestrationDeliver {
        message: OrchestrationMessage,
    },
    /// Delivery acknowledgement for a Hub -> Node `OrchestrationDeliver`.
    OrchestrationAck {
        message_id: String,
        ok: bool,
        #[serde(default)]
        error: Option<String>,
    },
}

/// Reverse-tunnel messages sent FROM the central Server Hub TO a remote DeviceNode over `/ws/node`.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HubToNodeMessage {
    Ping,
    RpcRequest {
        request_id: String,
        method: String,
        #[serde(default)]
        payload: serde_json::Value,
    },
    /// Durable cross-node orchestration mailbox message forwarded from Hub to DeviceNode.
    OrchestrationDeliver {
        message: OrchestrationMessage,
    },
    /// Delivery acknowledgement for a Node -> Hub `OrchestrationDeliver`.
    OrchestrationAck {
        message_id: String,
        ok: bool,
        #[serde(default)]
        error: Option<String>,
    },
}

/// Persistent inter-agent orchestration message stored in SQLite mailbox (Orca-aligned).
/// Supports explicit `worker_done`, `question`, `escalation`, `reply`, `handoff`, and `status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrchestrationMessage {
    pub id: String,
    pub to_bot_id: String,
    #[serde(default)]
    pub from_bot_id: Option<String>,
    /// "worker_done" | "question" | "escalation" | "reply" | "handoff" | "status"
    pub kind: String,
    /// For `worker_done`: "succeeded" | "failed"
    #[serde(default)]
    pub outcome: Option<String>,
    pub subject: String,
    pub body: String,
    /// Attempt-specific dispatch ID used to fence duplicate completion reports
    #[serde(default)]
    pub dispatch_id: Option<String>,
    /// For `reply`: references the original `question` message ID
    #[serde(default)]
    pub reply_to_id: Option<String>,
    #[serde(default)]
    pub files_modified: Vec<String>,
    #[serde(default)]
    pub report_path: Option<String>,
    /// "pending" | "delivered" | "handled"
    pub status: String,
    pub created_at: DateTime<Utc>,
    #[serde(default)]
    pub delivered_at: Option<DateTime<Utc>>,
    /// Node that originated the message (e.g. `"hub"` or `"macbook"`).
    #[serde(default)]
    pub origin_node_id: Option<String>,
    /// Node that owns `to_bot_id` (e.g. `"hub"` or `"macbook"`).
    #[serde(default)]
    pub target_node_id: Option<String>,
}

/// Request payload for `POST /api/orchestration/send` and MCP/CLI orchestration messaging.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct OrchestrationSendRequest {
    /// Target Bot ID. When omitted by a Worker (`from_bot_id` set), defaults to its parent Lead Bot.
    pub to_bot_id: Option<String>,
    pub from_bot_id: Option<String>,
    /// "worker_done" | "question" | "escalation" | "reply" | "handoff" | "status"
    pub kind: Option<String>,
    /// Required for `worker_done`: "succeeded" | "failed"
    pub outcome: Option<String>,
    pub subject: Option<String>,
    #[serde(default)]
    pub body: String,
    pub dispatch_id: Option<String>,
    pub reply_to_id: Option<String>,
    #[serde(default)]
    pub files_modified: Vec<String>,
    pub report_path: Option<String>,
}

/// Request payload for `POST /api/orchestration/reply` to answer a worker's question.
#[derive(Debug, Clone, Deserialize)]
pub struct OrchestrationReplyRequest {
    pub reply_to_id: String,
    pub from_bot_id: Option<String>,
    pub body: String,
}

