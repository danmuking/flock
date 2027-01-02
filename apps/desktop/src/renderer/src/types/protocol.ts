export type BotStatus =
  | 'queued'
  | 'idle'
  | 'thinking'
  | 'coding'
  | 'inspecting_ui'
  | 'needs_input'
  | 'done'
  | 'cancelled'
  | 'error'

export type AgentRuntime =
  | 'antigravity'
  | 'codebuddy'
  | 'cursor_cli'
  | 'claude_code'
  | 'codex'
  | 'gemini_cli'
  | 'open_code'
  | 'aider'
  | 'shell'
  | 'simulated'

export interface ModelConfigChoice {
  value: string
  name: string
}

export interface ModelConfigOption {
  id: string
  name: string
  description?: string
  category?: string
  type: string
  currentValue?: string
  options: ModelConfigChoice[]
}

export interface ModelCapability {
  value: string
  name: string
  configOptions: ModelConfigOption[]
}

export interface RuntimeInfo {
  id: AgentRuntime
  label: string
  description: string
  binary: string
  installed: boolean
  resolved_path?: string | null
  install_cmd?: string | null
  docs_url?: string | null
  models?: string[]
  models_source?: 'acp' | 'cli' | 'config' | 'fallback' | 'none'
  model_capabilities?: ModelCapability[]
}

export interface WorkspaceGitInfo {
  path: string
  folder_name: string
  is_git_repo: boolean
  branch?: string | null
}
export type SandboxMode = 'standard' | 'auto_approve'
export type CoordinatorMode = 'coordinator_first' | 'strict' | 'direct'

export interface NormalizedRect {
  x: number
  y: number
  width: number
  height: number
}

export interface VisualAnnotation {
  id: string
  rect: NormalizedRect
  note: string
  url?: string | null
  selector?: string | null
  element_text?: string | null
  screenshot_path?: string | null
  console_errors: string[]
  created_at: string
}

export interface StepAttachment {
  id: string
  filename: string
  mime_type: string
  path: string
  data_url?: string
}

export interface BotCheckpoint {
  id: string
  step_id: string
  label: string
  commit_sha: string
  created_at: string
}

export interface UploadAttachmentResponse {
  id: string
  filename: string
  mime_type: string
  path: string
  rel_path: string
  size_bytes: number
}

export interface QueuedPrompt {
  id: string
  text: string
  created_at: string
}

export interface StepReplyTo {
  step_id: string
  author_label: string
  excerpt: string
  timestamp?: string | null
}

export interface BotTimelineStep {
  id: string
  kind:
    | 'user'
    | 'bot'
    | 'annotation'
    | 'system'
    | 'guard'
    | 'approval'
    | 'handoff'
    | string
  text: string
  attachments?: StepAttachment[]
  reply_to?: StepReplyTo | null
  timestamp: string
}

export interface PendingApproval {
  prompt: string
  approve_input: string
  deny_input: string
}

export interface DiffFileStat {
  path: string
  status: string
  additions: number
  deletions: number
}

export interface BotDiffSummary {
  bot_id: string
  branch?: string | null
  files: DiffFileStat[]
  unified_diff: string
  has_changes: boolean
}

export interface MergeResult {
  bot_id: string
  merged: boolean
  target_branch: string
  commit_message?: string | null
  message: string
}

export interface PrResult {
  bot_id: string
  created: boolean
  url?: string | null
  branch?: string | null
  message: string
}

export interface HookRunResult {
  ran: boolean
  passed: boolean
  commands: string[]
  output: string
}

export interface BotOverlayHighlight {
  id: string
  rect: NormalizedRect
  label: string
  color: string
  created_at: string
}

export interface VisualTraceFrame {
  mime: string
  data_base64: string
  url: string
  captured_at: string
}

export interface FileTreeNode {
  name: string
  path: string
  is_dir: boolean
  git_status?: string | null
  children?: FileTreeNode[]
}

export interface FileContentResponse {
  path: string
  content: string
  size_bytes: number
  kind?: 'text' | 'image' | 'pdf'
  mime_type?: string
  encoding?: 'utf8' | 'base64'
}

export type ReasoningEffort = 'auto' | 'low' | 'medium' | 'high' | 'max'

