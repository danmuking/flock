export type BotStatus =
  | 'idle'
  | 'thinking'
  | 'coding'
  | 'inspecting_ui'
  | 'needs_input'
  | 'done'
  | 'error'

export type AgentRuntime = 'claude_code' | 'codex' | 'shell' | 'simulated'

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
  created_at: string
}

export interface BotTimelineStep {
  id: string
  kind: 'user' | 'bot' | 'annotation' | 'system' | 'guard' | string
  text: string
  timestamp: string
}

export interface BotState {
  id: string
  name: string
  goal: string
  runtime: AgentRuntime
  status: BotStatus
  summary: string
  repo_path: string
  workdir: string
  branch?: string | null
  preview_url: string
  cdp_endpoint?: string | null
  steps: BotTimelineStep[]
  annotations: VisualAnnotation[]
  created_at: string
  updated_at: string
}

export interface CreateBotRequest {
  name?: string
  goal: string
  runtime?: AgentRuntime
  repo_path?: string
  preview_url?: string
  command?: string
}

export type ServerEvent =
  | { type: 'pong' }
  | { type: 'snapshot'; bots: BotState[] }
  | { type: 'bot_updated'; bot: BotState }
  | { type: 'bot_terminal_chunk'; bot_id: string; chunk: string }
  | { type: 'bot_removed'; bot_id: string }
  | { type: 'error'; message: string }

declare global {
  interface Window {
    flockNative?: {
      platform: string
      setHudMode: (enabled: boolean) => Promise<void>
    }
  }
}
