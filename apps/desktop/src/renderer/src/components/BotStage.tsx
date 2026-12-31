import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { EASE_OUT_MICRO, SPRING_SNAPPY } from '../utils/motion'
import {
  DEFAULT_CHAT_WINDOW,
  findAnchorStepInContainer,
  loadBotViewStateMap,
  saveBotViewStateMap,
  type BotChatWindowState,
  type BotViewState
} from '../utils/botViewState'
import {
  AlertTriangle,
  ArrowUp,
  AtSign,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  CornerUpLeft,
  Crosshair,
  ExternalLink,
  Eye,
  FileText,
  Film,
  FolderGit2,
  GitBranch,
  GitFork,
  GitMerge,
  GitPullRequest,
  Globe,
  History,
  ImagePlus,
  ListTodo,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  MousePointerClick,
  PanelLeft,
  PanelRight,
  PanelRightClose,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Search,
  Terminal,
  X
} from 'lucide-react'
import type {
  BotDiffSummary,
  BotMemoryHistoryEntry,
  BotMemorySnapshot,
  BotState,
  BotStatus,
  BotTimelineStep,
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
  SkillConfig,
  StepAttachment,
  StepReplyTo,
  TidyResponse,
  UploadAttachmentResponse,
  VisualTraceFrame
} from '../types/protocol'
import {
  buildClientReplyExcerpt,
  loadSavedReplyTargets,
  persistReplyTargets,
  type StoredReplyTarget
} from './chat/replyUtils'
import {
  CONTEXT_WINDOW_PRESETS,
  REASONING_EFFORT_OPTIONS,
  supportsNativeReasoningEffort
} from '../types/protocol'
import { useVoiceInput } from '../hooks/useVoiceInput'
import { formatModelDisplayLabel, getModelsForRuntime } from '../utils/models'
import { ChatMessageStream } from './ChatMessageStream'
import {
  formatTaggedLocalFilePath,
  resolveSourceNodeId
} from './bot-stage/filePathUtils'
import { ErrorBoundary } from './ErrorBoundary'
import { UiSelect, type UiSelectOption } from './UiSelect'
import {
  buildMentionOptions,
  extractMentionTrigger,
  MentionPopover
} from './MentionPopover'
import {
  buildSlashOptions,
  extractSlashTrigger,
  type SlashCommandOption,
  SlashCommandPopover
} from './SlashCommandPopover'
import { PinnedTasksBar, TasksInspectorPane } from './TaskPanel'

const AnnotationCanvas = React.lazy(() =>
  import('./AnnotationCanvas').then((m) => ({ default: m.AnnotationCanvas }))
)
const CodeWorkspace = React.lazy(() =>
  import('./CodeWorkspace').then((m) => ({ default: m.CodeWorkspace }))
)
const DiffViewer = React.lazy(() =>
  import('./DiffViewer').then((m) => ({ default: m.DiffViewer }))
)
const TerminalPane = React.lazy(() =>
  import('./TerminalPane').then((m) => ({ default: m.TerminalPane }))
)
const BotSettingsPane = React.lazy(() =>
  import('./BotSettingsPane').then((m) => ({ default: m.BotSettingsPane }))
)
import { ContextUsagePopover } from './bot-stage/ContextUsagePopover'

const PaneLoadingFallback: React.FC<{ label?: string }> = ({ label }) => (
  <div className="flex h-full w-full items-center justify-center bg-white text-xs text-neutral-400 dark:bg-[#09090B] dark:text-neutral-500">
    {label ? `Loading ${label}…` : 'Loading…'}
  </div>
)

export type RightPaneMode =
  | 'hidden'
  | 'tasks'
  | 'review'
  | 'preview'
  | 'code'
  | 'terminal'
  | 'memory'

function flattenTreeFiles(nodes: FileTreeNode[]): string[] {
  const out: string[] = []
  const walk = (list: FileTreeNode[]) => {
    for (const n of list) {
      if (n.is_dir && n.children) {
        walk(n.children)
      } else if (!n.is_dir) {
        out.push(n.path)
      }
    }
  }
  walk(nodes)
  return out
}

interface BotStageProps {
  bot: BotState
  bots: BotState[]
  nodes?: DeviceNode[]
  runtimes: RuntimeInfo[]
  skills: SkillConfig[]
  theme: 'light' | 'dark'
  isMacDesktop: boolean
  leftSidebarOpen: boolean
  onToggleLeftSidebar: () => void
  onToggleRightSidebar: () => void
  rightPane: RightPaneMode
  onChangeRightPane: (pane: RightPaneMode) => void
  terminalLog: string
  viewportFrame?: string
  openTabIds: string[]
  onSelectBot: (botId: string) => void
  onCloseTab: (botId: string) => void
  onReorderTabs?: (sourceId: string, targetId: string) => void
  onNewBot: () => void
  onDelegateTask: (req: CreateBotRequest) => void
  onSendBotMessage: (botId: string, text: string) => void
  onStopBot: (botId: string) => void
  onRemoveBot: (botId: string) => void
  onRespondBotApproval: (botId: string, approve: boolean) => void
  onSendMessage: (
    text: string,
    attachments?: StepAttachment[],
    replyToStepId?: string
  ) => boolean | void
  onUploadAttachment: (
    filename: string,
    mimeType: string,
    dataBase64: string
  ) => Promise<UploadAttachmentResponse>
  onRewindCheckpoint: (checkpointId: string) => Promise<void>
  onLoadOlderSteps?: () => Promise<boolean>
  onFetchStep?: (stepId: string) => Promise<BotTimelineStep | null>
  onUpdateModel: (model: string | null) => Promise<void>
  onUpdateModelConfig: (patch: {
    context_window?: number
    reasoning_effort?: ReasoningEffort
    config_options?: Record<string, string>
  }) => Promise<void>
  onUpdateSandbox: (mode: 'standard' | 'auto_approve') => Promise<void>
  onUpdateCoordinatorMode: (mode: CoordinatorMode) => Promise<void>
  onFetchBranches: () => Promise<string[]>
  onCheckoutBranch: (branch: string, create?: boolean) => Promise<void>
  onSendTerminalInput: (data: string) => void
  onResizeTerminal: (cols: number, rows: number) => void
  onRespondApproval: (approve: boolean) => void
  onSendAnnotation: (rect: NormalizedRect, note: string, url?: string) => void
  onSendDiffComment: (req: DiffCommentRequest) => Promise<void>
  onClearHighlights: () => void
  onSetPreviewUrl: (url: string) => void
  onBrowserInteract: (action: BrowserAction) => void
  onStop: () => void
  onFetchDiff: () => Promise<BotDiffSummary>
  onFetchVisualTrace: () => Promise<VisualTraceFrame[]>
  onMerge: () => Promise<MergeResult>
  onCreatePr: () => Promise<PrResult>
  onVerifyBot: () => Promise<HookRunResult>
  onFetchFileTree: () => Promise<FileTreeNode[]>
  onReadFile: (path: string) => Promise<FileContentResponse>
  onWriteFile: (path: string, content: string) => Promise<void>
  onDeleteFile: (path: string) => Promise<void>
  onRenameFile?: (from: string, to: string) => Promise<void>
  onCreateDir?: (path: string) => Promise<void>
  onSearchFiles?: (query: string, limit?: number) => Promise<FileSearchHit[]>
  onSteer: (text: string) => Promise<void>
  onCompact: () => Promise<void>
  onPrewarm?: () => Promise<boolean>
  onClearQueue: () => Promise<void>
  onUpdateQueuedPrompt: (itemId: string, text: string) => Promise<void>
  onRemoveQueuedPrompt: (itemId: string) => Promise<void>
  onSendQueuedPromptNow: (itemId: string) => Promise<void>
  onReplyOrchestration: (replyToId: string, body: string) => Promise<void>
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
  onReuseTask?: (taskId: string, prompt: string) => Promise<void>
  onOpenBotMemorySettings?: () => void
}

const STATUS_BADGE: Record<BotStatus, { label: string; dot: string }> = {
  queued: { label: 'Queued', dot: 'bg-zinc-400 animate-pulse' },
  idle: { label: 'Idle', dot: 'bg-zinc-300 dark:bg-zinc-600' },
  thinking: { label: 'Thinking', dot: 'bg-emerald-500 animate-pulse' },
  coding: { label: 'Coding', dot: 'bg-emerald-500 animate-pulse' },
  inspecting_ui: { label: 'Inspecting UI', dot: 'bg-emerald-500 animate-pulse' },
  needs_input: { label: 'Needs Input', dot: 'bg-amber-500 animate-ping' },
  done: { label: 'Ready', dot: 'bg-zinc-900 dark:bg-zinc-200' },
  cancelled: { label: 'Cancelled', dot: 'bg-zinc-400 dark:bg-zinc-600' },
  error: { label: 'Error', dot: 'bg-rose-500' }
}

