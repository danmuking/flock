import type React from 'react'
import type {
  BotDiffSummary,
  BotMemoryHistoryEntry,
  BotMemorySnapshot,
  BotState,
  BrowserAction,
  CoordinatorMode,
  CreateBotRequest,
  DeviceNode,
  DiffCommentRequest,
  FileContentResponse,
  FileSearchHit,
  FileTreeNode,
  HookRunResult,
  MergeResult,
  NormalizedRect,
  PrResult,
  ReasoningEffort,
  RuntimeInfo,
  TidyResponse,
  VisualTraceFrame
} from '../../types/protocol'

export type InspectorPanelId =
  | 'tasks'
  | 'memory'
  | 'review'
  | 'preview'
  | 'code'
  | 'terminal'

export type RightPaneMode = 'hidden' | InspectorPanelId

/**
 * Backward-compatible with persisted `flock:inspector_tabs_v1` entries.
 * `file`, `files`, and `search` all resolve to the `code` panel.
 */
export type InspectorTabKind =
  | 'file'
  | 'files'
  | 'search'
  | Exclude<InspectorPanelId, 'code'>

export interface InspectorTab {
  id: string
  kind: InspectorTabKind
  label: string
  path?: string
  nodeId?: string
  /** Optional metadata for future multi-instance or parameterized panels */
  meta?: Record<string, unknown>
}

export type InspectorLauncherGroup = 'workspace' | 'inspect' | 'system'

export interface InspectorPanelBadgeContext {
  bot: BotState
  childTasksCount: number
}

export interface InspectorLauncherActions {
  openTab: (tab: InspectorTab) => void
  setRightPane: (pane: RightPaneMode) => void
  setActiveFileTabPath: (path: string | null) => void
  requestSidebarMode: (mode: 'files' | 'search') => void
  requestQuickOpen: () => void
}

export interface InspectorLauncherEntry {
  id: string
  label: string
  group: InspectorLauncherGroup
  icon: React.ComponentType<{ className?: string }>
  shortcut?: string
  getBadge?: (ctx: InspectorPanelBadgeContext) => number | string | null
  onLaunch: (actions: InspectorLauncherActions, nodeId: string) => void
}

export interface InspectorPanelContext {
  bot: BotState
  rootBot: BotState
  childTasks: BotState[]
  nodes: DeviceNode[]
  runtimes: RuntimeInfo[]
  theme: 'light' | 'dark'
  inspectorMaximized: boolean
  setRightPane: (pane: RightPaneMode) => void
  openFileTab: (filePath: string, requestLoad?: boolean, nodeId?: string) => void

  // Tasks panel
  onSelectBot: (botId: string) => void
  onDelegateTask: (req: CreateBotRequest) => void
  onReuseTask?: (taskId: string, prompt: string) => Promise<void>
  onStopBot: (botId: string) => void
  onRemoveBot: (botId: string) => void
  onRespondBotApproval: (botId: string, approve: boolean) => void

  // Memory / Bot Settings panel
  memoryRevision?: number
  onFetchBotMemory: (botId: string) => Promise<BotMemorySnapshot>
  onSaveBotMemoryFile: (
    botId: string,
    path: string,
    content: string
  ) => Promise<BotMemorySnapshot>
  onDeleteBotMemoryFile: (
    botId: string,
    path: string
  ) => Promise<BotMemorySnapshot>
  onTriggerBotMemoryTidy: (botId: string) => Promise<TidyResponse>
  onFetchBotMemoryHistory: (
    botId: string,
    limit?: number
  ) => Promise<BotMemoryHistoryEntry[]>
  onUndoBotMemory: (
    botId: string,
    historyId?: string
  ) => Promise<BotMemorySnapshot>
  onUpdateModel: (model: string | null) => Promise<void>
  onUpdateModelConfig: (patch: {
    context_window?: number
    reasoning_effort?: ReasoningEffort
    config_options?: Record<string, string>
  }) => Promise<void>
  onUpdateSandbox: (mode: 'standard' | 'auto_approve') => Promise<void>
  onUpdateCoordinatorMode: (mode: CoordinatorMode) => Promise<void>
  onSetPreviewUrl: (url: string) => void
  onCompact: () => Promise<void>
  onOpenBotMemorySettings?: () => void

  // Review panel
  diffSummary: BotDiffSummary | null
  diffLoading: boolean
  traceFrames: VisualTraceFrame[]
  traceIdx: number
  tracePlaying: boolean
  setTraceIdx: (idx: number) => void
  setTracePlaying: React.Dispatch<React.SetStateAction<boolean>>
  verifyResult: HookRunResult | null
  prResult: PrResult | null
  prBusy: boolean
  mergeResult: MergeResult | null
  mergeBusy: boolean
  onRefreshReview: () => Promise<void>
  onSendDiffComment: (req: DiffCommentRequest) => Promise<void>
  onCreatePr: () => Promise<void>
  onMerge: () => Promise<void>

  // Preview panel
  urlInput: string
  setUrlInput: (url: string) => void
  handleUrlSubmit: (e: React.FormEvent) => void
  interactMode: 'interact' | 'annotate'
  setInteractMode: (mode: 'interact' | 'annotate') => void
  previewScale: 'fit' | 'actual'
  setPreviewScale: React.Dispatch<React.SetStateAction<'fit' | 'actual'>>
  reloadKey: number
  setReloadKey: React.Dispatch<React.SetStateAction<number>>
  viewportFrame?: string
  viewportRef: React.RefObject<HTMLDivElement | null>
  hasLiveUrl: boolean
  handleCdpClick: (e: React.MouseEvent<HTMLImageElement>) => void
  handleCdpWheel: (e: React.WheelEvent<HTMLImageElement>) => void
  handleCdpKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void
  onBrowserInteract: (action: BrowserAction) => void
  onClearHighlights: () => void
  onSendAnnotation: (rect: NormalizedRect, note: string, url?: string) => void

  // Terminal panel
  terminalLog: string
  onSendTerminalInput: (data: string) => void
  onResizeTerminal: (cols: number, rows: number) => void

  // Code workspace panel
  requestedCodeFile: { path: string; seq: number } | null
  requestedSidebarMode: { mode: 'files' | 'search'; seq: number } | null
  requestedQuickOpenSeq: number
  onDirtyPathsChange: (paths: string[]) => void
  onFetchFileTree: (force?: boolean) => Promise<FileTreeNode[]>
  onReadFile: (path: string) => Promise<FileContentResponse>
  onWriteFile: (path: string, content: string) => Promise<void>
  onDeleteFile: (path: string) => Promise<void>
  onRenameFile?: (from: string, to: string) => Promise<void>
  onCreateDir?: (path: string) => Promise<void>
  onSearchFiles?: (query: string, limit?: number) => Promise<FileSearchHit[]>
}

export interface InspectorPanelDef {
  /** Unique panel identifier matching RightPaneMode (excluding 'hidden') */
  id: InspectorPanelId
  /** Display label in tab bar & Command Palette */
  label: string
  /** Optional tooltip description */
  title?: string
  /** Lucide icon component */
  icon: React.ComponentType<{ className?: string }>
  /** Always visible on the left of the tab bar (cannot be closed) */
  pinned?: boolean
  /** Whether the panel supports full-width maximize toggle */
  allowMaximize: boolean
  /** Whether the panel can open multiple instances in the future */
  allowMultiple?: boolean
  /** Optional dynamic badge count (e.g., child task count, diff file count) */
  getBadge?: (ctx: InspectorPanelBadgeContext) => number | string | null
  /** Render the panel body */
  render: (ctx: InspectorPanelContext) => React.ReactNode
}