export const CONTEXT_WINDOW_PRESETS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Auto' },
  { value: 300_000, label: '300k' },
  { value: 600_000, label: '600k' },
  { value: 1_000_000, label: '1M' }
]

export const REASONING_EFFORT_OPTIONS: Array<{
  value: ReasoningEffort
  label: string
  description: string
}> = [
  { value: 'auto', label: 'Auto', description: 'CLI / model default' },
  { value: 'low', label: 'Low', description: 'Fast, light reasoning' },
  { value: 'medium', label: 'Medium', description: 'Balanced reasoning' },
  { value: 'high', label: 'High', description: 'Deep reasoning' },
  { value: 'max', label: 'Max', description: 'Maximum thinking budget' }
]

export function supportsNativeReasoningEffort(runtime: AgentRuntime): boolean {
  return runtime === 'claude_code' || runtime === 'codex'
}

export interface BotState {
  id: string
  node_id?: string | null
  name: string
  goal: string
  runtime: AgentRuntime
  model?: string | null
  sandbox_mode: SandboxMode
  coordinator_mode?: CoordinatorMode
  status: BotStatus
  summary: string
  parent_bot_id?: string | null
  depends_on: string[]
  repo_path: string
  workdir: string
  branch?: string | null
  is_worktree: boolean
  preview_url: string
  cdp_connected: boolean
  cdp_port?: number | null
  pending_approval?: PendingApproval | null
  rate_limited?: boolean
  diff_files?: number
  diff_additions?: number
  diff_deletions?: number
  queued_prompts?: QueuedPrompt[]
  streaming_thought?: string | null
  streaming_reply?: string | null
  context_tokens?: number
  context_window?: number
  context_window_override?: number | null
  reasoning_effort?: ReasoningEffort
  model_config_values?: Record<string, string>
  steps: BotTimelineStep[]
  steps_total?: number
  steps_has_more?: boolean
  hibernated?: boolean
  resuming?: boolean
  checkpoints?: BotCheckpoint[]
  annotations: VisualAnnotation[]
  bot_highlights?: BotOverlayHighlight[]
  created_at: string
  updated_at: string
}

export interface StepsPageResponse {
  steps: BotTimelineStep[]
  total: number
  has_more: boolean
}

export interface CreateBotRequest {
  name?: string
  goal: string
  node_id?: string
  runtime?: AgentRuntime
  parent_runtime?: AgentRuntime
  allow_simulated?: boolean
  use_main_worktree?: boolean
  model?: string
  context_window?: number
  reasoning_effort?: ReasoningEffort
  sandbox_mode?: SandboxMode
  coordinator_mode?: CoordinatorMode
  parent_bot_id?: string
  depends_on?: string[]
  repo_path?: string
  preview_url?: string
  command?: string
  enable_cdp?: boolean
}

export type ScheduleKind =
  | 'interval'
  | 'hourly'
  | 'daily'
  | 'weekdays'
  | 'weekly'
  | 'once'
  | 'cron'

export interface Routine {
  id: string
  name: string
  goal: string
  runtime: AgentRuntime
  model?: string | null
  sandbox_mode: SandboxMode
  repo_path: string
  preview_url?: string | null
  schedule_kind: ScheduleKind
  cron_expr?: string | null
  interval_minutes: number
  run_at?: string | null
  timezone_offset_minutes: number
  precheck_cmd?: string | null
  precheck_timeout_secs: number
  enabled: boolean
  last_run_at?: string | null
  last_run_status?: 'dispatched' | 'skipped_precheck' | 'failed' | string | null
  next_run_at: string
  created_at: string
}

export interface RoutineRun {
  id: string
  routine_id: string
  trigger_source: 'scheduled' | 'manual' | string
  status: 'dispatched' | 'skipped_precheck' | 'failed' | string
  bot_id?: string | null
  precheck_output?: string | null
  error_message?: string | null
  started_at: string
  finished_at: string
}

export interface CreateRoutineRequest {
  name?: string
  goal: string
  runtime?: AgentRuntime
  model?: string
  sandbox_mode?: SandboxMode
  repo_path?: string
  preview_url?: string
  schedule_kind?: ScheduleKind
  cron_expr?: string
  interval_minutes?: number
  run_at?: string
  timezone_offset_minutes?: number
  precheck_cmd?: string
  precheck_timeout_secs?: number
  enabled?: boolean
}