const BotStageInner: React.FC<BotStageProps> = ({
  bot,
  bots,
  nodes = [],
  runtimes,
  skills,
  theme,
  isMacDesktop,
  leftSidebarOpen,
  onToggleLeftSidebar,
  onToggleRightSidebar,
  rightPane,
  onChangeRightPane,
  terminalLog,
  viewportFrame,
  openTabIds,
  onSelectBot,
  onCloseTab,
  onReorderTabs,
  onNewBot,
  onDelegateTask,
  onSendBotMessage,
  onStopBot,
  onRemoveBot,
  onRespondBotApproval,
  onSendMessage,
  onUploadAttachment,
  onRewindCheckpoint,
  onLoadOlderSteps,
  onFetchStep,
  onUpdateModel,
  onUpdateModelConfig,
  onUpdateSandbox,
  onUpdateCoordinatorMode,
  onFetchBranches,
  onCheckoutBranch,
  onSendTerminalInput,
  onResizeTerminal,
  onRespondApproval,
  onSendAnnotation,
  onSendDiffComment,
  onClearHighlights,
  onSetPreviewUrl,
  onBrowserInteract,
  onStop,
  onFetchDiff,
  onFetchVisualTrace,
  onMerge,
  onCreatePr,
  onVerifyBot,
  onFetchFileTree,
  onReadFile,
  onWriteFile,
  onDeleteFile,
  onRenameFile,
  onCreateDir,
  onSearchFiles,
  onSteer,
  onCompact,
  onPrewarm,
  onClearQueue,
  onUpdateQueuedPrompt,
  onRemoveQueuedPrompt,
  onSendQueuedPromptNow,
  onReplyOrchestration,
  memoryRevision,
  onFetchBotMemory,
  onSaveBotMemoryFile,
  onDeleteBotMemoryFile,
  onTriggerBotMemoryTidy,
  onFetchBotMemoryHistory,
  onUndoBotMemory,
  onReuseTask,
  onOpenBotMemorySettings
}) => {
  const [queueExpanded, setQueueExpanded] = useState(true)
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null)
  const [editingQueueText, setEditingQueueText] = useState('')
  const [queueBusyId, setQueueBusyId] = useState<string | null>(null)
  const [branchMenuOpen, setBranchMenuOpen] = useState(false)
  const [branches, setBranches] = useState<string[]>([])
  const [branchSearch, setBranchSearch] = useState('')
  const [branchLoading, setBranchLoading] = useState(false)
  const [branchSwitching, setBranchSwitching] = useState(false)
  const branchMenuRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    setBranchMenuOpen(false)
  }, [bot.id])
  useEffect(() => {
    if (!branchMenuOpen) return
    const handleOutside = (e: MouseEvent) => {
      if (
        branchMenuRef.current &&
        !branchMenuRef.current.contains(e.target as Node)
      ) {
        setBranchMenuOpen(false)
      }
    }
    window.addEventListener('mousedown', handleOutside)
    return () => window.removeEventListener('mousedown', handleOutside)
  }, [branchMenuOpen])
  const splitContainerRef = useRef<HTMLDivElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const chatScrollRef = useRef<HTMLDivElement | null>(null)
  const scrollTopByBotRef = useRef<Record<string, number>>({})
  const viewStateMapRef = useRef<Record<string, BotViewState>>(loadBotViewStateMap())
  const restoreGenRef = useRef<number>(0)
  const restoreInFlightRef = useRef<boolean>(false)
  const [restoreInFlight, setRestoreInFlight] = useState<boolean>(false)
  const saveViewTimerRef = useRef<number | null>(null)
  const lastAppliedBotIdRef = useRef<string | null>(null)
  const chatWindowByBotRef = useRef<Record<string, BotChatWindowState>>({})

  const persistBotViewPatch = useRef((botId: string, patch: Partial<BotViewState>) => {
    const existing = viewStateMapRef.current[botId]
    const next: BotViewState = {
      anchorStepId: patch.anchorStepId !== undefined ? patch.anchorStepId : existing?.anchorStepId ?? null,
      anchorOffsetPx: patch.anchorOffsetPx !== undefined ? patch.anchorOffsetPx : existing?.anchorOffsetPx ?? 0,
      scrollTop: patch.scrollTop !== undefined ? patch.scrollTop : existing?.scrollTop ?? 0,
      scrollHeight: patch.scrollHeight !== undefined ? patch.scrollHeight : existing?.scrollHeight ?? 0,
      centerTab: patch.centerTab ?? existing?.centerTab ?? 'chat',
      rightPane: patch.rightPane ?? existing?.rightPane ?? 'hidden',
      activeFileTabPath:
        patch.activeFileTabPath !== undefined
          ? patch.activeFileTabPath
          : existing?.activeFileTabPath ?? null,
      inspectorMaximized:
        patch.inspectorMaximized !== undefined
          ? patch.inspectorMaximized
          : existing?.inspectorMaximized ?? false,
      chatWindow: patch.chatWindow ?? existing?.chatWindow ?? DEFAULT_CHAT_WINDOW,
      updatedAt: Date.now()
    }
    viewStateMapRef.current[botId] = next
    if (saveViewTimerRef.current !== null) {
      window.clearTimeout(saveViewTimerRef.current)
    }
    saveViewTimerRef.current = window.setTimeout(() => {
      saveViewTimerRef.current = null
      saveBotViewStateMap(viewStateMapRef.current)
    }, 180)
  })

  useEffect(() => {
    return () => {
      if (saveViewTimerRef.current !== null) {
        window.clearTimeout(saveViewTimerRef.current)
        saveViewTimerRef.current = null
      }
      saveBotViewStateMap(viewStateMapRef.current)
    }
  }, [])
  const chatEndRef = useRef<HTMLDivElement | null>(null)
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const isComposingRef = useRef(false)
  const lastCompositionEndRef = useRef(0)
  const imeConfirmEnterAtRef = useRef(0)
  const lastSubmitRef = useRef<{ text: string; at: number }>({
    text: '',
    at: 0
  })

  const hasLiveUrl =
    bot.preview_url &&
    bot.preview_url !== 'about:blank' &&
    /^https?:\/\//i.test(bot.preview_url)

  const [centerTab, setCenterTab] = useState<'chat' | 'terminal'>('chat')
  const setRightPane = onChangeRightPane
  const [inspectorWidthPct, setInspectorWidthPct] = useState<number>(() => {
    const raw = window.localStorage.getItem('flock:inspector_width_pct')
    const num = raw ? Number(raw) : NaN
    return Number.isFinite(num) ? Math.min(76, Math.max(26, num)) : 50
  })
  const [draggingSplit, setDraggingSplit] = useState(false)
  const [inspectorMaximized, setInspectorMaximized] = useState(false)

  useEffect(() => {
    if (!draggingSplit) return
    const onMove = (e: MouseEvent) => {
      const rect = splitContainerRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      const rightWidth = rect.right - e.clientX
      const pct = Math.min(76, Math.max(26, (rightWidth / rect.width) * 100))
      setInspectorWidthPct(Math.round(pct * 10) / 10)
    }
    const onUp = () => {
      setDraggingSplit(false)
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [draggingSplit])

  useEffect(() => {
    window.localStorage.setItem(
      'flock:inspector_width_pct',
      String(inspectorWidthPct)
    )
  }, [inspectorWidthPct])

  useEffect(() => {
    if (rightPane !== 'code' && inspectorMaximized) {
      setInspectorMaximized(false)
    }
  }, [rightPane, inspectorMaximized])
  const [interactMode, setInteractMode] = useState<'interact' | 'annotate'>(
    'annotate'
  )
  const [urlInput, setUrlInput] = useState(
    bot.preview_url === 'about:blank'
      ? 'http://localhost:5173'
      : bot.preview_url
  )
  const [reloadKey, setReloadKey] = useState(0)
  const [chatInput, setChatInput] = useState('')
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([])
  const [mentionTrigger, setMentionTrigger] = useState<{
    start: number
    query: string
  } | null>(null)
  const [mentionIdx, setMentionIdx] = useState(0)
  const [slashTrigger, setSlashTrigger] = useState<{
    start: number
    query: string
  } | null>(null)
  const [slashIdx, setSlashIdx] = useState(0)
  const voice = useVoiceInput((transcript) => setChatInput(transcript))

  // Review & Merge Right Sidebar state
  const [diffSummary, setDiffSummary] = useState<BotDiffSummary | null>(null)
  const [traceFrames, setTraceFrames] = useState<VisualTraceFrame[]>([])
  const [traceIdx, setTraceIdx] = useState(0)
  const [tracePlaying, setTracePlaying] = useState(false)
  const [diffLoading, setDiffLoading] = useState(false)
  const [mergeBusy, setMergeBusy] = useState(false)
  const [mergeResult, setMergeResult] = useState<MergeResult | null>(null)
  const [prBusy, setPrBusy] = useState(false)
  const [prResult, setPrResult] = useState<PrResult | null>(null)
  const [verifyBusy, setVerifyBusy] = useState(false)
  const [verifyResult, setVerifyResult] = useState<HookRunResult | null>(null)
  const [actionToast, setActionToast] = useState<string | null>(null)
  const [requestedCodeFile, setRequestedCodeFile] = useState<{
    path: string
    seq: number
  } | null>(null)
  const [requestedSidebarMode, setRequestedSidebarMode] = useState<{
    mode: 'files' | 'search'
    seq: number
  } | null>(null)
  const [requestedQuickOpenSeq, setRequestedQuickOpenSeq] = useState(0)
  type InspectorDynamicTab = {
    id: string
    kind: 'file' | 'review' | 'preview' | 'memory' | 'files' | 'terminal' | 'search'
    label: string
    path?: string
    nodeId?: string
  }
  const [dynamicTabsByBot, setDynamicTabsByBot] = useState<
    Record<string, InspectorDynamicTab[]>
  >(() => {
    try {
      const raw = window.localStorage.getItem('flock:inspector_tabs_v1')
      if (!raw) return {}
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  })
  useEffect(() => {
    try {
      window.localStorage.setItem(
        'flock:inspector_tabs_v1',
        JSON.stringify(dynamicTabsByBot)
      )
    } catch {
      // Ignore storage quota errors
    }
  }, [dynamicTabsByBot])
  const [activeFileTabPathByBot, setActiveFileTabPathByBot] = useState<
    Record<string, string | null>
  >({})
  const [dirtyFilePathsByBot, setDirtyFilePathsByBot] = useState<
    Record<string, string[]>
  >({})
  const dirtyFilePathSet = useMemo(
    () => new Set(dirtyFilePathsByBot[bot.id] ?? []),
    [dirtyFilePathsByBot, bot.id]
  )
  const botNodeId = bot.node_id || 'hub'
  const [launcherNodeId, setLauncherNodeId] = useState<string>(botNodeId)
  useEffect(() => {
    setLauncherNodeId(bot.node_id || 'hub')
  }, [bot.id, bot.node_id])
  const [addTabMenuOpen, setAddTabMenuOpen] = useState(false)
  const addTabMenuRef = useRef<HTMLDivElement | null>(null)

  const dynamicTabs = dynamicTabsByBot[bot.id] ?? []
  const [dragBotTabId, setDragBotTabId] = useState<string | null>(null)
  const [dragOverBotTabId, setDragOverBotTabId] = useState<string | null>(null)
  const [dragFileTabId, setDragFileTabId] = useState<string | null>(null)
  const [dragOverFileTabId, setDragOverFileTabId] = useState<string | null>(null)

  const reorderDynamicTab = (sourceId: string, targetId: string) => {
    if (!sourceId || !targetId || sourceId === targetId) return
    setDynamicTabsByBot((prev) => {
      const cur = prev[bot.id] ?? []
      const fromIdx = cur.findIndex((t) => t.id === sourceId)
      const toIdx = cur.findIndex((t) => t.id === targetId)
      if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return prev
      const next = [...cur]
      const [moved] = next.splice(fromIdx, 1)
      next.splice(toIdx, 0, moved)
      return { ...prev, [bot.id]: next }
    })
  }
  const activeFileTabPath = activeFileTabPathByBot[bot.id] ?? null

  const openDynamicTab = (tab: InspectorDynamicTab) => {
    setDynamicTabsByBot((prev) => {
      const cur = prev[bot.id] ?? []
      if (cur.some((t) => t.id === tab.id)) return prev
      return { ...prev, [bot.id]: [...cur, tab] }
    })
  }

  const openFileTab = (filePath: string, requestLoad = true, nodeId?: string) => {
    const clean = filePath.trim()
    if (!clean) return
    const label = clean.split('/').pop() || clean
    openDynamicTab({
      id: `file:${clean}`,
      kind: 'file',
      label,
      path: clean,
      nodeId: nodeId ?? botNodeId
    })
    setActiveFileTabPathByBot((prev) => ({ ...prev, [bot.id]: clean }))
    setRightPane('code')
    if (requestLoad) {
      setRequestedCodeFile((prev) => ({
        path: clean,
        seq: (prev?.seq ?? 0) + 1
      }))
    }
  }

  const closeDynamicTab = (tabId: string) => {
    const cur = dynamicTabsByBot[bot.id] ?? []
    const idx = cur.findIndex((t) => t.id === tabId)
    if (idx === -1) return
    const closing = cur[idx]
    const next = cur.filter((t) => t.id !== tabId)
    setDynamicTabsByBot((prev) => ({ ...prev, [bot.id]: next }))

    const isClosingActive =
      (closing.kind === 'file' &&
        rightPane === 'code' &&
        activeFileTabPath === closing.path) ||
      ((closing.kind === 'files' || closing.kind === 'search') &&
        rightPane === 'code' &&
        !activeFileTabPath) ||
      (closing.kind !== 'file' &&
        closing.kind !== 'files' &&
        closing.kind !== 'search' &&
        closing.kind === rightPane)

    if (!isClosingActive) return

    const fallback = next[Math.min(idx, next.length - 1)]
    if (!fallback) {
      setActiveFileTabPathByBot((prev) => ({ ...prev, [bot.id]: null }))
      setRightPane('tasks')
      return
    }
    if (fallback.kind === 'file' && fallback.path) {
      setActiveFileTabPathByBot((prev) => ({
        ...prev,
        [bot.id]: fallback.path ?? null
      }))
      setRightPane('code')
      setRequestedCodeFile((prev) => ({
        path: fallback.path!,
        seq: (prev?.seq ?? 0) + 1
      }))
    } else if (fallback.kind === 'files' || fallback.kind === 'search' || fallback.kind === 'file') {
      setActiveFileTabPathByBot((prev) => ({ ...prev, [bot.id]: null }))
      setRightPane('code')
      if (fallback.kind === 'search') {
        setRequestedSidebarMode((prev) => ({ mode: 'search', seq: (prev?.seq ?? 0) + 1 }))
      }
    } else {
      setRightPane(fallback.kind)
    }
  }

  useEffect(() => {
    if (rightPane === 'review') {
      openDynamicTab({ id: 'review', kind: 'review', label: 'Review', nodeId: botNodeId })
    } else if (rightPane === 'preview') {
      openDynamicTab({ id: 'preview', kind: 'preview', label: 'Preview', nodeId: botNodeId })
    } else if (rightPane === 'terminal') {
      openDynamicTab({ id: 'terminal', kind: 'terminal', label: 'Terminal', nodeId: botNodeId })
    } else if (rightPane === 'code' && !activeFileTabPath) {
      openDynamicTab({ id: 'files', kind: 'files', label: 'Files', nodeId: botNodeId })
    }
  }, [rightPane, activeFileTabPath]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!addTabMenuOpen) return
    const onDocDown = (e: MouseEvent) => {
      if (
        addTabMenuRef.current &&
        !addTabMenuRef.current.contains(e.target as Node)
      ) {
        setAddTabMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [addTabMenuOpen])

  const [previewScale, setPreviewScale] = useState<'fit' | 'actual'>('fit')
  const [contextPopoverOpen, setContextPopoverOpen] = useState(false)
  const lastCdpWheelRef = useRef(0)

  const flashToast = (msg: string) => {
    setActionToast(msg)
    window.setTimeout(() => {
      setActionToast((cur) => (cur === msg ? null : cur))
    }, 3500)
  }

  const handleOpenArtifact = (rawTarget: string) => {
    const trimmed = rawTarget.trim()
    if (!trimmed) return

    // 1. HTTP/HTTPS URL -> open in right Preview pane
    if (/^https?:\/\//i.test(trimmed)) {
      setUrlInput(trimmed)
      onSetPreviewUrl(trimmed)
      setRightPane('preview')
      flashToast(`Opened ${trimmed} in Preview`)
      return
    }

    // 2. Explicit diff/review pseudo-link -> open Review pane
    if (/^(#review|#diff|diff:|review:)/i.test(trimmed)) {
      setRightPane('review')
      return
    }

    // 3. Workspace, `~/`, or absolute file path (strip file:// and line/col anchors)
    let cleaned = trimmed.replace(/^file:\/\//i, '')
    try {
      cleaned = decodeURIComponent(cleaned)
    } catch {
      // keep raw path if not URI-encoded
    }
    cleaned = cleaned.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '')

    if (!cleaned || cleaned.includes('..')) {
      flashToast(`Cannot preview unsafe path: ${trimmed}`)
      return
    }

    // 3a. Home-relative `~/` path (e.g. ~/.flock/hooks.json) -> daemon expands safely read-only
    if (cleaned.startsWith('~/')) {
      openFileTab(cleaned, true)
      return
    }

    // 3b. Strip active workdir / repo_path prefixes when an absolute path is inside this Bot's workspace
    const prefixes = [bot.workdir, bot.repo_path]
      .filter((p): p is string => Boolean(p))
      .map((p) => p.replace(/\/+$/, ''))
    let matchedWorkspace = false
    for (const prefix of prefixes) {
      if (cleaned === prefix || cleaned.startsWith(`${prefix}/`)) {
        cleaned = cleaned.slice(prefix.length).replace(/^\/+/, '')
        matchedWorkspace = true
        break
      }
    }

    // 3c. Absolute path OUTSIDE this Bot's workdir & repo_path
    if (!matchedWorkspace && cleaned.startsWith('/')) {
      // Allow `~/.flock/...` style absolute paths inside daemon preview; otherwise open in system app
      if (cleaned.includes('/.flock/')) {
        openFileTab(cleaned, true)
        return
      }
      if (window.flockNative?.openPath) {
        void window.flockNative.openPath(cleaned).then((errMsg) => {
          if (!errMsg) return
          if (errMsg.startsWith('FILE_NOT_LOCAL:')) {
            // Path does not exist on this desktop (e.g. remote Hub/node file) — try reading via daemon API
            openFileTab(cleaned, true)
            flashToast(`本机未找到该路径，正在尝试从远端读取：${cleaned}`)
            return
          }
          flashToast(`Unable to open external file: ${errMsg}`)
        })
      } else {
        openFileTab(cleaned, true)
      }
      return
    }

    cleaned = cleaned.replace(/^\.\//, '').replace(/^\/+/, '')
    if (!cleaned) {
      flashToast(`Cannot preview path: ${trimmed}`)
      return
    }

    // Resolve exact or suffix match against known workspace files when available
    let resolved = cleaned
    if (workspaceFiles.length > 0 && !workspaceFiles.includes(cleaned)) {
      const suffixMatch = workspaceFiles.find(
        (f) => f === cleaned || f.endsWith(`/${cleaned}`)
      )
      if (suffixMatch) {
        resolved = suffixMatch
      }
    }

    openFileTab(resolved, true)
  }

  const onFetchFileTreeRef = useRef(onFetchFileTree)
  onFetchFileTreeRef.current = onFetchFileTree
  const fileTreeCacheRef = useRef<
    Record<string, { nodes: FileTreeNode[]; at: number }>
  >({})
  const fileTreeInflightRef = useRef<
    Record<string, Promise<FileTreeNode[]> | undefined>
  >({})

  const fetchFileTreeCached = useMemo(() => {
    const FILE_TREE_CACHE_MS = 15_000
    const MAX_CACHED_FILE_TREES = 8
    return (force = false): Promise<FileTreeNode[]> => {
      const id = bot.id
      if (!force) {
        const cached = fileTreeCacheRef.current[id]
        if (cached && Date.now() - cached.at < FILE_TREE_CACHE_MS) {
          return Promise.resolve(cached.nodes)
        }
        const inflight = fileTreeInflightRef.current[id]
        if (inflight) return inflight
      }
      const p = onFetchFileTreeRef
        .current()
        .then((nodes) => {
          const cache = fileTreeCacheRef.current
          if (id in cache) delete cache[id]
          cache[id] = { nodes, at: Date.now() }
          const keys = Object.keys(cache)
          while (keys.length > MAX_CACHED_FILE_TREES) {
            const oldest = keys.shift()
            if (oldest !== undefined) delete cache[oldest]
          }
          return nodes
        })
        .finally(() => {
          if (fileTreeInflightRef.current[id] === p) {
            delete fileTreeInflightRef.current[id]
          }
        })
      fileTreeInflightRef.current[id] = p
      return p
    }
  }, [bot.id])

  // Keep URL input synced when switching Bots or preview_url changes
  useEffect(() => {
    setUrlInput(
      bot.preview_url === 'about:blank'
        ? 'http://localhost:5173'
        : bot.preview_url
    )
  }, [bot.id, bot.preview_url])

  // Reset transient per-Bot panels & preload file tree ONCE per bot switch (using deduped cache)
  useEffect(() => {
    setMergeResult(null)
    setPrResult(null)
    setVerifyResult(null)
    setMentionTrigger(null)
    let active = true
    fetchFileTreeCached(false)
      .then((nodes) => {
        if (active) setWorkspaceFiles(flattenTreeFiles(nodes))
      })
      .catch(() => {
        if (active) setWorkspaceFiles([])
      })
    return () => {
      active = false
    }
  }, [bot.id, fetchFileTreeCached])

  const lastStepCountByBotRef = useRef<Record<string, number>>({})

  // Restore per-Bot centerTab, inspectorMaximized, and anchor-based scroll position
  useLayoutEffect(() => {
    const isBotSwitch = lastAppliedBotIdRef.current !== bot.id
    if (isBotSwitch) {
      lastAppliedBotIdRef.current = bot.id
      const savedView = viewStateMapRef.current[bot.id]
      if (savedView) {
        if (savedView.centerTab !== centerTab) {
          setCenterTab(savedView.centerTab)
        }
        if (savedView.inspectorMaximized !== inspectorMaximized) {
          setInspectorMaximized(savedView.inspectorMaximized)
        }
      }
    }
    if (centerTab !== 'chat') return
    const el = chatScrollRef.current
    if (!el) return

    const savedView = viewStateMapRef.current[bot.id]
    const savedScroll = savedView?.scrollTop ?? scrollTopByBotRef.current[bot.id]
    const anchorId = savedView?.anchorStepId ?? null
    const anchorOffsetPx = savedView?.anchorOffsetPx ?? 0

    restoreGenRef.current += 1
    const gen = restoreGenRef.current
    restoreInFlightRef.current = true
    setRestoreInFlight(true)

    let rafId = 0
    let attempts = 0
    const tryApply = () => {
      if (restoreGenRef.current !== gen) return
      const container = chatScrollRef.current
      if (!container) {
        restoreInFlightRef.current = false
        setRestoreInFlight(false)
        return
      }
      if (anchorId) {
        const safeId =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(anchorId)
            : anchorId.replace(/"/g, '\\"')
        const target = container.querySelector<HTMLElement>(
          `[data-step-id="${safeId}"]`
        )
        if (target) {
          const cRect = container.getBoundingClientRect()
          const tRect = target.getBoundingClientRect()
          container.scrollTop = container.scrollTop + (tRect.top - cRect.top) + anchorOffsetPx
          scrollTopByBotRef.current[bot.id] = container.scrollTop
          restoreInFlightRef.current = false
          setRestoreInFlight(false)
          return
        }
        if (attempts < 10) {
          attempts += 1
          rafId = window.requestAnimationFrame(tryApply)
          return
        }
      }
      if (typeof savedScroll === 'number') {
        container.scrollTop = savedScroll
      } else {
        container.scrollTop = container.scrollHeight
      }
      scrollTopByBotRef.current[bot.id] = container.scrollTop
      restoreInFlightRef.current = false
      setRestoreInFlight(false)
    }

    tryApply()
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [centerTab, bot.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Persist per-Bot centerTab and inspectorMaximized changes
  useEffect(() => {
    persistBotViewPatch.current(bot.id, {
      centerTab,
      inspectorMaximized,
      rightPane,
      activeFileTabPath: activeFileTabPath ?? null
    })
  }, [bot.id, centerTab, inspectorMaximized, rightPane, activeFileTabPath])

  // Auto-scroll AI chat stream only when new steps arrive while in Chat (without clobbering restored scroll)
  useEffect(() => {
    const prevCount = lastStepCountByBotRef.current[bot.id]
    lastStepCountByBotRef.current[bot.id] = bot.steps.length
    if (centerTab !== 'chat' || restoreInFlightRef.current) return
    if (prevCount === undefined || bot.steps.length <= prevCount) return
    const el = chatScrollRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const latestStep = bot.steps[bot.steps.length - 1]
    if (latestStep?.kind === 'user' || distFromBottom < 180) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [bot.steps.length, bot.id, centerTab, bot.steps])

  useEffect(() => {
    if (!tracePlaying || traceFrames.length <= 1) return
    const timer = window.setInterval(() => {
      setTraceIdx((prev) => (prev + 1) % traceFrames.length)
    }, 650)
    return () => window.clearInterval(timer)
  }, [tracePlaying, traceFrames.length])

  const mentionOptions = mentionTrigger
    ? buildMentionOptions(
        mentionTrigger.query,
        workspaceFiles,
        bots.filter((b) => b.id !== bot.id),
        true
      )
    : []

  const slashOptions = slashTrigger
    ? buildSlashOptions(
        slashTrigger.query,
        skills,
        bot.runtime !== 'shell'
      )
    : []

  const updateChatWithCaret = (next: string, caret: number) => {
    setChatInput(next)
    const mTrig = extractMentionTrigger(next, caret)
    setMentionTrigger(mTrig)
    setMentionIdx(0)
    if (mTrig) {
      setSlashTrigger(null)
    } else {
      const sTrig = extractSlashTrigger(next, caret)
      setSlashTrigger(sTrig)
      setSlashIdx(0)
    }
  }

  const insertMention = (token: string) => {
    if (!mentionTrigger) return
    const caret = chatInputRef.current?.selectionStart ?? chatInput.length
    const before = chatInput.slice(0, mentionTrigger.start)
    const after = chatInput.slice(caret)
    const next = `${before}${token} ${after}`
    setChatInput(next)
    setMentionTrigger(null)
    window.setTimeout(() => {
      const pos = before.length + token.length + 1
      chatInputRef.current?.focus()
      chatInputRef.current?.setSelectionRange(pos, pos)
    }, 0)
  }

  const selectSlashOption = (option: SlashCommandOption) => {
    if (!slashTrigger) return
    if (option.kind === 'compact') {
      setChatInput('')
      setSlashTrigger(null)
      void onCompact()
        .then(() => flashToast('Context compacted into fresh session'))
        .catch((err) =>
          flashToast(err instanceof Error ? err.message : 'Compact failed')
        )
      return
    }
    const caret = chatInputRef.current?.selectionStart ?? chatInput.length
    const before = chatInput.slice(0, slashTrigger.start)
    const after = chatInput.slice(caret)
    const next = `${before}${option.token} ${after}`
    setChatInput(next)
    setSlashTrigger(null)
    window.setTimeout(() => {
      const pos = before.length + option.token.length + 1
      chatInputRef.current?.focus()
      chatInputRef.current?.setSelectionRange(pos, pos)
    }, 0)
  }

  const triggerAtSymbol = () => {
    const el = chatInputRef.current
    const pos = el?.selectionStart ?? chatInput.length
    const prefix = chatInput.slice(0, pos)
    const suffix = chatInput.slice(pos)
    const needsSpace = prefix.length > 0 && !/\s$/.test(prefix)
    const inserted = needsSpace ? ' @' : '@'
    const next = `${prefix}${inserted}${suffix}`
    const nextPos = pos + inserted.length
    updateChatWithCaret(next, nextPos)
    window.setTimeout(() => {
      el?.focus()
      el?.setSelectionRange(nextPos, nextPos)
    }, 0)
  }

  const [pendingAttachments, setPendingAttachments] = useState<
    StepAttachment[]
  >([])
  const replyTargetByBotRef = useRef<Record<string, StoredReplyTarget | null>>(
    loadSavedReplyTargets()
  )
  const replyCustodyByBotRef = useRef<Record<string, number>>({})
  const replySeqRef = useRef(0)
  const [replyTarget, setReplyTarget] = useState<StoredReplyTarget | null>(
    () => replyTargetByBotRef.current[bot.id] ?? null
  )
  const [highlightedStepId, setHighlightedStepId] = useState<string | null>(null)
  const highlightTimerRef = useRef<number | null>(null)
  const replyTargetLatestRef = useRef<StoredReplyTarget | null>(replyTarget)
  replyTargetLatestRef.current = replyTarget
  const [uploadingImage, setUploadingImage] = useState(false)
  const [dragOverComposer, setDragOverComposer] = useState(false)
  const [composerMenuOpen, setComposerMenuOpen] = useState(false)
  const [checkpointsOpen, setCheckpointsOpen] = useState(false)
  const [rewindingId, setRewindingId] = useState<string | null>(null)

  const assignReplyTarget = (
    targetBotId: string,
    next: StoredReplyTarget | null
  ) => {
    replyCustodyByBotRef.current[targetBotId] =
      (replyCustodyByBotRef.current[targetBotId] ?? 0) + 1
    replyTargetByBotRef.current[targetBotId] = next
    persistReplyTargets(replyTargetByBotRef.current)
    if (targetBotId === activeDraftBotIdRef.current) {
      setReplyTarget(next)
    }
  }

  const handleReplyToStep = (step: BotTimelineStep) => {
    const authorLabel =
      step.kind === 'user'
        ? 'You'
        : step.kind === 'bot'
          ? bot.name
          : step.kind === 'annotation'
            ? 'Visual / Diff Feedback'
            : step.kind === 'handoff'
              ? 'Task Handoff'
              : step.kind === 'error'
                ? 'Error'
                : 'System'
    replySeqRef.current += 1
    const excerpt = buildClientReplyExcerpt(step.text, step.attachments, 160)
    assignReplyTarget(bot.id, {
      step_id: step.id,
      author_label: authorLabel,
      excerpt,
      timestamp: step.timestamp,
      client_id: `${Date.now().toString(36)}-${replySeqRef.current}`,
      saved_at: Date.now()
    })
    window.requestAnimationFrame(() => chatInputRef.current?.focus())
  }

  const handleJumpToStep = (stepId: string) => {
    const container = chatScrollRef.current
    if (!container) return
    const existsInLoaded = bot.steps.some((s) => s.id === stepId)
    if (!existsInLoaded) {
      flashToast(
        bot.steps_has_more
          ? 'Quoted message is in earlier history — scroll up to load more'
          : 'Quoted message is no longer available'
      )
      return
    }
    // Always set highlightedStepId FIRST so ChatMessageStream shifts/expands its
    // sliding DOM window if the target row was recycled out of the DOM.
    setHighlightedStepId(stepId)
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current)
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedStepId((curr) => (curr === stepId ? null : curr))
    }, 2000)

    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(stepId)
        : stepId.replace(/"/g, '\\"')
    const tryScroll = (attemptsLeft: number) => {
      const target = container.querySelector(
        `[data-step-id="${escaped}"]`
      ) as HTMLElement | null
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
        return
      }
      if (attemptsLeft > 0) {
        window.requestAnimationFrame(() => tryScroll(attemptsLeft - 1))
      }
    }
    tryScroll(6)
  }

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current)
      }
    }
  }, [])

  // Row 17: Per-Bot isolated composer drafts (text + attachments + reply target) so switching Bots never leaks drafts
  const draftsByBotRef = useRef<
    Record<string, { text: string; attachments: StepAttachment[] }>
  >({})
  const activeDraftBotIdRef = useRef<string>(bot.id)
  const chatInputLatestRef = useRef<string>(chatInput)
  const pendingAttachmentsLatestRef = useRef<StepAttachment[]>(pendingAttachments)
  chatInputLatestRef.current = chatInput
  pendingAttachmentsLatestRef.current = pendingAttachments

  useLayoutEffect(() => {
    const prevId = activeDraftBotIdRef.current
    if (prevId !== bot.id) {
      draftsByBotRef.current[prevId] = {
        text: chatInputLatestRef.current,
        attachments: pendingAttachmentsLatestRef.current
      }
      replyTargetByBotRef.current[prevId] = replyTargetLatestRef.current
      activeDraftBotIdRef.current = bot.id
      const restored = draftsByBotRef.current[bot.id] ?? {
        text: '',
        attachments: []
      }
      setChatInput(restored.text)
      setPendingAttachments(restored.attachments)
      setReplyTarget(replyTargetByBotRef.current[bot.id] ?? null)
      setMentionTrigger(null)
      setContextPopoverOpen(false)
      lastSubmitRef.current = { text: '', at: 0 }
      window.requestAnimationFrame(() => {
        const el = chatInputRef.current
        if (el) {
          el.style.height = 'auto'
          el.style.height = `${Math.min(el.scrollHeight, 144)}px`
        }
      })
    }
  }, [bot.id])

  const previewUrlsRef = useRef<Record<string, string>>({})
  const pendingUploadIdsRef = useRef<Set<string>>(new Set())
  const activeUploadCountRef = useRef(0)

  const revokePreviewUrl = (id: string) => {
    const url = previewUrlsRef.current[id]
    if (url && url.startsWith('blob:')) {
      URL.revokeObjectURL(url)
    }
    delete previewUrlsRef.current[id]
  }

  useEffect(() => {
    return () => {
      for (const url of Object.values(previewUrlsRef.current)) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url)
      }
      previewUrlsRef.current = {}
    }
  }, [])

  const pendingFileSizesRef = useRef<Record<string, number>>({})

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  const getFileExtLabel = (filename: string, mime?: string): string => {
    const dot = filename.lastIndexOf('.')
    if (dot > 0 && dot < filename.length - 1) {
      return filename.slice(dot + 1).slice(0, 4).toUpperCase()
    }
    if (mime && mime.includes('/')) {
      const sub = mime.split('/')[1]?.split('+')[0]?.trim()
      if (sub && sub !== 'octet-stream') return sub.slice(0, 4).toUpperCase()
    }
    return 'FILE'
  }

  const attachFiles = async (files: FileList | File[]) => {
    const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
    const getLocalPath = (f: File): string =>
      window.flockNative?.getPathForFile?.(f) ||
      ((f as File & { path?: string }).path ?? '')

    const sourceNodeId = resolveSourceNodeId(nodes)
    const formatInsertedPath = (rawPath: string): string =>
      formatTaggedLocalFilePath(sourceNodeId, rawPath)

    const appendPathsToDraft = (targetBotId: string, paths: string[]) => {
      if (paths.length === 0) return
      const formatted = paths.map(formatInsertedPath).join('\n')
      const mergeText = (current: string) => {
        if (!current.trim()) return formatted
        const sep = current.endsWith('\n') || current.endsWith(' ') ? '' : '\n'
        return `${current}${sep}${formatted}`
      }
      if (activeDraftBotIdRef.current === targetBotId) {
        setChatInput((prev) => mergeText(prev))
      } else {
        const prevDraft = draftsByBotRef.current[targetBotId] ?? {
          text: '',
          attachments: []
        }
        draftsByBotRef.current[targetBotId] = {
          text: mergeText(prevDraft.text),
          attachments: prevDraft.attachments
        }
      }
    }

    const incoming = Array.from(files).filter((f) => {
      if (!f) return false
      if (f.size > 0) return true
      const localPath = getLocalPath(f)
      return Boolean(localPath && window.flockNative?.readLocalFile)
    })
    if (incoming.length === 0) return

    const targetBotId = bot.id
    const accepted: File[] = []
    const fallbackPaths: string[] = []
    const fallbackNames: string[] = []
    for (const f of incoming) {
      if (f.size > MAX_ATTACHMENT_BYTES) {
        const localPath = getLocalPath(f)
        if (localPath) {
          fallbackPaths.push(localPath)
          fallbackNames.push(f.name || localPath.split(/[\\/]/).pop() || 'File')
        } else {
          flashToast(`"${f.name || 'File'}" exceeds 10 MB limit`)
        }
      } else {
        accepted.push(f)
      }
    }
    if (fallbackPaths.length > 0) {
      appendPathsToDraft(targetBotId, fallbackPaths)
      const label =
        fallbackNames.length === 1
          ? `"${fallbackNames[0]}"`
          : `${fallbackNames.length} files`
      flashToast(`${label} > 10 MB — inserted path ([node:${sourceNodeId}])`)
    }
    if (accepted.length === 0) return

    // Optimistic previews: blob URL for images, metadata chip for other files
    const tasks = accepted.map((file) => {
      const isImage = file.type.startsWith('image/')
      const tempId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const blobUrl = isImage ? URL.createObjectURL(file) : null
      if (blobUrl) {
        previewUrlsRef.current[tempId] = blobUrl
      }
      pendingFileSizesRef.current[tempId] = file.size
      pendingUploadIdsRef.current.add(tempId)
      const fallbackName = isImage ? 'pasted-image.png' : 'pasted-file'
      const fallbackMime = isImage ? 'image/png' : 'application/octet-stream'
      const placeholder: StepAttachment = {
        id: tempId,
        filename: file.name || fallbackName,
        mime_type: file.type || fallbackMime,
        path: ''
      }
      return { file, isImage, tempId, blobUrl, placeholder }
    })

    if (activeDraftBotIdRef.current === targetBotId) {
      setPendingAttachments((prev) => [
        ...prev,
        ...tasks.map((t) => t.placeholder)
      ])
    } else {
      const prevDraft = draftsByBotRef.current[targetBotId] ?? {
        text: '',
        attachments: []
      }
      draftsByBotRef.current[targetBotId] = {
        text: prevDraft.text,
        attachments: [
          ...prevDraft.attachments,
          ...tasks.map((t) => t.placeholder)
        ]
      }
    }

    activeUploadCountRef.current += tasks.length
    setUploadingImage(true)

    const INLINE_DATA_URL_MAX_BYTES = 16 * 1024

    await Promise.all(
      tasks.map(async ({ file, isImage, tempId, blobUrl }) => {
        try {
          let dataUrl = ''
          let base64 = ''
          let uploadName = file.name || (isImage ? 'pasted-image.png' : 'pasted-file')
          let uploadSize = file.size
          const uploadMime =
            file.type || (isImage ? 'image/png' : 'application/octet-stream')

          const localPath =
            window.flockNative?.getPathForFile?.(file) ||
            ((file as File & { path?: string }).path ?? '')

          const readFromNative = async () => {
            if (!localPath || !window.flockNative?.readLocalFile) {
              throw new Error('Failed to read file')
            }
            const nativeRes = await window.flockNative.readLocalFile(localPath)
            base64 = nativeRes.base64
            uploadName = nativeRes.filename || uploadName
            uploadSize = nativeRes.size
            if (isImage && uploadSize <= INLINE_DATA_URL_MAX_BYTES) {
              dataUrl = `data:${uploadMime};base64,${base64}`
            }
          }

          if (file.size === 0 && localPath && window.flockNative?.readLocalFile) {
            await readFromNative()
          } else {
            try {
              dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader()
                reader.onload = () => resolve(String(reader.result || ''))
                reader.onerror = () =>
                  reject(
                    new Error(
                      reader.error?.message
                        ? `Failed to read file: ${reader.error.message}`
                        : 'Failed to read file'
                    )
                  )
                reader.readAsDataURL(file)
              })
              const commaIdx = dataUrl.indexOf(',')
              base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl
            } catch (readErr) {
              if (localPath && window.flockNative?.readLocalFile) {
                await readFromNative()
              } else {
                throw readErr
              }
            }
          }

          const uploaded = await onUploadAttachment(uploadName, uploadMime, base64)
          // Keep blob preview mapped to the real ID so image thumbnails never flicker
          if (blobUrl) {
            previewUrlsRef.current[uploaded.id] = blobUrl
            delete previewUrlsRef.current[tempId]
          }
          pendingFileSizesRef.current[uploaded.id] = uploadSize
          delete pendingFileSizesRef.current[tempId]
          pendingUploadIdsRef.current.delete(tempId)

          const nextAtt: StepAttachment = {
            id: uploaded.id,
            filename: uploaded.filename,
            mime_type: uploaded.mime_type,
            path: uploaded.path,
            ...(isImage && dataUrl && uploadSize <= INLINE_DATA_URL_MAX_BYTES
              ? { data_url: dataUrl }
              : {})
          }
          const replaceInList = (list: StepAttachment[]) =>
            list.map((a) => (a.id === tempId ? nextAtt : a))
          if (activeDraftBotIdRef.current === targetBotId) {
            setPendingAttachments(replaceInList)
          } else {
            const prevDraft = draftsByBotRef.current[targetBotId] ?? {
              text: '',
              attachments: []
            }
            draftsByBotRef.current[targetBotId] = {
              text: prevDraft.text,
              attachments: replaceInList(prevDraft.attachments)
            }
          }
        } catch (err) {
          pendingUploadIdsRef.current.delete(tempId)
          delete pendingFileSizesRef.current[tempId]
          revokePreviewUrl(tempId)
          const removeFromList = (list: StepAttachment[]) =>
            list.filter((a) => a.id !== tempId)
          if (activeDraftBotIdRef.current === targetBotId) {
            setPendingAttachments(removeFromList)
          } else {
            const prevDraft = draftsByBotRef.current[targetBotId] ?? {
              text: '',
              attachments: []
            }
            draftsByBotRef.current[targetBotId] = {
              text: prevDraft.text,
              attachments: removeFromList(prevDraft.attachments)
            }
          }
          const localPath = getLocalPath(file)
          const errMsg = err instanceof Error ? err.message : ''
          if (localPath && /exceeds\s+10\s*MB/i.test(errMsg)) {
            appendPathsToDraft(targetBotId, [localPath])
            const displayName =
              file.name || localPath.split(/[\\/]/).pop() || 'File'
            flashToast(`"${displayName}" > 10 MB — inserted path ([node:${sourceNodeId}])`)
          } else {
            flashToast(errMsg || 'Failed to attach file')
          }
        } finally {
          activeUploadCountRef.current = Math.max(
            0,
            activeUploadCountRef.current - 1
          )
          if (activeUploadCountRef.current === 0) {
            setUploadingImage(false)
          }
        }
      })
    )
  }

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? [])
    let pastedFiles = items
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((f): f is File => f !== null)
    if (pastedFiles.length === 0 && e.clipboardData?.files?.length) {
      pastedFiles = Array.from(e.clipboardData.files)
    }
    if (pastedFiles.length > 0) {
      e.preventDefault()
      void attachFiles(pastedFiles)
    }
  }

  const handleRewind = async (checkpointId: string) => {
    setRewindingId(checkpointId)
    try {
      await onRewindCheckpoint(checkpointId)
      setCheckpointsOpen(false)
      flashToast('Workspace & conversation rewound to checkpoint')
    } catch (err) {
      flashToast(
        err instanceof Error ? err.message : 'Failed to rewind checkpoint'
      )
    } finally {
      setRewindingId(null)
    }
  }

  const [loadingOlderSteps, setLoadingOlderSteps] = useState(false)
  const [olderStepsError, setOlderStepsError] = useState(false)
  const [showJumpToBottom, setShowJumpToBottom] = useState(false)
  const autoLoadCountByBotRef = useRef<Record<string, number>>({})
  const MAX_AUTO_LOAD_PAGES = 5
  const isBotActive =
    bot.status === 'thinking' ||
    bot.status === 'coding' ||
    bot.status === 'inspecting_ui'

  const handleLoadOlderSteps = async (isManualRetry = false) => {
    if (!onLoadOlderSteps || loadingOlderSteps || !bot.steps_has_more) return
    const el = chatScrollRef.current
    const prevScrollHeight = el?.scrollHeight ?? 0
    const prevScrollTop = el?.scrollTop ?? 0
    setLoadingOlderSteps(true)
    if (isManualRetry) {
      setOlderStepsError(false)
    }
    try {
      const loaded = await onLoadOlderSteps()
      if (!loaded) {
        setOlderStepsError(true)
        return
      }
      setOlderStepsError(false)
      if (el) {
        window.requestAnimationFrame(() => {
          const delta = el.scrollHeight - prevScrollHeight
          if (delta > 0) {
            el.scrollTop = prevScrollTop + delta
            scrollTopByBotRef.current[bot.id] = el.scrollTop
          }
        })
      }
    } catch {
      setOlderStepsError(true)
    } finally {
      setLoadingOlderSteps(false)
    }
  }

  // Reset error flag and update jump-to-bottom visibility when switching bots
  useEffect(() => {
    setOlderStepsError(false)
    const el = chatScrollRef.current
    if (!el) {
      setShowJumpToBottom(false)
      return
    }
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    setShowJumpToBottom(distFromBottom > 240)
  }, [bot.id, centerTab])

  // Row 47: Bounded auto-load of earlier steps on Bot open/switch when idle
  useEffect(() => {
    if (centerTab !== 'chat') return
    if (!onLoadOlderSteps || !bot.steps_has_more || loadingOlderSteps || olderStepsError) return
    if (isBotActive) return
    const count = autoLoadCountByBotRef.current[bot.id] ?? 0
    if (count >= MAX_AUTO_LOAD_PAGES) return
    autoLoadCountByBotRef.current[bot.id] = count + 1
    void handleLoadOlderSteps(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, centerTab, bot.steps_has_more, bot.steps.length, isBotActive, olderStepsError, loadingOlderSteps])

  // Row 54: Cmd+ArrowDown / Ctrl+End jumps smoothly to the bottom of the chat stream
  useEffect(() => {
    if (centerTab !== 'chat') return
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey && e.key === 'ArrowDown') || (e.ctrlKey && e.key === 'End')) {
        const el = chatScrollRef.current
        if (!el) return
        e.preventDefault()
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
        setShowJumpToBottom(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [centerTab])

  const scrollToChatBottom = () => {
    const el = chatScrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    setShowJumpToBottom(false)
  }

  const [isMultilineComposer, setIsMultilineComposer] = useState(false)

  const submitChat = () => {
    if (!chatInput.trim() && pendingAttachments.length === 0) return
    if (
      pendingAttachments.some((a) => pendingUploadIdsRef.current.has(a.id))
    ) {
      flashToast('Uploading attachment, please wait a moment…')
      return
    }
    const allImages = pendingAttachments.every((a) =>
      a.mime_type.startsWith('image/')
    )
    const msg =
      chatInput.trim() ||
      `Please inspect the attached ${allImages ? 'image' : 'file'}${pendingAttachments.length > 1 ? 's' : ''}.`
    const now = Date.now()
    if (
      pendingAttachments.length === 0 &&
      lastSubmitRef.current.text === msg &&
      now - lastSubmitRef.current.at < 350
    ) {
      return
    }
    lastSubmitRef.current = { text: msg, at: now }
    const sentAttachments = pendingAttachments
    const isBareCompact =
      sentAttachments.length === 0 &&
      msg.toLowerCase() === '/compact' &&
      bot.runtime !== 'shell'
    const capturedReply = isBareCompact ? null : replyTarget
    const sentReplyToStepId = capturedReply?.step_id
    draftsByBotRef.current[bot.id] = { text: '', attachments: [] }
    setChatInput('')
    setPendingAttachments([])
    if (
      capturedReply &&
      (!capturedReply.client_id ||
        replyTargetByBotRef.current[bot.id]?.client_id === capturedReply.client_id)
    ) {
      assignReplyTarget(bot.id, null)
    }
    for (const att of sentAttachments) {
      revokePreviewUrl(att.id)
      delete pendingFileSizesRef.current[att.id]
    }
    setIsMultilineComposer(false)
    setMentionTrigger(null)
    if (chatInputRef.current) {
      chatInputRef.current.style.height = 'auto'
    }
    if (isBareCompact) {
      void onCompact()
        .then(() => flashToast('Context compacted into fresh session'))
        .catch((err) =>
          flashToast(err instanceof Error ? err.message : 'Compact failed')
        )
      return
    }
    const sent = onSendMessage(msg, sentAttachments, sentReplyToStepId)
    if (sent === false) {
      flashToast('连接断开，消息已暂存，重连后将自动发送')
    }
  }

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = urlInput.trim()
    if (!trimmed) return
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `http://${trimmed}`
    setUrlInput(normalized)
    onSetPreviewUrl(normalized)
  }

  const handleCdpClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (interactMode !== 'interact' || !viewportRef.current) return
    viewportRef.current.focus()
    const rect = viewportRef.current.getBoundingClientRect()
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
    onBrowserInteract({ action: 'click', x, y })
  }

  const handleCdpWheel = (e: React.WheelEvent<HTMLImageElement>) => {
    // Allow Alt+Wheel (or Draw mode) to scroll the host Preview panel itself
    if (interactMode !== 'interact' || e.altKey) return
    e.stopPropagation()
    const now = Date.now()
    if (now - lastCdpWheelRef.current < 50) return
    lastCdpWheelRef.current = now
    onBrowserInteract({
      action: 'scroll',
      delta_x: e.deltaX,
      delta_y: e.deltaY
    })
  }

  const handleCdpKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (interactMode !== 'interact' || !viewportFrame) return
    if (e.metaKey || e.ctrlKey) return
    const specialKeys = new Set([
      'Enter',
      'Backspace',
      'Tab',
      'Escape',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight'
    ])
    if (specialKeys.has(e.key)) {
      e.preventDefault()
      onBrowserInteract({ action: 'key_press', key: e.key })
    } else if (e.key.length === 1) {
      e.preventDefault()
      onBrowserInteract({ action: 'type', text: e.key })
    }
  }

  const loadReviewData = async () => {
    setMergeResult(null)
    setPrResult(null)
    setVerifyResult(null)
    setTracePlaying(false)
    setTraceIdx(0)
    setDiffLoading(true)
    try {
      const [diff, frames] = await Promise.all([
        onFetchDiff(),
        onFetchVisualTrace()
      ])
      setDiffSummary(diff)
      setTraceFrames(frames)
      if (frames.length > 0) {
        setTraceIdx(frames.length - 1)
      }
    } catch {
      setDiffSummary(null)
      setTraceFrames([])
    } finally {
      setDiffLoading(false)
    }
  }

  useEffect(() => {
    if (rightPane === 'review') {
      void loadReviewData()
    } else {
      setTracePlaying(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rightPane, bot.id])

  const handleMerge = async () => {
    setMergeBusy(true)
    try {
      const res = await onMerge()
      setMergeResult(res)
    } finally {
      setMergeBusy(false)
    }
  }

  const handleCreatePr = async () => {
    setPrBusy(true)
    try {
      const res = await onCreatePr()
      setPrResult(res)
    } finally {
      setPrBusy(false)
    }
  }

  const handleVerify = async () => {
    setVerifyBusy(true)
    try {
      const res = await onVerifyBot()
      setVerifyResult(res)
      if (!res.ran) {
        flashToast(res.output || 'No .flock.json verify hooks configured')
      } else if (res.passed) {
        flashToast('Verify hooks passed!')
      } else {
        flashToast('Verify failed — errors sent to Bot to self-heal')
      }
    } catch {
      flashToast('Failed to run verify hooks')
    } finally {
      setVerifyBusy(false)
    }
  }

  const statusMeta = STATUS_BADGE[bot.status]
  const parentBot = bot.parent_bot_id
    ? bots.find((b) => b.id === bot.parent_bot_id) ?? null
    : null
  const rootBot = useMemo(() => {
    let cur: BotState = bot
    const seen = new Set<string>([cur.id])
    while (cur.parent_bot_id) {
      const next = bots.find((b) => b.id === cur.parent_bot_id)
      if (!next || seen.has(next.id)) break
      seen.add(next.id)
      cur = next
    }
    return cur
  }, [bot, bots])

  const childTasks = useMemo(() => {
    const childrenByParent = new Map<string, BotState[]>()
    for (const b of bots) {
      const pid = b.parent_bot_id
      if (!pid) continue
      const list = childrenByParent.get(pid)
      if (list) {
        list.push(b)
      } else {
        childrenByParent.set(pid, [b])
      }
    }
    const descendants: BotState[] = []
    const queue = [rootBot.id]
    const visited = new Set<string>([rootBot.id])
    for (let qi = 0; qi < queue.length; qi++) {
      const children = childrenByParent.get(queue[qi])
      if (!children) continue
      for (const child of children) {
        if (!visited.has(child.id)) {
          visited.add(child.id)
          descendants.push(child)
          queue.push(child.id)
        }
      }
    }
    return descendants
  }, [bots, rootBot.id])

  const openTabs = useMemo(() => {
    const byId = new Map(bots.map((b) => [b.id, b]))
    const resolved = openTabIds
      .map((id) => byId.get(id))
      .filter((b): b is BotState => Boolean(b))
    if (!resolved.some((b) => b.id === bot.id)) {
      resolved.push(bot)
    }
    return resolved
  }, [bots, openTabIds, bot])

  return (
    <div
      ref={splitContainerRef}
      className="relative flex h-full min-w-0 flex-1 overflow-hidden bg-white dark:bg-[#09090B]"
    >
      {actionToast && (
        <div className="pointer-events-none absolute right-4 top-12 z-50 rounded-xl border border-zinc-200 bg-white/95 px-3 py-1.5 text-xs font-medium text-zinc-800 shadow-lg dark:border-white/15 dark:bg-zinc-900/95 dark:text-zinc-100">
          {actionToast}
        </div>
      )}

      {/* CENTER STAGE: Core AI Interaction Canvas (owns its own h-10 top bar) */}
      {!(rightPane !== 'hidden' && inspectorMaximized) && (
        <section className="flex min-w-0 flex-1 flex-col bg-white dark:bg-[#09090B]">
          {/* Center Column Top Bar: Session Tabs + View Switch + Actions (aligned with Left & Right h-10 bars) */}
          <header
            className={`titlebar-drag flex h-10 shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] bg-white pr-3 dark:border-white/[0.08] dark:bg-[#09090B] ${
              !leftSidebarOpen && isMacDesktop ? 'pl-[76px]' : 'pl-2.5'
            }`}
          >
            {/* Left: Expand sidebar button + Scrollable Session Tabs + New Bot (+) */}
            <div className="titlebar-no-drag flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {!leftSidebarOpen && (
                <button
                  type="button"
                  onClick={onToggleLeftSidebar}
                  className="mr-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                  title="Expand Left Sidebar (⌘B)"
                >
                  <PanelLeft className="h-3.5 w-3.5" />
                </button>
              )}

              {openTabs.map((tabBot) => {
                const isCurrent = tabBot.id === bot.id
                const tabStatus = STATUS_BADGE[tabBot.status]
                const isTaskTab = Boolean(tabBot.parent_bot_id)
                const isTabActive =
                  tabBot.status === 'thinking' ||
                  tabBot.status === 'coding' ||
                  tabBot.status === 'inspecting_ui'

                const isDraggingTab = dragBotTabId === tabBot.id
                const isDropTargetTab =
                  dragOverBotTabId === tabBot.id &&
                  dragBotTabId !== null &&
                  dragBotTabId !== tabBot.id

                return (
                  <div
                    key={tabBot.id}
                    draggable
                    onDragStart={(e) => {
                      setDragBotTabId(tabBot.id)
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('text/plain', tabBot.id)
                    }}
                    onDragOver={(e) => {
                      if (!dragBotTabId || dragBotTabId === tabBot.id) return
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                      if (dragOverBotTabId !== tabBot.id) {
                        setDragOverBotTabId(tabBot.id)
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverBotTabId === tabBot.id) {
                        setDragOverBotTabId(null)
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      if (dragBotTabId && dragBotTabId !== tabBot.id) {
                        onReorderTabs?.(dragBotTabId, tabBot.id)
                      }
                      setDragBotTabId(null)
                      setDragOverBotTabId(null)
                    }}
                    onDragEnd={() => {
                      setDragBotTabId(null)
                      setDragOverBotTabId(null)
                    }}
                    onClick={() => onSelectBot(tabBot.id)}
                    title={`${tabBot.name}${isTaskTab ? ' (Task)' : ''} · ${tabStatus.label}`}
                    className={`group flex h-7 max-w-[168px] shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-md px-2 text-xs transition-colors ${
                      isCurrent
                        ? 'bg-black/[0.06] font-medium text-neutral-950 dark:bg-white/[0.1] dark:text-neutral-50'
                        : 'text-neutral-500 hover:bg-black/[0.035] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
                    } ${isDraggingTab ? 'opacity-45' : ''} ${
                      isDropTargetTab
                        ? 'ring-2 ring-inset ring-neutral-900/40 dark:ring-neutral-100/50'
                        : ''
                    }`}
                  >
                    {isTaskTab ? (
                      <GitFork
                        className={`h-3 w-3 shrink-0 ${
                          isTabActive
                            ? 'animate-pulse text-emerald-500'
                            : 'opacity-55'
                        }`}
                      />
                    ) : (
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${tabStatus.dot}`}
                      />
                    )}
                    <span className="truncate">{tabBot.name}</span>
                    {openTabs.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onCloseTab(tabBot.id)
                        }}
                        className={`-mr-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-neutral-400 transition-opacity hover:bg-black/[0.08] hover:text-neutral-800 dark:hover:bg-white/[0.12] dark:hover:text-neutral-100 ${
                          isCurrent
                            ? 'opacity-60 hover:opacity-100'
                            : 'opacity-0 group-hover:opacity-75 hover:!opacity-100'
                        }`}
                        title="Close tab"
                        aria-label={`Close ${tabBot.name} tab`}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                )
              })}

              <button
                type="button"
                onClick={onNewBot}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                title="New Bot (⌘N)"
                aria-label="New Bot"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>

              {bot.rate_limited && (
                <span className="ml-1 inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                  <AlertTriangle className="h-3 w-3" />
                  429
                </span>
              )}
            </div>

            {/* Right: Chat | Terminal switch + Checkpoints + Verify + Right Sidebar toggle */}
            <div className="titlebar-no-drag flex shrink-0 items-center gap-1">
              <div className="mr-1 flex shrink-0 items-center rounded-lg border border-black/[0.07] bg-[#FAFAFA] p-0.5 text-[11px] dark:border-white/[0.08] dark:bg-zinc-900">
                <button
                  type="button"
                  onClick={() => setCenterTab('chat')}
                  className={`flock-press relative flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors ${
                    centerTab === 'chat'
                      ? 'font-medium text-zinc-900 dark:text-white'
                      : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400'
                  }`}
                >
                  {centerTab === 'chat' && (
                    <motion.span
                      layoutId="bot-stage-center-tab"
                      transition={SPRING_SNAPPY}
                      className="pointer-events-none absolute inset-0 rounded-md bg-white shadow-2xs dark:bg-white/10"
                    />
                  )}
                  <MessageSquare className="relative z-10 h-3 w-3" />
                  <span className="relative z-10">Chat</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCenterTab('terminal')}
                  className={`flock-press relative flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors ${
                    centerTab === 'terminal'
                      ? 'font-medium text-zinc-900 dark:text-white'
                      : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400'
                  }`}
                >
                  {centerTab === 'terminal' && (
                    <motion.span
                      layoutId="bot-stage-center-tab"
                      transition={SPRING_SNAPPY}
                      className="pointer-events-none absolute inset-0 rounded-md bg-white shadow-2xs dark:bg-white/10"
                    />
                  )}
                  <Terminal className="relative z-10 h-3 w-3" />
                  <span className="relative z-10">Terminal</span>
                </button>
              </div>
              {(bot.checkpoints?.length ?? 0) > 0 && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setCheckpointsOpen((v) => !v)}
                    className={`flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors ${
                      checkpointsOpen
                        ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
                        : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
                    }`}
                    title="View turn checkpoints & rewind workspace"
                  >
                    <History className="h-3.5 w-3.5" />
                    <span className="font-mono text-[10px]">
                      {bot.checkpoints?.length}
                    </span>
                  </button>

                  {checkpointsOpen && (
                    <div className="absolute right-0 top-8 z-40 w-72 overflow-hidden rounded-xl border border-black/[0.08] bg-white shadow-xl dark:border-white/[0.1] dark:bg-[#141417]">
                      <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-2 text-[11px] font-medium text-neutral-700 dark:border-white/[0.08] dark:text-neutral-200">
                        <span>Checkpoints (Rewind)</span>
                        <button
                          type="button"
                          onClick={() => setCheckpointsOpen(false)}
                          className="text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="max-h-60 overflow-y-auto p-1">
                        {[...(bot.checkpoints ?? [])].reverse().map((ckpt) => (
                          <div
                            key={ckpt.id}
                            className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11px] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-medium text-neutral-800 dark:text-neutral-200">
                                {ckpt.label}
                              </p>
                              <p className="font-mono text-[10px] text-neutral-400">
                                {ckpt.commit_sha.slice(0, 7)} ·{' '}
                                {new Date(ckpt.created_at).toLocaleTimeString(
                                  [],
                                  {
                                    hour: '2-digit',
                                    minute: '2-digit'
                                  }
                                )}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={rewindingId === ckpt.id}
                              onClick={() => void handleRewind(ckpt.id)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 py-1 text-[10px] font-medium text-neutral-700 hover:bg-neutral-950 hover:text-white disabled:opacity-50 dark:border-white/[0.1] dark:bg-[#0F0F12] dark:text-neutral-200 dark:hover:bg-neutral-100 dark:hover:text-neutral-950"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              {rewindingId === ckpt.id ? '…' : 'Rewind'}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                disabled={verifyBusy}
                onClick={() => void handleVerify()}
                className="flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 disabled:opacity-50 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                title="Run .flock.json verify hooks (auto-heals Bot on failure)"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {verifyBusy ? '…' : 'Verify'}
              </button>

              {rightPane === 'hidden' && (
                <button
                  type="button"
                  onClick={onToggleRightSidebar}
                  className="relative flex h-6 w-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                  title="Expand Right Sidebar — Tasks / Bot 设置 / Review / Code / Preview (⌘\)"
                  aria-label="Toggle Right Sidebar"
                >
                  <PanelRight className="h-3.5 w-3.5" />
                  {(childTasks.length > 0 || (bot.diff_files ?? 0) > 0) && (
                    <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-neutral-900 dark:bg-neutral-100" />
                  )}
                </button>
              )}
            </div>
          </header>
          {centerTab === 'terminal' ? (
            <div className="flex-1 overflow-hidden p-3">
              <div className="h-full overflow-hidden rounded-xl border border-slate-200 dark:border-white/10">
                <ErrorBoundary label="Terminal" resetKey={bot.id}>
                  <React.Suspense fallback={<PaneLoadingFallback label="Terminal" />}>
                    <TerminalPane
                      log={terminalLog}
                      theme={theme}
                      onInput={onSendTerminalInput}
                      onResize={onResizeTerminal}
                    />
                  </React.Suspense>
                </ErrorBoundary>
              </div>
            </div>
          ) : (
            <>
              {/* Centered AI Conversation Stream */}
              <div
                ref={chatScrollRef}
                onScroll={(e) => {
                  const el = e.currentTarget
                  scrollTopByBotRef.current[bot.id] = el.scrollTop
                  if (!restoreInFlightRef.current) {
                    const anchor = findAnchorStepInContainer(el)
                    persistBotViewPatch.current(bot.id, {
                      anchorStepId: anchor?.stepId ?? null,
                      anchorOffsetPx: anchor?.offsetPx ?? 0,
                      scrollTop: el.scrollTop,
                      scrollHeight: el.scrollHeight,
                      chatWindow:
                        chatWindowByBotRef.current[bot.id] ?? DEFAULT_CHAT_WINDOW
                    })
                  }
                  const distFromBottom =
                    el.scrollHeight - el.scrollTop - el.clientHeight
                  setShowJumpToBottom(distFromBottom > 240)
                  if (
                    !restoreInFlightRef.current &&
                    el.scrollTop < 160 &&
                    !isBotActive &&
                    bot.steps_has_more &&
                    !loadingOlderSteps &&
                    !olderStepsError &&
                    onLoadOlderSteps
                  ) {
                    void handleLoadOlderSteps(false)
                  }
                }}
                className="relative flex-1 overflow-x-hidden overflow-y-auto px-6 py-6"
              >
                <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4">
                  {/* Empty state for newly created Bots with no messages yet */}
                  {bot.steps.length === 0 && (
                    <div className="flex flex-col items-center justify-center py-16 text-center">
                      <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-xl border border-black/[0.08] bg-[#FAFAFA] text-neutral-600 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-300">
                        <Bot className="h-4 w-4" />
                      </div>
                      <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                        {bot.name} is ready
                      </p>
                      <p className="mt-1 max-w-sm text-xs text-neutral-500 dark:text-neutral-400">
                        Send a message below to start coding with{' '}
                        <span className="font-medium text-neutral-700 dark:text-neutral-300">
                          {bot.runtime.replace('_', ' ')}
                        </span>
                        {bot.model ? ` (${bot.model})` : ''} in this isolated
                        worktree.
                      </p>
                    </div>
                  )}

                  {/* Structured Conversation Stream (Markdown + Copyable Code + Thinking/Tool Cards + Live Draft + Mail Cards) */}
                  <ChatMessageStream
                    botId={bot.id}
                    botName={bot.name}
                    botStatus={bot.status}
                    botSummary={bot.summary}
                    steps={bot.steps}
                    stepsTotal={bot.steps_total}
                    stepsHasMore={Boolean(bot.steps_has_more)}
                    loadingOlderSteps={loadingOlderSteps}
                    olderStepsError={olderStepsError}
                    onLoadOlderSteps={() => handleLoadOlderSteps(true)}
                    onFetchStep={onFetchStep}
                    streamingThought={bot.streaming_thought}
                    streamingReply={bot.streaming_reply}
                    checkpoints={bot.checkpoints ?? []}
                    rewindingId={rewindingId}
                    onRewindCheckpoint={handleRewind}
                    onReplyOrchestration={onReplyOrchestration}
                    onReplyToStep={handleReplyToStep}
                    onJumpToStep={handleJumpToStep}
                    highlightedStepId={highlightedStepId}
                    restoreInFlight={restoreInFlight}
                    initialWindowState={
                      viewStateMapRef.current[bot.id]?.chatWindow ??
                      DEFAULT_CHAT_WINDOW
                    }
                    onWindowStateChange={(next) => {
                      chatWindowByBotRef.current[bot.id] = next
                      persistBotViewPatch.current(bot.id, { chatWindow: next })
                    }}
                    onInspectBotDiff={(targetBotId) => {
                      onSelectBot(targetBotId)
                      setRightPane('review')
                    }}
                    onOpenArtifact={handleOpenArtifact}
                  />

                  {/* Prominent Inline Approval Card in Center Stream */}
                  {bot.pending_approval && (
                    <div className="rounded-2xl border border-amber-300/80 bg-amber-50/60 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
                      <div className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                        Approval Required
                      </div>
                      <p className="mt-1 font-mono text-xs text-amber-800 dark:text-amber-100">
                        {bot.pending_approval.prompt}
                      </p>
                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onRespondApproval(true)}
                          className="flex items-center gap-1.5 rounded-lg bg-neutral-950 dark:bg-neutral-100 dark:text-neutral-950 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 dark:hover:bg-white"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Allow Action
                        </button>
                        <button
                          type="button"
                          onClick={() => onRespondApproval(false)}
                          className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:text-rose-600 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200"
                        >
                          <X className="h-3.5 w-3.5" />
                          Deny
                        </button>
                      </div>
                    </div>
                  )}

                  <div ref={chatEndRef} />
                </div>
              </div>

              {/* Anchored Center AI Composer */}
              <div className="relative shrink-0 border-t border-black/[0.06] bg-white px-6 pb-5 pt-3 dark:border-white/[0.06] dark:bg-[#09090B]">
                <AnimatePresence>
                  {showJumpToBottom && (
                    <motion.button
                      key="jump-to-bottom"
                      type="button"
                      initial={{ opacity: 0, y: 8, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 6, scale: 0.96 }}
                      transition={EASE_OUT_MICRO}
                      whileTap={{ scale: 0.95 }}
                      onClick={scrollToChatBottom}
                      title="Jump to bottom (⌘↓ / Ctrl+End)"
                      className="absolute -top-9 left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-black/[0.1] bg-white/95 px-3 py-1 text-[11px] font-medium text-neutral-700 shadow-sm transition-colors hover:bg-neutral-50 hover:text-neutral-950 dark:border-white/[0.12] dark:bg-[#18181B]/95 dark:text-neutral-200 dark:hover:bg-[#222226] dark:hover:text-white"
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                      Jump to bottom
                      {isBotActive && (
                        <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                      )}
                    </motion.button>
                  )}
                </AnimatePresence>
                <div className="mx-auto w-full max-w-3xl">
                  {/* Cursor-style Pinned Delegated Tasks Bar */}
                  <PinnedTasksBar
                    tasks={childTasks}
                    onOpenFullTask={onSelectBot}
                    onOpenTasksPane={() => setRightPane('tasks')}
                    onStopTask={onStopBot}
                    onRespondApproval={onRespondBotApproval}
                  />

                  {/* Queued Follow-Up Prompts Bar (Expandable, Editable, Send-Now) */}
                  {(bot.queued_prompts?.length ?? 0) > 0 && (
                    <div className="mb-1.5 overflow-hidden rounded-xl border border-black/[0.07] bg-[#FAFAFA] text-[11px] dark:border-white/[0.08] dark:bg-[#141417]">
                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                        <button
                          type="button"
                          onClick={() => setQueueExpanded((v) => !v)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          {queueExpanded ? (
                            <ChevronDown className="h-3 w-3 shrink-0 text-neutral-400" />
                          ) : (
                            <ChevronRight className="h-3 w-3 shrink-0 text-neutral-400" />
                          )}
                          <span className="inline-flex shrink-0 items-center rounded-md bg-neutral-900 px-1.5 py-0.5 text-[10px] font-medium text-white dark:bg-neutral-100 dark:text-neutral-950">
                            Queued ({bot.queued_prompts!.length})
                          </span>
                          {!queueExpanded && (
                            <span className="truncate text-neutral-600 dark:text-neutral-300">
                              {bot.queued_prompts![0].text}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingQueueId(null)
                            void onClearQueue()
                              .then(() => flashToast('Cleared queued prompts'))
                              .catch((err) =>
                                flashToast(
                                  err instanceof Error
                                    ? err.message
                                    : 'Failed to clear queue'
                                )
                              )
                          }}
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                        >
                          Clear all
                        </button>
                      </div>

                      {queueExpanded && (
                        <div className="flex max-h-44 flex-col divide-y divide-black/[0.05] overflow-y-auto border-t border-black/[0.06] dark:divide-white/[0.06] dark:border-white/[0.07]">
                          {bot.queued_prompts!.map((item, idx) => {
                            const isEditing = editingQueueId === item.id
                            const isBusy = queueBusyId === item.id
                            return (
                              <div
                                key={item.id}
                                className="flex items-start gap-2 px-2.5 py-1.5 transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.02]"
                              >
                                <span className="mt-0.5 w-4 shrink-0 font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
                                  #{idx + 1}
                                </span>

                                {isEditing ? (
                                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                    <input
                                      type="text"
                                      value={editingQueueText}
                                      onChange={(e) =>
                                        setEditingQueueText(e.target.value)
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Escape') {
                                          setEditingQueueId(null)
                                        } else if (e.key === 'Enter') {
                                          e.preventDefault()
                                          const next = editingQueueText.trim()
                                          if (!next) return
                                          setQueueBusyId(item.id)
                                          void onUpdateQueuedPrompt(
                                            item.id,
                                            next
                                          )
                                            .then(() => {
                                              setEditingQueueId(null)
                                              flashToast('Updated queued message')
                                            })
                                            .catch((err) =>
                                              flashToast(
                                                err instanceof Error
                                                  ? err.message
                                                  : 'Failed to update message'
                                              )
                                            )
                                            .finally(() => setQueueBusyId(null))
                                        }
                                      }}
                                      autoFocus
                                      className="min-w-0 flex-1 rounded-md border border-black/[0.12] bg-white px-2 py-0.5 text-[11px] text-neutral-900 focus:outline-none dark:border-white/[0.15] dark:bg-[#0B0B0D] dark:text-neutral-100"
                                    />
                                    <button
                                      type="button"
                                      disabled={
                                        isBusy || !editingQueueText.trim()
                                      }
                                      onClick={() => {
                                        const next = editingQueueText.trim()
                                        if (!next) return
                                        setQueueBusyId(item.id)
                                        void onUpdateQueuedPrompt(item.id, next)
                                          .then(() => {
                                            setEditingQueueId(null)
                                            flashToast('Updated queued message')
                                          })
                                          .catch((err) =>
                                            flashToast(
                                              err instanceof Error
                                                ? err.message
                                                : 'Failed to update message'
                                            )
                                          )
                                          .finally(() => setQueueBusyId(null))
                                      }}
                                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-neutral-900 text-white hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950"
                                      title="Save (Enter)"
                                    >
                                      <Check className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingQueueId(null)}
                                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-neutral-500 hover:bg-black/[0.06] dark:text-neutral-400 dark:hover:bg-white/[0.08]"
                                      title="Cancel (Esc)"
                                    >
                                      <X className="h-3 w-3" />
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <div
                                      onDoubleClick={() => {
                                        setEditingQueueId(item.id)
                                        setEditingQueueText(item.text)
                                      }}
                                      className="min-w-0 flex-1 whitespace-pre-wrap break-words text-neutral-700 dark:text-neutral-200"
                                      title="Double-click to edit"
                                    >
                                      {item.text}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-0.5">
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setQueueBusyId(item.id)
                                          void onSendQueuedPromptNow(item.id)
                                            .then(() =>
                                              flashToast(
                                                'Interrupted current turn and sent message'
                                              )
                                            )
                                            .catch((err) =>
                                              flashToast(
                                                err instanceof Error
                                                  ? err.message
                                                  : 'Failed to send message'
                                              )
                                            )
                                            .finally(() => setQueueBusyId(null))
                                        }}
                                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-neutral-700 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 disabled:opacity-40 dark:text-neutral-300 dark:hover:bg-white/[0.08] dark:hover:text-white"
                                        title="Send immediately (interrupts current turn)"
                                      >
                                        <ArrowUp className="h-2.5 w-2.5" />
                                        Send
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setEditingQueueId(item.id)
                                          setEditingQueueText(item.text)
                                        }}
                                        className="inline-flex h-5 w-5 items-center justify-center rounded text-neutral-500 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 disabled:opacity-40 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                                        title="Edit queued message"
                                      >
                                        <Pencil className="h-2.5 w-2.5" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setQueueBusyId(item.id)
                                          void onRemoveQueuedPrompt(item.id)
                                            .catch((err) =>
                                              flashToast(
                                                err instanceof Error
                                                  ? err.message
                                                  : 'Failed to remove message'
                                              )
                                            )
                                            .finally(() => setQueueBusyId(null))
                                        }}
                                        className="inline-flex h-5 w-5 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-black/[0.06] hover:text-rose-600 disabled:opacity-40 dark:text-neutral-500 dark:hover:bg-white/[0.08] dark:hover:text-rose-400"
                                        title="Remove from queue"
                                      >
                                        <X className="h-2.5 w-2.5" />
                                      </button>
                                    </div>
                                  </>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Subtle Folder & Git Branch Strip */}
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-2 text-[11px] leading-none text-neutral-400 dark:text-neutral-500">
                    <div className="flex min-w-0 max-w-full items-center gap-1.5 font-mono">
                      <span
                        className="inline-flex min-w-0 items-center gap-1 text-neutral-500 dark:text-neutral-400"
                        title={`${bot.workdir}${bot.is_worktree ? ' (worktree)' : ''}`}
                      >
                        <FolderGit2 className="h-3 w-3 shrink-0 opacity-70" />
                        <span className="truncate">
                          {bot.workdir.split(/[/\\]/).filter(Boolean).pop() ??
                            bot.workdir}
                        </span>
                      </span>

                      {bot.branch && (
                        <>
                          <span className="opacity-40">/</span>
                          <div ref={branchMenuRef} className="relative">
                            <button
                              type="button"
                              disabled={branchSwitching}
                              onClick={() => {
                                const nextOpen = !branchMenuOpen
                                setBranchMenuOpen(nextOpen)
                                if (nextOpen) {
                                  setBranchSearch('')
                                  setBranchLoading(true)
                                  void onFetchBranches()
                                    .then((list) => setBranches(list))
                                    .catch((err) => {
                                      flashToast(
                                        err instanceof Error
                                          ? err.message
                                          : 'Failed to load Git branches'
                                      )
                                      setBranchMenuOpen(false)
                                    })
                                    .finally(() => setBranchLoading(false))
                                }
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[10px] text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 disabled:opacity-50 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                              title={`Git branch: ${bot.branch} (click to switch)`}
                            >
                              <GitBranch className="h-2.5 w-2.5 opacity-70" />
                              <span className="max-w-[140px] truncate">
                                {bot.branch}
                              </span>
                              <ChevronDown className="h-2.5 w-2.5 opacity-55" />
                            </button>

                            {branchMenuOpen && (
                              <div className="absolute bottom-full left-0 z-40 mb-1.5 w-60 overflow-hidden rounded-xl border border-black/[0.09] bg-white shadow-xl dark:border-white/[0.1] dark:bg-[#141417]">
                                <div className="border-b border-black/[0.06] p-1.5 dark:border-white/[0.08]">
                                  <input
                                    type="text"
                                    value={branchSearch}
                                    onChange={(e) =>
                                      setBranchSearch(e.target.value)
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === 'Escape') {
                                        setBranchMenuOpen(false)
                                      }
                                    }}
                                    placeholder="Filter or create branch…"
                                    autoFocus
                                    className="w-full rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-2 py-1 font-mono text-[11px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:border-white/[0.08] dark:bg-[#0B0B0D] dark:text-neutral-100"
                                  />
                                </div>
                                <div className="max-h-48 overflow-y-auto p-1">
                                  {branchLoading ? (
                                    <div className="px-2 py-2 text-center font-sans text-[11px] text-neutral-400">
                                      Loading branches…
                                    </div>
                                  ) : (() => {
                                    const q = branchSearch.trim()
                                    const filtered = q
                                      ? branches.filter((b) =>
                                          b
                                            .toLowerCase()
                                            .includes(q.toLowerCase())
                                        )
                                      : branches
                                    const exactExists = branches.some(
                                      (b) => b === q
                                    )
                                    return (
                                      <>
                                        {filtered.map((b) => {
                                          const isCurrent = b === bot.branch
                                          return (
                                            <button
                                              key={b}
                                              type="button"
                                              disabled={branchSwitching}
                                              onClick={() => {
                                                if (isCurrent) {
                                                  setBranchMenuOpen(false)
                                                  return
                                                }
                                                setBranchSwitching(true)
                                                setBranchMenuOpen(false)
                                                void onCheckoutBranch(b, false)
                                                  .then(() =>
                                                    flashToast(
                                                      `Switched branch to ${b}`
                                                    )
                                                  )
                                                  .catch((err) =>
                                                    flashToast(
                                                      err instanceof Error
                                                        ? err.message
                                                        : 'Failed to switch branch'
                                                    )
                                                  )
                                                  .finally(() =>
                                                    setBranchSwitching(false)
                                                  )
                                              }}
                                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left font-mono text-[11px] transition-colors ${
                                                isCurrent
                                                  ? 'bg-black/[0.05] font-medium text-neutral-950 dark:bg-white/[0.08] dark:text-white'
                                                  : 'text-neutral-700 hover:bg-black/[0.04] dark:text-neutral-300 dark:hover:bg-white/[0.06]'
                                              }`}
                                            >
                                              <span className="truncate">
                                                {b}
                                              </span>
                                              {isCurrent && (
                                                <Check className="h-3 w-3 shrink-0 text-neutral-600 dark:text-neutral-300" />
                                              )}
                                            </button>
                                          )
                                        })}
                                        {q && !exactExists && (
                                          <button
                                            type="button"
                                            disabled={branchSwitching}
                                            onClick={() => {
                                              setBranchSwitching(true)
                                              setBranchMenuOpen(false)
                                              void onCheckoutBranch(q, true)
                                                .then(() =>
                                                  flashToast(
                                                    `Created & switched to ${q}`
                                                  )
                                                )
                                                .catch((err) =>
                                                  flashToast(
                                                    err instanceof Error
                                                      ? err.message
                                                      : 'Failed to create branch'
                                                  )
                                                )
                                                .finally(() =>
                                                  setBranchSwitching(false)
                                                )
                                            }}
                                            className="mt-0.5 flex w-full items-center gap-1.5 rounded-lg border-t border-black/[0.06] px-2 py-1.5 text-left font-sans text-[11px] font-medium text-neutral-800 hover:bg-black/[0.04] dark:border-white/[0.08] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                                          >
                                            <Plus className="h-3 w-3 shrink-0" />
                                            <span className="truncate">
                                              Create branch{' '}
                                              <code className="font-mono">
                                                {q}
                                              </code>
                                            </span>
                                          </button>
                                        )}
                                        {filtered.length === 0 && !q && (
                                          <div className="px-2 py-2 text-center font-sans text-[11px] text-neutral-400">
                                            No local branches found
                                          </div>
                                        )}
                                      </>
                                    )
                                  })()}
                                </div>
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(bot.diff_files ?? 0) > 0 && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md px-1 py-0.5 font-mono text-[10px]">
                          <span className="text-emerald-600 dark:text-emerald-400">
                            +{bot.diff_additions ?? 0}
                          </span>
                          <span className="text-rose-600 dark:text-rose-400">
                            -{bot.diff_deletions ?? 0}
                          </span>
                        </span>
                      )}

                      {/* Interactive Context Usage Ring Indicator & Context Window / Reasoning Effort Popover */}
                      {bot.runtime !== 'shell' && (() => {
                        const reported = bot.context_tokens ?? 0
                        const cap = bot.context_window ?? 200000
                        const activeOverride = bot.context_window_override ?? 0
                        const activeEffort: ReasoningEffort =
                          bot.reasoning_effort ?? 'auto'
                        const nativeEffortSupported =
                          supportsNativeReasoningEffort(bot.runtime)
                        const estimated =
                          reported > 0
                            ? reported
                            : Math.round(
                                bot.steps.reduce(
                                  (acc, s) => acc + (s.text?.length ?? 0),
                                  0
                                ) / 4
                              )
                        const isEstimated = reported === 0 && estimated > 0
                        const rawPct = Math.round(
                          (estimated / Math.max(1, cap)) * 100
                        )
                        const pct = Math.min(100, rawPct)
                        const radius = 5.5
                        const circumference = 2 * Math.PI * radius
                        const strokeDashoffset =
                          circumference * (1 - pct / 100)
                        const ringColor =
                          pct >= 95
                            ? 'text-rose-500'
                            : pct >= 80
                              ? 'text-amber-500'
                              : 'text-neutral-700 dark:text-neutral-200'
                        const fmt = (n: number) =>
                          n >= 1_000_000
                            ? `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`
                            : n >= 1000
                              ? `${Math.round(n / 1000)}k`
                              : String(n)
                        const prefix = isEstimated ? '~' : ''
                        return (
                          <div className="relative flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setContextPopoverOpen((open) => !open)
                              }
                              className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.08] ${
                                pct >= 95
                                  ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                                  : pct >= 80
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
                              }`}
                              title={
                                isEstimated
                                  ? `Estimated context usage: ~${estimated.toLocaleString()} / ${cap.toLocaleString()} tokens (${pct}%). Click to adjust context window or compact.`
                                  : `Context usage: ${estimated.toLocaleString()} / ${cap.toLocaleString()} tokens (${pct}%). Click to adjust context window or compact.`
                              }
                            >
                              <svg
                                viewBox="0 0 16 16"
                                className="h-3.5 w-3.5 shrink-0 -rotate-90"
                                aria-hidden="true"
                              >
                                <circle
                                  cx="8"
                                  cy="8"
                                  r={radius}
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  className="text-black/[0.12] dark:text-white/[0.16]"
                                />
                                <circle
                                  cx="8"
                                  cy="8"
                                  r={radius}
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeDasharray={circumference}
                                  strokeDashoffset={strokeDashoffset}
                                  className={`transition-all duration-300 ${ringColor}`}
                                />
                              </svg>
                              <span className="whitespace-nowrap">
                                {prefix}
                                {fmt(estimated)}/{fmt(cap)} · {pct}%
                              </span>
                              {activeEffort !== 'auto' && (
                                <span className="rounded bg-black/[0.06] px-1 py-0.25 text-[9px] uppercase text-neutral-700 dark:bg-white/[0.1] dark:text-neutral-200">
                                  {activeEffort}
                                </span>
                              )}
                            </button>

                            {pct >= 90 && (
                              <button
                                type="button"
                                onClick={() => {
                                  void onCompact()
                                    .then(() =>
                                      flashToast(
                                        'Context compacted into a fresh session'
                                      )
                                    )
                                    .catch((err) =>
                                      flashToast(
                                        err instanceof Error
                                          ? err.message
                                          : 'Compact failed'
                                      )
                                    )
                                }}
                                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 transition-colors hover:bg-rose-500/25 dark:text-rose-300"
                                title="Context limit reached — click to compact now"
                              >
                                <Sparkles className="h-2.5 w-2.5" />
                                Compact
                              </button>
                            )}

                            {contextPopoverOpen && (
                              <ContextUsagePopover
                                bot={bot}
                                skills={skills}
                                childTasksCount={childTasks.length}
                                estimated={estimated}
                                cap={cap}
                                pct={pct}
                                activeOverride={activeOverride}
                                activeEffort={activeEffort}
                                nativeEffortSupported={nativeEffortSupported}
                                availableModels={getModelsForRuntime(
                                  bot.runtime,
                                  runtimes
                                )}
                                modelCapability={
                                  runtimes
                                    .find((r) => r.id === bot.runtime)
                                    ?.model_capabilities?.find(
                                      (c) => c.value === bot.model
                                    ) ?? null
                                }
                                fmt={fmt}
                                onUpdateModel={onUpdateModel}
                                onUpdateModelConfig={onUpdateModelConfig}
                                onToast={flashToast}
                                onClose={() => setContextPopoverOpen(false)}
                              />
                            )}
                          </div>
                        )
                      })()}

                      {!bot.parent_bot_id && bot.runtime !== 'shell' && (() => {
                        const mode: CoordinatorMode =
                          bot.coordinator_mode ?? 'strict'
                        const nextMode: CoordinatorMode =
                          mode === 'strict'
                            ? 'coordinator_first'
                            : mode === 'coordinator_first'
                              ? 'direct'
                              : 'strict'
                        const label =
                          mode === 'strict'
                            ? 'Strict Manager'
                            : mode === 'direct'
                              ? 'Direct'
                              : 'Coord-First'
                        const title =
                          mode === 'strict'
                            ? 'Strict Manager (Orca · Default): blocks direct file edits & internal subagents, delegates all execution to Worker Bots. Click to switch to Coord-First.'
                            : mode === 'direct'
                              ? 'Direct Coder: executes tasks directly without coordinator restrictions. Click to switch to Strict Manager.'
                              : 'Coord-First: prefers delegating via Worker Bots; allows quick Q&A. Click to switch to Direct.'
                        return (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await onUpdateCoordinatorMode(nextMode)
                                flashToast(
                                  nextMode === 'strict'
                                    ? 'Strict Manager (Orca) — blocks direct edits & delegates all execution to Worker Bots'
                                    : nextMode === 'direct'
                                      ? 'Direct Coder — executes tasks directly without coordinator restrictions'
                                      : 'Coord-First — prefers delegating via Worker Bots'
                                )
                              } catch (err) {
                                flashToast(
                                  err instanceof Error
                                    ? err.message
                                    : 'Failed to update coordinator mode'
                                )
                              }
                            }}
                            className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                              mode === 'strict'
                                ? 'bg-neutral-900/10 text-neutral-900 hover:bg-neutral-900/15 dark:bg-white/12 dark:text-neutral-100 dark:hover:bg-white/18'
                                : 'text-neutral-500 hover:bg-black/[0.04] hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-200'
                            }`}
                            title={title}
                          >
                            <GitFork className="h-2.5 w-2.5" />
                            {label}
                          </button>
                        )
                      })()}

                      <button
                        type="button"
                        onClick={async () => {
                          const next =
                            bot.sandbox_mode === 'auto_approve'
                              ? 'standard'
                              : 'auto_approve'
                          try {
                            await onUpdateSandbox(next)
                            flashToast(
                              next === 'auto_approve'
                                ? 'Auto-Approve enabled — CLI can now run Shell & Edit commands'
                                : 'Switched to Read-Only / Ask mode'
                            )
                          } catch (err) {
                            flashToast(
                              err instanceof Error
                                ? err.message
                                : 'Failed to update permission mode'
                            )
                          }
                        }}
                        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                          bot.sandbox_mode === 'auto_approve'
                            ? 'text-neutral-500 hover:bg-black/[0.04] hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-200'
                            : 'bg-amber-500/12 text-amber-700 hover:bg-amber-500/20 dark:bg-amber-500/15 dark:text-amber-300'
                        }`}
                        title={
                          bot.sandbox_mode === 'auto_approve'
                            ? 'Auto-Approve ON (--force / --full-auto). Click to switch to Read-Only.'
                            : 'Auto-Approve is OFF — headless CLI will reject Shell/Edit commands. Click to enable.'
                        }
                      >
                        <ShieldCheck className="h-2.5 w-2.5" />
                        {bot.sandbox_mode === 'auto_approve'
                          ? 'Auto-Approve'
                          : 'Enable Auto-Approve'}
                      </button>
                    </div>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      submitChat()
                    }}
                    onDragOver={(e) => {
                      if (
                        Array.from(e.dataTransfer?.items ?? []).some((i) =>
                          i.type.startsWith('image/')
                        )
                      ) {
                        e.preventDefault()
                        setDragOverComposer(true)
                      }
                    }}
                    onDragLeave={() => setDragOverComposer(false)}
                    onDrop={(e) => {
                      e.preventDefault()
                      setDragOverComposer(false)
                      if (e.dataTransfer?.files?.length) {
                        void attachFiles(e.dataTransfer.files)
                      }
                    }}
                    className={`relative mb-[env(safe-area-inset-bottom)] flex flex-col rounded-[22px] border transition-colors ${
                      dragOverComposer
                        ? 'border-neutral-900 bg-neutral-50 ring-2 ring-neutral-900/10 dark:border-neutral-100 dark:bg-[#18181B] dark:ring-white/10'
                        : 'border-black/[0.1] bg-white shadow-2xs focus-within:border-neutral-900/25 dark:border-white/[0.1] dark:bg-[#121216] dark:focus-within:border-white/25'
                    }`}
                  >
                    <MentionPopover
                      open={mentionTrigger !== null}
                      query={mentionTrigger?.query ?? ''}
                      activeIndex={mentionIdx}
                      files={workspaceFiles}
                      bots={bots.filter((b) => b.id !== bot.id)}
                      includeContextMentions={true}
                      onHover={setMentionIdx}
                      onSelect={insertMention}
                    />

                    <SlashCommandPopover
                      open={mentionTrigger === null && slashTrigger !== null}
                      query={slashTrigger?.query ?? ''}
                      activeIndex={slashIdx}
                      skills={skills}
                      includeCompact={bot.runtime !== 'shell'}
                      onHover={setSlashIdx}
                      onSelect={selectSlashOption}
                    />

                    {/* Hidden file & image picker */}
                    <input
                      ref={imageInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void attachFiles(e.target.files)
                          e.target.value = ''
                        }
                      }}
                    />

                    {/* Quoted reply target preview bar (Orca-style) */}
                    {replyTarget && (
                      <div className="mx-3 mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-black/[0.07] border-l-2 border-l-neutral-500 bg-white/80 px-2.5 py-1.5 text-[11px] dark:border-white/[0.08] dark:border-l-neutral-400 dark:bg-[#16161A]">
                        <button
                          type="button"
                          onClick={() => handleJumpToStep(replyTarget.step_id)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left hover:opacity-80"
                          title="Jump to quoted message"
                        >
                          <CornerUpLeft className="h-3 w-3 shrink-0 text-neutral-500 dark:text-neutral-400" />
                          <span className="shrink-0 font-medium text-neutral-800 dark:text-neutral-200">
                            Replying to {replyTarget.author_label}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-neutral-500 dark:text-neutral-400">
                            {replyTarget.excerpt}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            assignReplyTarget(bot.id, null)
                            flashToast('Reply cancelled')
                          }}
                          className="shrink-0 rounded p-0.5 text-neutral-400 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-white"
                          title="Cancel reply (Esc)"
                          aria-label="Cancel reply"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    )}

                    {/* Pending attached image thumbnails & file cards */}
                    {pendingAttachments.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 px-4 pt-2.5">
                        {pendingAttachments.map((att) => {
                          const isImage = att.mime_type.startsWith('image/')
                          const thumbSrc =
                            isImage
                              ? previewUrlsRef.current[att.id] || att.data_url
                              : undefined
                          const isPendingUpload =
                            pendingUploadIdsRef.current.has(att.id)
                          const sizeBytes = pendingFileSizesRef.current[att.id]
                          const extLabel = getFileExtLabel(
                            att.filename,
                            att.mime_type
                          )
                          return (
                            <div
                              key={att.id}
                              className="flock-pop-in group/att relative overflow-hidden rounded-lg border border-black/[0.08] bg-white shadow-2xs dark:border-white/[0.1] dark:bg-[#0F0F12]"
                              title={att.filename}
                            >
                              {isImage && thumbSrc ? (
                                <img
                                  src={thumbSrc}
                                  alt={att.filename}
                                  decoding="async"
                                  className={`h-12 w-14 object-cover transition-opacity ${
                                    isPendingUpload ? 'opacity-65' : 'opacity-100'
                                  }`}
                                />
                              ) : (
                                <div
                                  className={`flex h-12 max-w-[210px] items-center gap-2.5 px-2.5 pr-6 transition-opacity ${
                                    isPendingUpload ? 'opacity-65' : 'opacity-100'
                                  }`}
                                >
                                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-black/[0.05] text-neutral-600 dark:bg-white/[0.08] dark:text-neutral-300">
                                    {isPendingUpload ? (
                                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <FileText className="h-3.5 w-3.5" />
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-[11.5px] font-medium leading-4 text-neutral-800 dark:text-neutral-100">
                                      {att.filename}
                                    </div>
                                    <div className="flex items-center gap-1.5 font-mono text-[9.5px] leading-3 text-neutral-400 dark:text-neutral-500">
                                      <span>{extLabel}</span>
                                      {typeof sizeBytes === 'number' && (
                                        <span>· {formatFileSize(sizeBytes)}</span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              )}
                              {isImage && isPendingUpload && (
                                <div
                                  className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20"
                                  title="Uploading…"
                                >
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-white drop-shadow" />
                                </div>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  pendingUploadIdsRef.current.delete(att.id)
                                  delete pendingFileSizesRef.current[att.id]
                                  revokePreviewUrl(att.id)
                                  setPendingAttachments((prev) =>
                                    prev.filter((a) => a.id !== att.id)
                                  )
                                }}
                                className="flock-press absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity hover:bg-black group-hover/att:opacity-100"
                                title={isImage ? 'Remove image' : 'Remove file'}
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    )}

                    {/* Cursor-style always two-row composer: full-width input on top, toolbar below (never collapses in narrow panes) */}
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2 pt-2.5">
                      <div className="relative order-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setComposerMenuOpen((v) => !v)}
                          className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                            composerMenuOpen
                              ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-950'
                              : 'bg-black/[0.05] text-neutral-600 hover:bg-black/[0.09] hover:text-neutral-950 dark:bg-white/[0.08] dark:text-neutral-300 dark:hover:bg-white/[0.14] dark:hover:text-neutral-100'
                          }`}
                          title="Add context, image, or tools"
                          aria-label="Composer actions"
                        >
                          <Plus
                            className={`h-4 w-4 transition-transform ${
                              composerMenuOpen ? 'rotate-45' : ''
                            }`}
                          />
                        </button>

                        {composerMenuOpen && (
                          <div className="absolute bottom-10 left-0 z-30 w-44 overflow-hidden rounded-xl border border-black/[0.08] bg-white p-1 shadow-lg dark:border-white/[0.1] dark:bg-[#141417]">
                            <button
                              type="button"
                              onClick={() => {
                                setComposerMenuOpen(false)
                                triggerAtSymbol()
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07]"
                            >
                              <AtSign className="h-3.5 w-3.5 text-neutral-400" />
                              Mention Context
                            </button>
                            <button
                              type="button"
                              disabled={uploadingImage}
                              onClick={() => {
                                setComposerMenuOpen(false)
                                imageInputRef.current?.click()
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 disabled:opacity-50 dark:text-neutral-200 dark:hover:bg-white/[0.07]"
                            >
                              <ImagePlus className="h-3.5 w-3.5 text-neutral-400" />
                              {uploadingImage ? 'Uploading…' : 'Attach Image'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setComposerMenuOpen(false)
                                setRightPane('preview')
                                setInteractMode('annotate')
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07]"
                            >
                              <Crosshair className="h-3.5 w-3.5 text-neutral-400" />
                              Annotate UI
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setComposerMenuOpen(false)
                                setRightPane('code')
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07]"
                            >
                              <Code2 className="h-3.5 w-3.5 text-neutral-400" />
                              Inspect Code
                            </button>
                            <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                            <button
                              type="button"
                              onClick={async () => {
                                setComposerMenuOpen(false)
                                const next =
                                  bot.sandbox_mode === 'auto_approve'
                                    ? 'standard'
                                    : 'auto_approve'
                                try {
                                  await onUpdateSandbox(next)
                                  flashToast(
                                    next === 'auto_approve'
                                      ? 'Auto-Approve enabled (native CLI --force / --full-auto)'
                                      : 'Switched to Ask (CLI Default) mode'
                                  )
                                } catch (err) {
                                  flashToast(
                                    err instanceof Error
                                      ? err.message
                                      : 'Failed to update permission mode'
                                  )
                                }
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07]"
                            >
                              <span className="flex items-center gap-2">
                                <ShieldCheck className="h-3.5 w-3.5 text-neutral-400" />
                                Auto-Approve
                              </span>
                              <span
                                className={`text-[10px] font-medium ${
                                  bot.sandbox_mode === 'auto_approve'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-neutral-400'
                                }`}
                              >
                                {bot.sandbox_mode === 'auto_approve'
                                  ? 'ON'
                                  : 'OFF'}
                              </span>
                            </button>
                          </div>
                        )}
                      </div>

                      <textarea
                        ref={chatInputRef}
                        rows={1}
                        value={chatInput}
                        onPaste={handleComposerPaste}
                        onCompositionStart={() => {
                          isComposingRef.current = true
                          imeConfirmEnterAtRef.current = 0
                        }}
                        onCompositionEnd={() => {
                          isComposingRef.current = false
                          lastCompositionEndRef.current = Date.now()
                        }}
                        onChange={(e) => {
                          updateChatWithCaret(
                            e.target.value,
                            e.target.selectionStart
                          )
                          const el = e.target
                          el.style.height = 'auto'
                          const capped = Math.min(el.scrollHeight, 160)
                          el.style.height = `${capped}px`
                          el.style.overflowY =
                            el.scrollHeight > 160 ? 'auto' : 'hidden'
                          setIsMultilineComposer(
                            e.target.value.includes('\n') || el.scrollHeight > 40
                          )
                        }}
                        onKeyDown={(e) => {
                          if (
                            e.nativeEvent.isComposing ||
                            isComposingRef.current ||
                            e.keyCode === 229 ||
                            e.repeat
                          ) {
                            if (
                              (e.key === 'Enter' || e.code === 'Enter') &&
                              !e.repeat
                            ) {
                              imeConfirmEnterAtRef.current = performance.now()
                            }
                            return
                          }
                          if (mentionTrigger && mentionOptions.length > 0) {
                            if (e.key === 'ArrowDown') {
                              e.preventDefault()
                              setMentionIdx(
                                (i) => (i + 1) % mentionOptions.length
                              )
                              return
                            }
                            if (e.key === 'ArrowUp') {
                              e.preventDefault()
                              setMentionIdx(
                                (i) =>
                                  (i - 1 + mentionOptions.length) %
                                  mentionOptions.length
                              )
                              return
                            }
                            if (e.key === 'Enter' || e.key === 'Tab') {
                              e.preventDefault()
                              insertMention(mentionOptions[mentionIdx].token)
                              return
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              setMentionTrigger(null)
                              return
                            }
                          }
                          if (
                            mentionTrigger === null &&
                            slashTrigger &&
                            slashOptions.length > 0
                          ) {
                            if (e.key === 'ArrowDown') {
                              e.preventDefault()
                              setSlashIdx((i) => (i + 1) % slashOptions.length)
                              return
                            }
                            if (e.key === 'ArrowUp') {
                              e.preventDefault()
                              setSlashIdx(
                                (i) =>
                                  (i - 1 + slashOptions.length) %
                                  slashOptions.length
                              )
                              return
                            }
                            if (e.key === 'Enter' || e.key === 'Tab') {
                              e.preventDefault()
                              const picked =
                                slashOptions[slashIdx] ?? slashOptions[0]
                              if (picked) {
                                selectSlashOption(picked)
                              }
                              return
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              setSlashTrigger(null)
                              return
                            }
                          }
                          if (
                            e.key === 'Escape' &&
                            mentionTrigger === null &&
                            replyTarget
                          ) {
                            e.preventDefault()
                            assignReplyTarget(bot.id, null)
                            flashToast('Reply cancelled')
                            return
                          }
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault()
                            // Only guard the rare macOS follow-up Enter emitted immediately after an IME Enter confirm
                            if (
                              imeConfirmEnterAtRef.current > 0 &&
                              performance.now() - imeConfirmEnterAtRef.current < 30
                            ) {
                              imeConfirmEnterAtRef.current = 0
                              return
                            }
                            imeConfirmEnterAtRef.current = 0
                            submitChat()
                          }
                        }}
                        onFocus={() => {
                          if (!bot.hibernated || bot.resuming || !onPrewarm) return
                          const key = `flock:prewarm:${bot.id}`
                          const last = Number(window.sessionStorage?.getItem(key) || '0')
                          const now = Date.now()
                          if (now - last < 15_000) return
                          try {
                            window.sessionStorage?.setItem(key, String(now))
                          } catch {
                            // Ignore storage errors
                          }
                          void onPrewarm()
                        }}
                        placeholder={`Message ${bot.name}…`}
                        className="order-first max-h-40 min-h-[34px] w-full basis-full resize-none overflow-x-hidden break-words bg-transparent px-1 pb-1.5 pt-0.5 text-sm leading-5 text-neutral-900 placeholder:text-neutral-400 focus:outline-none [overflow-wrap:anywhere] dark:text-neutral-100 dark:placeholder:text-neutral-500"
                      />

                      <div className="order-3 ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5">
                        {bot.runtime === 'simulated' && (
                          <span
                            title="该 Bot 运行在 Simulated 演示模式下，未执行真实 CLI"
                            className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-300"
                          >
                            Simulated · 未执行真实 CLI
                          </span>
                        )}
                        {bot.resuming && (
                          <span
                            title="正在通过 ACP session/resume 或 session/load 恢复上下文…"
                            className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:border-sky-400/40 dark:bg-sky-400/10 dark:text-sky-300"
                          >
                            正在恢复会话…
                          </span>
                        )}
                        {!bot.resuming && bot.hibernated && (
                          <span
                            title="进程已休眠以节省资源，聚焦或发送消息将自动恢复"
                            className="inline-flex items-center gap-1 rounded-md border border-black/[0.08] bg-black/[0.04] px-2 py-0.5 text-[11px] font-medium text-neutral-600 dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-neutral-300"
                          >
                            已休眠 · 自动恢复
                          </span>
                        )}
                        {bot.runtime !== 'shell' &&
                          bot.runtime !== 'simulated' && (() => {
                            const runtimeModels = getModelsForRuntime(
                              bot.runtime,
                              runtimes
                            )
                            const modelOptions: UiSelectOption[] = [
                              { value: '', label: 'Default' },
                              ...(bot.model &&
                              !runtimeModels.includes(bot.model)
                                ? [
                                    {
                                      value: bot.model,
                                      label: formatModelDisplayLabel(bot.model)
                                    }
                                  ]
                                : []),
                              ...runtimeModels.map((m) => ({
                                value: m,
                                label: formatModelDisplayLabel(m)
                              }))
                            ]
                            return (
                              <>
                                <UiSelect
                                  value={bot.model ?? ''}
                                  options={modelOptions}
                                  onChange={(val) =>
                                    void onUpdateModel(val || null)
                                  }
                                  variant="ghost"
                                  side="top"
                                  align="right"
                                  title="Select AI model for this Bot"
                                  ariaLabel="Select AI model"
                                  className="max-w-[165px]"
                                />
                                <UiSelect
                                  value={bot.reasoning_effort ?? 'auto'}
                                  options={REASONING_EFFORT_OPTIONS.map((o) => ({
                                    value: o.value,
                                    label:
                                      o.value === 'auto'
                                        ? 'Effort: Auto'
                                        : o.label,
                                    description: o.description
                                  }))}
                                  onChange={(val) =>
                                    void onUpdateModelConfig({
                                      reasoning_effort: val as ReasoningEffort
                                    })
                                  }
                                  variant="ghost"
                                  side="top"
                                  align="right"
                                  title={
                                    supportsNativeReasoningEffort(bot.runtime)
                                      ? `Reasoning effort (${bot.runtime === 'claude_code' ? 'Claude --effort' : 'Codex model_reasoning_effort'})`
                                      : 'Reasoning effort (native CLI flag supported on Claude Code & Codex)'
                                  }
                                  ariaLabel="Select reasoning effort"
                                  className="max-w-[110px]"
                                />
                              </>
                            )
                          })()}

                        {voice.supported && (
                          <button
                            type="button"
                            onClick={voice.toggle}
                            className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                              voice.listening
                                ? 'bg-rose-50 text-rose-600 animate-pulse dark:bg-rose-500/20 dark:text-rose-300'
                                : 'bg-black/[0.05] text-neutral-600 hover:bg-black/[0.09] hover:text-neutral-950 dark:bg-white/[0.08] dark:text-neutral-300 dark:hover:bg-white/[0.14] dark:hover:text-neutral-100'
                            }`}
                            title={
                              voice.listening ? 'Stop voice input' : 'Talk to Bot'
                            }
                          >
                            {voice.listening ? (
                              <MicOff className="h-3.5 w-3.5" />
                            ) : (
                              <Mic className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}

                        {(() => {
                          const isBotActive =
                            bot.status === 'thinking' ||
                            bot.status === 'coding' ||
                            bot.status === 'inspecting_ui'
                          const hasInput =
                            Boolean(chatInput.trim()) ||
                            pendingAttachments.length > 0

                          if (!hasInput && isBotActive) {
                            return (
                              <button
                                type="button"
                                onClick={onStop}
                                className="flex h-8 w-8 items-center justify-center rounded-full bg-neutral-950 text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                                title="Stop Bot"
                              >
                                <Square className="h-3 w-3 fill-current" />
                              </button>
                            )
                          }

                          return (
                            <>
                              {isBotActive && chatInput.trim() && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const text = chatInput.trim()
                                    if (!text) return
                                    setChatInput('')
                                    if (chatInputRef.current) {
                                      chatInputRef.current.style.height = 'auto'
                                    }
                                    void onSteer(text)
                                      .then(() =>
                                        flashToast('Interrupted & steered Bot')
                                      )
                                      .catch((err) =>
                                        flashToast(
                                          err instanceof Error
                                            ? err.message
                                            : 'Steer failed'
                                        )
                                      )
                                  }}
                                  className="rounded-full border border-black/[0.1] bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition-colors hover:bg-black/[0.04] hover:text-neutral-950 dark:border-white/[0.12] dark:bg-[#1C1C22] dark:text-neutral-200 dark:hover:bg-white/[0.08]"
                                  title="Interrupt current turn and steer immediately"
                                >
                                  Steer
                                </button>
                              )}
                              <button
                                type="submit"
                                disabled={!hasInput}
                                className={`flock-press flex h-8 w-8 items-center justify-center rounded-full bg-neutral-950 text-white transition-all duration-150 hover:bg-neutral-800 disabled:scale-95 disabled:opacity-35 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white ${
                                  hasInput ? 'scale-100 shadow-sm' : 'scale-95'
                                }`}
                                title={
                                  isBotActive
                                    ? 'Queue message for next turn'
                                    : 'Send'
                                }
                              >
                                <ArrowUp className={`h-4 w-4 transition-transform duration-150 ${hasInput ? '-translate-y-px' : ''}`} />
                              </button>
                            </>
                          )
                        })()}
                      </div>
                    </div>
                  </form>
                </div>
              </div>
            </>
          )}
        </section>
        )}

        {/* Draggable Split Resize Handle */}
        {rightPane !== 'hidden' && !inspectorMaximized && (
          <div
            onMouseDown={(e) => {
              e.preventDefault()
              setDraggingSplit(true)
            }}
            onDoubleClick={() => setInspectorWidthPct(50)}
            title="Drag to resize · Double-click to reset"
            className={`group relative z-10 flex w-1 shrink-0 cursor-col-resize items-center justify-center transition-colors ${
              draggingSplit
                ? 'bg-neutral-900/20 dark:bg-white/25'
                : 'bg-transparent hover:bg-black/[0.08] dark:hover:bg-white/[0.12]'
            }`}
          >
            <div className="h-8 w-0.5 rounded-full bg-black/[0.1] opacity-0 transition-opacity group-hover:opacity-100 dark:bg-white/[0.2]" />
          </div>
        )}

        {/* RIGHT COLLAPSIBLE INSPECTOR: Delegated Tasks, Skydive Live Preview, or Code Editor */}
        {rightPane !== 'hidden' && (
          <aside
            style={
              inspectorMaximized
                ? undefined
                : { width: `${inspectorWidthPct}%` }
            }
            className={`flex min-w-0 flex-col border-l border-black/[0.06] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#09090B] ${
              inspectorMaximized ? 'flex-1 border-l-0' : 'shrink-0'
            }`}
          >
            {/* Unified Right Sidebar Top Bar (aligned h-10 with Left & Center columns) */}
            <div
              className={`titlebar-drag flex h-10 shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] bg-white pr-2.5 dark:border-white/[0.08] dark:bg-[#09090B] ${
                inspectorMaximized && !leftSidebarOpen && isMacDesktop
                  ? 'pl-[76px]'
                  : 'pl-2.5'
              }`}
            >
              <div className="titlebar-no-drag flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-[11px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {/* Pinned Tasks Tab */}
                <button
                  type="button"
                  onClick={() => setRightPane('tasks')}
                  className={`flock-press relative flex shrink-0 items-center gap-1 rounded-md px-2 py-1 transition-colors ${
                    rightPane === 'tasks'
                      ? 'font-medium text-neutral-950 dark:text-neutral-100'
                      : 'text-neutral-500 hover:bg-black/[0.03] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
                  }`}
                >
                  {rightPane === 'tasks' && (
                    <motion.span
                      layoutId="bot-stage-right-tab"
                      transition={SPRING_SNAPPY}
                      className="pointer-events-none absolute inset-0 rounded-md bg-black/[0.06] dark:bg-white/[0.1]"
                    />
                  )}
                  <ListTodo className="relative z-10 h-3 w-3 shrink-0" />
                  <span className="relative z-10">Tasks</span>
                  {childTasks.length > 0 && (
                    <span className="relative z-10 rounded bg-black/[0.06] px-1 font-mono text-[10px] dark:bg-white/[0.1]">
                      {childTasks.length}
                    </span>
                  )}
                </button>

                {/* Pinned Tab 2: Bot 设置 (Memory + per-Bot config) */}
                <button
                  type="button"
                  onClick={() => setRightPane('memory')}
                  title="Bot 设置（记忆与当前 Bot 配置）"
                  className={`flock-press relative flex shrink-0 items-center gap-1 rounded-md px-2 py-1 transition-colors ${
                    rightPane === 'memory'
                      ? 'font-medium text-neutral-950 dark:text-neutral-100'
                      : 'text-neutral-500 hover:bg-black/[0.03] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
                  }`}
                >
                  {rightPane === 'memory' && (
                    <motion.span
                      layoutId="bot-stage-right-tab"
                      transition={SPRING_SNAPPY}
                      className="pointer-events-none absolute inset-0 rounded-md bg-black/[0.06] dark:bg-white/[0.1]"
                    />
                  )}
                  <SlidersHorizontal className="relative z-10 h-3 w-3 shrink-0" />
                  <span className="relative z-10">Bot 设置</span>
                </button>

                {/* Dynamic per-file & on-demand view tabs */}
                {dynamicTabs.map((tab) => {
                  const isActive =
                    (tab.kind === 'file' &&
                      rightPane === 'code' &&
                      activeFileTabPath === tab.path) ||
                    ((tab.kind === 'files' || tab.kind === 'search') &&
                      rightPane === 'code' &&
                      !activeFileTabPath) ||
                    (tab.kind !== 'file' &&
                      tab.kind !== 'files' &&
                      tab.kind !== 'search' &&
                      rightPane === tab.kind)
                  const isDraggingFileTab = dragFileTabId === tab.id
                  const isDropTargetFileTab =
                    dragOverFileTabId === tab.id &&
                    dragFileTabId !== null &&
                    dragFileTabId !== tab.id
                  const isDirtyFileTab =
                    tab.kind === 'file' &&
                    Boolean(tab.path && dirtyFilePathSet.has(tab.path))
                  const showNodeBadge =
                    Boolean(tab.nodeId && tab.nodeId !== botNodeId)
                  return (
                    <div
                      key={tab.id}
                      draggable
                      onDragStart={(e) => {
                        setDragFileTabId(tab.id)
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData('text/plain', tab.id)
                      }}
                      onDragOver={(e) => {
                        if (!dragFileTabId || dragFileTabId === tab.id) return
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'move'
                        if (dragOverFileTabId !== tab.id) {
                          setDragOverFileTabId(tab.id)
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverFileTabId === tab.id) {
                          setDragOverFileTabId(null)
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        if (dragFileTabId && dragFileTabId !== tab.id) {
                          reorderDynamicTab(dragFileTabId, tab.id)
                        }
                        setDragFileTabId(null)
                        setDragOverFileTabId(null)
                      }}
                      onDragEnd={() => {
                        setDragFileTabId(null)
                        setDragOverFileTabId(null)
                      }}
                      onMouseDown={(e) => {
                        if (e.button === 1) {
                          e.preventDefault()
                          closeDynamicTab(tab.id)
                        }
                      }}
                      onClick={() => {
                        if (tab.kind === 'file' && tab.path) {
                          openFileTab(tab.path, true, tab.nodeId)
                        } else if (tab.kind === 'search') {
                          setActiveFileTabPathByBot((prev) => ({
                            ...prev,
                            [bot.id]: null
                          }))
                          setRequestedSidebarMode((prev) => ({
                            mode: 'search',
                            seq: (prev?.seq ?? 0) + 1
                          }))
                          setRightPane('code')
                        } else if (tab.kind === 'files' || tab.kind === 'file') {
                          setActiveFileTabPathByBot((prev) => ({
                            ...prev,
                            [bot.id]: null
                          }))
                          setRequestedSidebarMode((prev) => ({
                            mode: 'files',
                            seq: (prev?.seq ?? 0) + 1
                          }))
                          setRightPane('code')
                        } else {
                          setRightPane(tab.kind)
                        }
                      }}
                      title={`${tab.path || tab.label}${tab.nodeId ? ` · node:${tab.nodeId}` : ''}`}
                      className={`group relative flex max-w-[180px] shrink-0 cursor-pointer select-none items-center gap-1 rounded-md py-1 pl-2 pr-1 transition-all duration-150 ${
                        isActive
                          ? 'bg-black/[0.06] font-medium text-neutral-950 dark:bg-white/[0.1] dark:text-neutral-100'
                          : 'text-neutral-500 hover:bg-black/[0.035] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
                      } ${isDraggingFileTab ? 'scale-[0.96] opacity-45' : ''}`}
                    >
                      {isDropTargetFileTab && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute -left-0.5 bottom-1 top-1 w-0.5 rounded-full bg-sky-500 shadow-[0_0_6px_rgba(14,165,233,0.75)]"
                        />
                      )}
                      {tab.kind === 'review' ? (
                        <GitMerge className="h-3 w-3 shrink-0" />
                      ) : tab.kind === 'preview' ? (
                        <Eye className="h-3 w-3 shrink-0" />
                      ) : tab.kind === 'terminal' ? (
                        <Terminal className="h-3 w-3 shrink-0" />
                      ) : tab.kind === 'search' ? (
                        <Search className="h-3 w-3 shrink-0" />
                      ) : tab.kind === 'files' ? (
                        <Code2 className="h-3 w-3 shrink-0" />
                      ) : (
                        <FileText className="h-3 w-3 shrink-0 opacity-75" />
                      )}
                      <span className="truncate">{tab.label}</span>
                      {showNodeBadge && (
                        <span className="shrink-0 rounded bg-sky-500/12 px-1 font-mono text-[9px] font-medium text-sky-700 dark:text-sky-300">
                          {tab.nodeId}
                        </span>
                      )}
                      {isDirtyFileTab && (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                          title="Unsaved changes"
                        />
                      )}
                      {tab.kind === 'review' && (bot.diff_files ?? 0) > 0 && (
                        <span className="rounded bg-black/[0.06] px-1 font-mono text-[10px] dark:bg-white/[0.1]">
                          {bot.diff_files}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          closeDynamicTab(tab.id)
                        }}
                        className={`ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded transition-opacity hover:bg-black/[0.08] hover:text-neutral-950 dark:hover:bg-white/[0.12] dark:hover:text-white ${
                          isActive
                            ? 'opacity-70 hover:opacity-100'
                            : 'opacity-0 group-hover:opacity-70 hover:!opacity-100'
                        }`}
                        title={`Close ${tab.label}`}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  )
                })}

                {/* + Add Tab Launcher (multi-device switcher + ADE views) */}
                <div ref={addTabMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setAddTabMenuOpen((v) => !v)}
                    className="flock-press flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                    title="Open a tab (Files, Terminal, Search, Review, Preview)"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  {addTabMenuOpen && (
                    <div className="flock-pop-in absolute left-0 top-7 z-50 w-56 overflow-hidden rounded-xl border border-black/[0.09] bg-white p-1.5 shadow-xl dark:border-white/[0.1] dark:bg-[#111114]">
                      {nodes.length > 1 && (
                        <div className="mb-1.5 border-b border-black/[0.06] pb-1.5 dark:border-white/[0.08]">
                          <div className="mb-1 px-1.5 text-[9.5px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                            Target Device
                          </div>
                          <div className="flex flex-wrap gap-1 px-1">
                            {nodes.map((node) => {
                              const selectedNode = launcherNodeId === node.id
                              return (
                                <button
                                  key={node.id}
                                  type="button"
                                  onClick={() => setLauncherNodeId(node.id)}
                                  className={`flock-press inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[10px] transition-colors ${
                                    selectedNode
                                      ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                                      : 'bg-black/[0.04] text-neutral-600 hover:bg-black/[0.08] dark:bg-white/[0.06] dark:text-neutral-300 dark:hover:bg-white/[0.1]'
                                  }`}
                                >
                                  <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                      node.online ? 'bg-emerald-500' : 'bg-neutral-400'
                                    }`}
                                  />
                                  {node.name}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setAddTabMenuOpen(false)
                          openDynamicTab({
                            id: 'files',
                            kind: 'files',
                            label: 'Files',
                            nodeId: launcherNodeId
                          })
                          setActiveFileTabPathByBot((prev) => ({
                            ...prev,
                            [bot.id]: null
                          }))
                          setRequestedSidebarMode((prev) => ({
                            mode: 'files',
                            seq: (prev?.seq ?? 0) + 1
                          }))
                          setRightPane('code')
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-neutral-700 hover:bg-black/[0.045] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07] dark:hover:text-white"
                      >
                        <Code2 className="h-3.5 w-3.5 text-neutral-400" />
                        Browse Files
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAddTabMenuOpen(false)
                          openDynamicTab({
                            id: 'files',
                            kind: 'files',
                            label: 'Files',
                            nodeId: launcherNodeId
                          })
                          setActiveFileTabPathByBot((prev) => ({
                            ...prev,
                            [bot.id]: null
                          }))
                          setRightPane('code')
                          setRequestedQuickOpenSeq((n) => n + 1)
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-neutral-700 hover:bg-black/[0.045] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07] dark:hover:text-white"
                      >
                        <span className="flex items-center gap-2">
                          <FileText className="h-3.5 w-3.5 text-neutral-400" />
                          Quick Open File…
                        </span>
                        <kbd className="font-mono text-[9.5px] text-neutral-400">
                          ⌘P
                        </kbd>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAddTabMenuOpen(false)
                          openDynamicTab({
                            id: 'terminal',
                            kind: 'terminal',
                            label: 'Terminal',
                            nodeId: launcherNodeId
                          })
                          setRightPane('terminal')
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-neutral-700 hover:bg-black/[0.045] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07] dark:hover:text-white"
                      >
                        <Terminal className="h-3.5 w-3.5 text-neutral-400" />
                        Terminal
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAddTabMenuOpen(false)
                          openDynamicTab({
                            id: 'search',
                            kind: 'search',
                            label: 'Search',
                            nodeId: launcherNodeId
                          })
                          setActiveFileTabPathByBot((prev) => ({
                            ...prev,
                            [bot.id]: null
                          }))
                          setRequestedSidebarMode((prev) => ({
                            mode: 'search',
                            seq: (prev?.seq ?? 0) + 1
                          }))
                          setRightPane('code')
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-neutral-700 hover:bg-black/[0.045] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07] dark:hover:text-white"
                      >
                        <Search className="h-3.5 w-3.5 text-neutral-400" />
                        Search in Workspace
                      </button>
                      <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.07]" />
                      <button
                        type="button"
                        onClick={() => {
                          setAddTabMenuOpen(false)
                          openDynamicTab({
                            id: 'review',
                            kind: 'review',
                            label: 'Review',
                            nodeId: launcherNodeId
                          })
                          setRightPane('review')
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-neutral-700 hover:bg-black/[0.045] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07] dark:hover:text-white"
                      >
                        <span className="flex items-center gap-2">
                          <GitMerge className="h-3.5 w-3.5 text-neutral-400" />
                          Review & Diff
                        </span>
                        {(bot.diff_files ?? 0) > 0 && (
                          <span className="rounded bg-black/[0.06] px-1 font-mono text-[10px] dark:bg-white/[0.1]">
                            {bot.diff_files}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAddTabMenuOpen(false)
                          openDynamicTab({
                            id: 'preview',
                            kind: 'preview',
                            label: 'Preview',
                            nodeId: launcherNodeId
                          })
                          setRightPane('preview')
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-neutral-700 hover:bg-black/[0.045] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07] dark:hover:text-white"
                      >
                        <Eye className="h-3.5 w-3.5 text-neutral-400" />
                        Live Preview
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="titlebar-no-drag flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setInspectorMaximized((v) => !v)}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                  title={inspectorMaximized ? 'Restore split view' : 'Expand panel'}
                >
                  {inspectorMaximized ? (
                    <Minimize2 className="h-3.5 w-3.5" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setRightPane('hidden')}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                  title="Collapse right sidebar (⌘\)"
                >
                  <PanelRightClose className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ErrorBoundary label="Inspector" resetKey={`${bot.id}:${rightPane}`}>
            <React.Suspense fallback={<PaneLoadingFallback label={rightPane} />}>
            {rightPane === 'memory' ? (
              <BotSettingsPane
                bot={bot}
                parentBotName={rootBot.name}
                onOpenParentBot={
                  bot.parent_bot_id
                    ? () => onSelectBot(rootBot.id)
                    : undefined
                }
                modelOptions={(() => {
                  const runtimeModels = getModelsForRuntime(
                    bot.runtime,
                    runtimes
                  )
                  return [
                    { value: '', label: 'Default' },
                    ...(bot.model && !runtimeModels.includes(bot.model)
                      ? [
                          {
                            value: bot.model,
                            label: formatModelDisplayLabel(bot.model)
                          }
                        ]
                      : []),
                    ...runtimeModels.map((m) => ({
                      value: m,
                      label: formatModelDisplayLabel(m)
                    }))
                  ]
                })()}
                memoryRevision={memoryRevision}
                onFetchMemory={onFetchBotMemory}
                onSaveFile={onSaveBotMemoryFile}
                onDeleteFile={onDeleteBotMemoryFile}
                onTriggerTidy={onTriggerBotMemoryTidy}
                onFetchHistory={onFetchBotMemoryHistory}
                onUndo={onUndoBotMemory}
                onUpdateModel={onUpdateModel}
                onUpdateModelConfig={onUpdateModelConfig}
                onUpdateSandbox={onUpdateSandbox}
                onUpdateCoordinatorMode={onUpdateCoordinatorMode}
                onSetPreviewUrl={onSetPreviewUrl}
                onCompact={onCompact}
                onOpenGlobalMemorySettings={onOpenBotMemorySettings}
              />
            ) : rightPane === 'tasks' ? (
              <TasksInspectorPane
                parentBot={rootBot}
                activeBotId={bot.id}
                tasks={childTasks}
                runtimes={runtimes}
                onOpenFullTask={onSelectBot}
                onDelegateTask={onDelegateTask}
                onReuseTask={onReuseTask}
                onStopTask={onStopBot}
                onRemoveTask={onRemoveBot}
                onRespondApproval={onRespondBotApproval}
              />
            ) : rightPane === 'review' ? (
              <div className="flex h-full flex-col bg-white dark:bg-[#09090B]">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.05] px-3 py-2 dark:border-white/[0.06]">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {diffSummary?.branch ? (
                      <span className="truncate rounded bg-black/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-neutral-600 dark:bg-white/[0.06] dark:text-neutral-300">
                        {diffSummary.branch}
                      </span>
                    ) : (
                      <span className="text-[11px] text-neutral-500">
                        Workspace changes
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={diffLoading}
                    onClick={() => void loadReviewData()}
                    className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 disabled:opacity-50 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                    title="Refresh diff & visual trace"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${diffLoading ? 'animate-spin' : ''}`}
                    />
                    Refresh
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-3">
                  {traceFrames.length > 0 && (
                    <div className="mb-4 overflow-hidden rounded-xl border border-black/[0.08] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#121216]">
                      <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-1.5 dark:border-white/[0.06]">
                        <span className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                          <Film className="h-3.5 w-3.5 text-neutral-500" />
                          Visual Trace ({traceIdx + 1}/{traceFrames.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => setTracePlaying((p) => !p)}
                          className="flex items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[10px] font-medium text-neutral-700 hover:bg-neutral-50 dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-neutral-200"
                        >
                          {tracePlaying ? (
                            <>
                              <Pause className="h-2.5 w-2.5" /> Pause
                            </>
                          ) : (
                            <>
                              <Play className="h-2.5 w-2.5" /> Replay
                            </>
                          )}
                        </button>
                      </div>
                      <div className="bg-neutral-100 dark:bg-black">
                        <img
                          src={`data:${traceFrames[traceIdx].mime};base64,${traceFrames[traceIdx].data_base64}`}
                          alt="Visual trace frame"
                          className="max-h-52 w-full object-contain"
                        />
                      </div>
                      {traceFrames.length > 1 && (
                        <div className="px-3 py-2">
                          <input
                            type="range"
                            min={0}
                            max={traceFrames.length - 1}
                            value={traceIdx}
                            onChange={(e) => {
                              setTracePlaying(false)
                              setTraceIdx(Number(e.target.value))
                            }}
                            className="w-full accent-neutral-900 dark:accent-neutral-100"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {diffLoading ? (
                    <p className="text-xs text-neutral-500">
                      Inspecting changes…
                    </p>
                  ) : !diffSummary || !diffSummary.has_changes ? (
                    <p className="text-xs text-neutral-500">
                      No file changes detected in this Bot&apos;s workspace yet.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-col gap-1">
                        {diffSummary.files.map((f) => (
                          <div
                            key={f.path}
                            className="flex items-center justify-between rounded-lg border border-black/[0.06] bg-[#FAFAFA] px-2.5 py-1.5 text-[11px] dark:border-white/[0.08] dark:bg-[#121216]"
                          >
                            <span className="truncate font-mono text-neutral-800 dark:text-neutral-200">
                              {f.path}
                            </span>
                            <span className="ml-3 shrink-0 font-mono text-[10px]">
                              <span className="text-emerald-600 dark:text-emerald-400">
                                +{f.additions}
                              </span>{' '}
                              <span className="text-rose-600 dark:text-rose-400">
                                -{f.deletions}
                              </span>
                            </span>
                          </div>
                        ))}
                      </div>

                      {diffSummary.unified_diff && (
                        <DiffViewer
                          unifiedDiff={diffSummary.unified_diff}
                          onSubmitComment={onSendDiffComment}
                          onOpenFile={(p) => openFileTab(p, true)}
                        />
                      )}
                    </div>
                  )}

                  {verifyResult && (
                    <div
                      className={`mt-3 rounded-xl border p-2.5 text-xs ${
                        verifyResult.passed
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200'
                          : 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-200'
                      }`}
                    >
                      <div className="font-medium">
                        {!verifyResult.ran
                          ? 'Verify Hooks'
                          : verifyResult.passed
                            ? `Verify passed (${verifyResult.commands.join(', ')})`
                            : `Verify failed — sent to Bot to self-heal`}
                      </div>
                      {verifyResult.output && (
                        <pre className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap font-mono text-[11px] opacity-90">
                          {verifyResult.output}
                        </pre>
                      )}
                    </div>
                  )}

                  {prResult && (
                    <div
                      className={`mt-3 rounded-xl border p-2.5 text-xs ${
                        prResult.created
                          ? 'border-violet-300 bg-violet-50 text-violet-900 dark:border-violet-500/40 dark:bg-violet-500/10 dark:text-violet-200'
                          : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200'
                      }`}
                    >
                      <div>{prResult.message}</div>
                      {prResult.url && (
                        <a
                          href={prResult.url}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-1 inline-flex items-center gap-1 font-medium underline"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Open Pull Request
                        </a>
                      )}
                    </div>
                  )}

                  {mergeResult && (
                    <div
                      className={`mt-3 rounded-xl border p-2.5 text-xs ${
                        mergeResult.merged
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200'
                          : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200'
                      }`}
                    >
                      {mergeResult.message}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center justify-end gap-2 border-t border-black/[0.06] px-3 py-2.5 dark:border-white/[0.08]">
                  <button
                    type="button"
                    disabled={prBusy || !diffSummary?.has_changes}
                    onClick={() => void handleCreatePr()}
                    className="flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:border-black/25 hover:text-neutral-950 disabled:opacity-40 dark:border-white/[0.12] dark:bg-[#141417] dark:text-neutral-200"
                  >
                    <GitPullRequest className="h-3.5 w-3.5" />
                    {prBusy ? 'Creating PR…' : 'Create PR'}
                  </button>
                  <button
                    type="button"
                    disabled={mergeBusy || !diffSummary?.has_changes}
                    onClick={() => void handleMerge()}
                    className="flex items-center gap-1.5 rounded-lg bg-neutral-950 px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                  >
                    <GitMerge className="h-3.5 w-3.5" />
                    {mergeBusy ? 'Merging…' : 'Merge to Main'}
                  </button>
                </div>
              </div>
            ) : rightPane === 'preview' ? (
              <>
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-slate-200/80 bg-white px-3 dark:border-white/10 dark:bg-slate-900/70">
                  <form
                    onSubmit={handleUrlSubmit}
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-[#FAFAFA] px-2 py-1 dark:border-white/10 dark:bg-slate-950/80"
                  >
                    <Globe className="h-3 w-3 shrink-0 text-slate-400" />
                    <input
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="http://localhost:5173"
                      className="w-full bg-transparent text-[11px] text-slate-800 placeholder:text-slate-400 focus:outline-none dark:text-slate-200"
                    />
                  </form>

                  <div className="flex shrink-0 items-center rounded-md border border-slate-200/90 bg-[#FAFAFA] p-0.5 text-[10px] dark:border-white/10 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => setInteractMode('interact')}
                      title="Forward clicks & wheel to page (hold Alt + wheel to scroll panel)"
                      className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${
                        interactMode === 'interact'
                          ? 'bg-white font-medium text-neutral-900 dark:text-neutral-100 shadow-2xs dark:bg-white/10 dark:text-white'
                          : 'text-slate-500'
                      }`}
                    >
                      <MousePointerClick className="h-2.5 w-2.5" />
                      Click
                    </button>
                    <button
                      type="button"
                      onClick={() => setInteractMode('annotate')}
                      title="Draw visual annotations (wheel scrolls preview panel)"
                      className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${
                        interactMode === 'annotate'
                          ? 'bg-neutral-950 dark:bg-neutral-100 dark:text-neutral-950 font-medium text-white'
                          : 'text-slate-500'
                      }`}
                    >
                      <Crosshair className="h-2.5 w-2.5" />
                      Draw
                    </button>
                  </div>

                  {viewportFrame && (
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewScale((s) => (s === 'fit' ? 'actual' : 'fit'))
                      }
                      className="shrink-0 rounded-md border border-slate-200/90 bg-[#FAFAFA] px-1.5 py-0.5 font-mono text-[10px] text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-white/10"
                      title="Toggle between Fit-to-pane and scrollable 100% viewport"
                    >
                      {previewScale === 'fit' ? 'Fit' : '100%'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      if (bot.cdp_connected) {
                        onBrowserInteract({ action: 'reload' })
                      } else {
                        setReloadKey((k) => k + 1)
                      }
                    }}
                    className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-white/5"
                    title="Reload preview"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setRightPane('hidden')}
                    className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-white/5"
                    title="Hide right panel"
                  >
                    <PanelRightClose className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div
                  ref={viewportRef}
                  tabIndex={0}
                  onKeyDown={handleCdpKeyDown}
                  className={`relative flex min-h-0 flex-1 overflow-auto bg-zinc-100 outline-none dark:bg-[#09090B] ${
                    previewScale === 'actual' && viewportFrame
                      ? 'items-start justify-start p-3'
                      : 'items-center justify-center'
                  }`}
                >
                  {viewportFrame ? (
                    <div
                      className={
                        previewScale === 'actual'
                          ? 'relative aspect-[16/10] w-[1024px] shrink-0'
                          : 'relative aspect-[16/10] max-h-full w-full'
                      }
                    >
                      <img
                        src={viewportFrame}
                        alt={`${bot.name} CDP viewport`}
                        onClick={handleCdpClick}
                        onWheel={handleCdpWheel}
                        draggable={false}
                        className={`h-full w-full select-none object-fill ${
                          interactMode === 'interact'
                            ? 'cursor-pointer'
                            : 'cursor-crosshair'
                        }`}
                      />
                      <AnnotationCanvas
                        active={interactMode === 'annotate'}
                        annotations={bot.annotations}
                        botHighlights={bot.bot_highlights ?? []}
                        onClearHighlights={onClearHighlights}
                        onSubmit={(rect, note) =>
                          onSendAnnotation(rect, note, bot.preview_url)
                        }
                      />
                    </div>
                  ) : hasLiveUrl ? (
                    <div className="relative h-full w-full min-h-[320px]">
                      <iframe
                        key={`${bot.preview_url}-${reloadKey}`}
                        src={bot.preview_url}
                        title={bot.name}
                        className="h-full w-full border-0 bg-white"
                      />
                      <AnnotationCanvas
                        active={interactMode === 'annotate'}
                        annotations={bot.annotations}
                        botHighlights={bot.bot_highlights ?? []}
                        onClearHighlights={onClearHighlights}
                        onSubmit={(rect, note) =>
                          onSendAnnotation(rect, note, bot.preview_url)
                        }
                      />
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-2 px-6 text-center text-zinc-400">
                      <Globe className="h-8 w-8 opacity-40" />
                      <p className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                        Attach a Live Preview URL
                      </p>
                      <p className="max-w-xs text-[11px] text-zinc-500">
                        Enter your local dev server URL above (e.g.{' '}
                        <code>http://localhost:5173</code>) to inspect and draw
                        visual annotations straight into the AI chat.
                      </p>
                    </div>
                  )}
                </div>
              </>
            ) : rightPane === 'terminal' ? (
              <div className="relative flex h-full min-h-0 flex-1 flex-col bg-[#0A0A0C]">
                <TerminalPane
                  log={terminalLog}
                  theme={theme}
                  onInput={onSendTerminalInput}
                  onResize={onResizeTerminal}
                />
              </div>
            ) : (
              <div className="relative flex h-full flex-col">
                <CodeWorkspace
                  botId={bot.id}
                  theme={theme}
                  maximized={inspectorMaximized}
                  requestedFile={requestedCodeFile}
                  requestedSidebarMode={requestedSidebarMode}
                  requestedQuickOpenSeq={requestedQuickOpenSeq}
                  hideInternalTabs
                  onDirtyPathsChange={(paths) =>
                    setDirtyFilePathsByBot((prev) => ({
                      ...prev,
                      [bot.id]: paths
                    }))
                  }
                  onFetchTree={fetchFileTreeCached}
                  onReadFile={onReadFile}
                  onWriteFile={onWriteFile}
                  onDeleteFile={onDeleteFile}
                  onRenameFile={onRenameFile}
                  onCreateDir={onCreateDir}
                  onSearchFiles={onSearchFiles}
                  onFileOpened={(p) => openFileTab(p, false)}
                />
              </div>
            )}
            </React.Suspense>
            </ErrorBoundary>
            </div>
          </aside>
        )}
    </div>
  )
}

export const BotStage = React.memo(BotStageInner)