export interface UpdateRoutineRequest {
  name?: string
  goal?: string
  runtime?: AgentRuntime
  model?: string
  sandbox_mode?: SandboxMode
  repo_path?: string
  preview_url?: string
  schedule_kind?: ScheduleKind
  cron_expr?: string
  interval_minutes?: number
  run_at?: string
  timezone_offset_minutes?: number
  precheck_cmd?: string
  precheck_timeout_secs?: number
  enabled?: boolean
}

export interface DiffCommentRequest {
  file_path: string
  line_number: number
  line_content: string
  comment: string
}

export interface McpServerConfig {
  id: string
  name: string
  transport: 'stdio' | 'http' | string
  command?: string | null
  args: string[]
  url?: string | null
  env: Record<string, string>
  headers?: Record<string, string>
  enabled: boolean
  builtin?: boolean
  created_at: string
}

export interface CreateMcpServerRequest {
  name: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
}

export interface UpdateMcpServerRequest {
  name?: string
  transport?: 'stdio' | 'http'
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
  enabled?: boolean
}

export interface McpToolSummary {
  name: string
  description: string
}

export interface McpProbeResult {
  ok: boolean
  status: 'connected' | 'error' | string
  tool_count: number
  tools: McpToolSummary[]
  error?: string | null
}

export interface SkillConfig {
  id: string
  name: string
  description: string
  instructions: string
  enabled: boolean
  source: 'user' | 'workspace' | 'global' | 'builtin' | string
  path?: string | null
  created_at: string
}

export interface CreateSkillRequest {
  name: string
  description: string
  instructions: string
}

export type BrowserAction =
  | { action: 'click'; x: number; y: number }
  | { action: 'type'; text: string }
  | { action: 'key_press'; key: string }
  | { action: 'scroll'; delta_x: number; delta_y: number }
  | { action: 'reload' }
  | { action: 'capture' }

export interface DeviceNode {
  id: string
  name: string
  os: string
  arch: string
  online: boolean
  is_local: boolean
  runtimes: RuntimeInfo[]
  default_workdir?: string | null
  bot_count: number
  connected_at: string
  last_seen_at: string
}

export interface MemoryTopicFile {
  name: string
  content: string
  size: number
  updated_at: string
}

export interface MemoryTidyStatus {
  interval_hours: number
  last_run?: string | null
  running: boolean
}

export interface BotMemorySnapshot {
  home: string
  soul: string
  user: string
  memory: string
  topics: MemoryTopicFile[]
  tidy: MemoryTidyStatus
}

export interface BotMemoryHistoryEntry {
  id: string
  bot_id: string
  action: 'tidy' | 'manual_edit' | 'undo' | string
  summary: string
  before_json: string
  after_json: string
  status: 'applied' | 'failed' | string
  undone: boolean
  created_at: string
}

export interface TidyResponse {
  status: 'applied' | 'no_changes' | 'running' | 'skipped' | 'failed' | string
  summary: string
}

export interface UsageWindow {
  label: string
  used_percent: number
  resets_at?: string | null
  window_minutes?: number | null
  detail?: string | null
}

export interface ProviderUsageSnapshot {
  provider: AgentRuntime | string
  label: string
  status: 'ok' | 'not_configured' | 'auth_expired' | 'rate_limited' | 'error' | string
  plan_type?: string | null
  session?: UsageWindow | null
  weekly?: UsageWindow | null
  monthly?: UsageWindow | null
  buckets: UsageWindow[]
  local_tokens: number
  local_bots: number
  any_rate_limited: boolean
  error?: string | null
  updated_at: string
}

export interface AccountUsageSnapshot {
  providers: ProviderUsageSnapshot[]
  updated_at: string
}

export interface BotDispatchSummary {
  id: string
  parent_bot_id?: string | null
  worker_bot_id: string
  prompt: string
  status: 'active' | 'settled' | 'cancelled' | 'failed' | string
  outcome?: string | null
  summary: string
  reused_session: boolean
  cli_session_id?: string | null
  liveness: 'active' | 'hibernated' | 'settled' | 'stale' | string
  resume_available: boolean
  work_links: string[]
  created_at: string
  settled_at?: string | null
}

export type ServerEvent =
  | { type: 'pong' }
  | { type: 'snapshot'; bots: BotState[]; nodes?: DeviceNode[] }
  | { type: 'nodes_updated'; nodes: DeviceNode[] }
  | { type: 'bot_updated'; bot: BotState }
  | {
      type: 'bot_stream_draft'
      bot_id: string
      streaming_thought?: string | null
      streaming_reply?: string | null
      context_tokens: number
    }
  | { type: 'bot_terminal_chunk'; bot_id: string; chunk: string }
  | {
      type: 'bot_viewport_frame'
      bot_id: string
      mime: string
      data_base64: string
      url: string
    }
  | { type: 'bot_removed'; bot_id: string }
  | { type: 'memory_updated'; bot_id: string; path: string }
  | { type: 'usage_updated'; usage: AccountUsageSnapshot }
  | { type: 'dispatch_updated'; dispatch: BotDispatchSummary }
  | { type: 'command_error'; command: string; error: string }
  | { type: 'error'; message: string }

export type JobStatus = 'todo' | 'in_progress' | 'done'
export type JobPriority = 'low' | 'normal' | 'high'

export interface JobItem {
  id: string
  source_id: string
  source_kind: string
  source_name: string
  external_id?: string | null
  title: string
  description: string
  status: JobStatus
  priority: JobPriority
  labels: string[]
  url?: string | null
  linked_bot_id?: string | null
  writable: boolean
  created_at: string
  updated_at: string
}

export interface JobSourceConfig {
  id: string
  kind: string
  name: string
  enabled: boolean
  config: Record<string, unknown>
  built_in: boolean
  writable: boolean
  created_at: string
  updated_at: string
}

export interface JobProviderDescriptor {
  kind: string
  name: string
  description: string
  available: boolean
  writable: boolean
  config_hint: string
}

export interface JobSourceError {
  source_id: string
  source_name: string
  message: string
}

export interface JobsListResponse {
  jobs: JobItem[]
  sources: JobSourceConfig[]
  providers: JobProviderDescriptor[]
  errors: JobSourceError[]
}

export type ChannelKind = 'webhook' | 'wecom' | 'imessage'

export interface ChannelConfig {
  id: string
  kind: ChannelKind | string
  name: string
  enabled: boolean
  config: Record<string, unknown>
  created_at: string
  updated_at: string
}

export interface ChannelBinding {
  channel_id: string
  external_chat_id: string
  bot_id: string
  last_user_id?: string | null
  last_message_id?: string | null
  updated_at: string
}

export interface CreateChannelRequest {
  kind: ChannelKind
  name: string
  enabled?: boolean
  config: Record<string, unknown>
}

export interface UpdateChannelRequest {
  name?: string
  enabled?: boolean
  config?: Record<string, unknown>
}

export interface DirectoryEntry {
  name: string
  path: string
  is_git: boolean
}

export interface DirectoryListResponse {
  current_path: string
  parent_path?: string | null
  entries: DirectoryEntry[]
}

export interface FileSearchHit {
  path: string
  line: number
  text: string
}

export interface DaemonSettingsInfo {
  max_concurrency: number
  idle_hibernate_minutes: number
  acp_idle_timeout_secs?: number
  chrome_available: boolean
  version: string
  auth_required?: boolean
  web_ui_served?: boolean
}

export interface DaemonSettingsPatch {
  max_concurrency?: number
  idle_hibernate_minutes?: number
  acp_idle_timeout_secs?: number
}

declare global {
  interface Window {
    flockNative?: {
      platform: string
      hostname?: string
      nodeId?: string
      setHudMode: (enabled: boolean) => Promise<void>
      pickDirectory: () => Promise<string | null>
      openPath?: (targetPath: string) => Promise<string>
      setHubConnection?: (serverUrl: string, token: string) => Promise<void>
      getPathForFile?: (file: File) => string
      readLocalFile?: (
        filePath: string
      ) => Promise<{ filename: string; base64: string; size: number }>
      onWindowActivity?: (cb: (active: boolean) => void) => () => void
      openFileWindow?: (opts: {
        botId: string
        path: string
        title?: string
        mode?: 'preview' | 'code'
        theme?: 'light' | 'dark'
      }) => Promise<{ opened: boolean; reused?: boolean }>
      toggleWindowFullscreen?: () => Promise<boolean>
      onWindowFullscreen?: (cb: (fullscreen: boolean) => void) => () => void
    }
  }
}
