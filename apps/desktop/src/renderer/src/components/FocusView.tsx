import React, { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  ArrowLeft,
  Check,
  Code2,
  Columns2,
  Crosshair,
  ExternalLink,
  Eye,
  Film,
  GitMerge,
  GitPullRequest,
  Globe,
  Mic,
  MicOff,
  MousePointerClick,
  Pause,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  Terminal,
  X
} from 'lucide-react'
import type {
  BotDiffSummary,
  BotState,
  BrowserAction,
  DiffCommentRequest,
  FileContentResponse,
  FileTreeNode,
  HookRunResult,
  MergeResult,
  NormalizedRect,
  OpenEditorResult,
  PrResult,
  VisualTraceFrame
} from '../types/protocol'
import { useVoiceInput } from '../hooks/useVoiceInput'
import { AnnotationCanvas } from './AnnotationCanvas'
import { CodeWorkspace } from './CodeWorkspace'
import { DiffViewer } from './DiffViewer'
import { TerminalPane } from './TerminalPane'

interface FocusViewProps {
  bot: BotState
  theme: 'light' | 'dark'
  terminalLog: string
  viewportFrame?: string
  onBack: () => void
  onSendMessage: (text: string) => void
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
  onOpenInEditor: (editor?: string) => Promise<OpenEditorResult>
  onVerifyBot: () => Promise<HookRunResult>
  onFetchFileTree: () => Promise<FileTreeNode[]>
  onReadFile: (path: string) => Promise<FileContentResponse>
  onWriteFile: (path: string, content: string) => Promise<void>
  onDeleteFile: (path: string) => Promise<void>
}

export const FocusView: React.FC<FocusViewProps> = ({
  bot,
  theme,
  terminalLog,
  viewportFrame,
  onBack,
  onSendMessage,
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
  onOpenInEditor,
  onVerifyBot,
  onFetchFileTree,
  onReadFile,
  onWriteFile,
  onDeleteFile
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const [surface, setSurface] = useState<'preview' | 'split' | 'code'>(
    'preview'
  )
  const [mode, setMode] = useState<'interact' | 'annotate'>('annotate')
  const [urlInput, setUrlInput] = useState(
    bot.preview_url === 'about:blank' ? 'http://localhost:5173' : bot.preview_url
  )
  const [reloadKey, setReloadKey] = useState(0)
  const [chatInput, setChatInput] = useState('')
  const [showRawTerminal, setShowRawTerminal] = useState(false)
  const voice = useVoiceInput((transcript) => setChatInput(transcript))

  const [reviewOpen, setReviewOpen] = useState(false)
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

  const flashToast = (msg: string) => {
    setActionToast(msg)
    window.setTimeout(() => {
      setActionToast((cur) => (cur === msg ? null : cur))
    }, 3500)
  }

  useEffect(() => {
    if (!tracePlaying || traceFrames.length <= 1) return
    const timer = window.setInterval(() => {
      setTraceIdx((prev) => (prev + 1) % traceFrames.length)
    }, 650)
    return () => window.clearInterval(timer)
  }, [tracePlaying, traceFrames.length])

  const hasLiveUrl =
    bot.preview_url &&
    bot.preview_url !== 'about:blank' &&
    /^https?:\/\//i.test(bot.preview_url)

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

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!chatInput.trim()) return
    onSendMessage(chatInput.trim())
    setChatInput('')
  }

  const handleCdpClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (mode !== 'interact' || !viewportRef.current) return
    viewportRef.current.focus()
    const rect = viewportRef.current.getBoundingClientRect()
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
    onBrowserInteract({ action: 'click', x, y })
  }

  const handleCdpWheel = (e: React.WheelEvent<HTMLImageElement>) => {
    if (mode !== 'interact') return
    onBrowserInteract({
      action: 'scroll',
      delta_x: e.deltaX,
      delta_y: e.deltaY
    })
  }

  const handleCdpKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (mode !== 'interact' || !viewportFrame) return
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

  const openReviewDrawer = async () => {
    setReviewOpen(true)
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

  const handleOpenEditor = async () => {
    try {
      const res = await onOpenInEditor('auto')
      flashToast(res.message)
    } catch {
      flashToast('Failed to open external editor')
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

  const showPreview = surface === 'preview' || surface === 'split'
  const showCode = surface === 'code' || surface === 'split'

  return (
    <motion.div
      layoutId={`bot-card-${bot.id}`}
      className="relative flex h-full w-full flex-col bg-zinc-50 dark:bg-zinc-950"
    >
      {actionToast && (
        <div className="pointer-events-none absolute right-4 top-14 z-50 rounded-xl border border-zinc-200 bg-white/95 px-3 py-1.5 text-xs font-medium text-zinc-800 shadow-lg backdrop-blur-md dark:border-white/15 dark:bg-zinc-900/95 dark:text-zinc-100">
          {actionToast}
        </div>
      )}

      {/* Minimal Focus Top Bar */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-zinc-200 bg-white px-4 dark:border-white/10 dark:bg-zinc-950">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All Bots
          </button>
          <span className="h-4 w-px shrink-0 bg-zinc-200 dark:bg-white/10" />
          <span className="shrink-0 whitespace-nowrap text-sm font-medium text-zinc-900 dark:text-zinc-100">
            {bot.name}
          </span>
          <span className="hidden min-w-0 truncate text-xs text-zinc-500 xl:inline">
            {bot.summary}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Surface switcher: Preview | Split | Code */}
          <div className="flex shrink-0 items-center rounded-lg border border-zinc-200 bg-zinc-100/80 p-0.5 text-xs dark:border-white/10 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => setSurface('preview')}
              className={`flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 transition-colors ${
                surface === 'preview'
                  ? 'bg-white font-medium text-zinc-900 shadow-xs dark:bg-white/10 dark:text-white dark:shadow-none'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
              title="Live browser preview"
            >
              <Eye className="h-3.5 w-3.5" />
              Preview
            </button>
            <button
              type="button"
              onClick={() => setSurface('split')}
              className={`flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 transition-colors ${
                surface === 'split'
                  ? 'bg-white font-medium text-zinc-900 shadow-xs dark:bg-white/10 dark:text-white dark:shadow-none'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
              title="Code editor + Live preview side by side"
            >
              <Columns2 className="h-3.5 w-3.5" />
              Split
            </button>
            <button
              type="button"
              onClick={() => setSurface('code')}
              className={`flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 transition-colors ${
                surface === 'code'
                  ? 'bg-white font-medium text-zinc-900 shadow-xs dark:bg-white/10 dark:text-white dark:shadow-none'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
              title="File tree & code editor"
            >
              <Code2 className="h-3.5 w-3.5" />
              Code
            </button>
          </div>

          {/* Interact vs Annotate toggle */}
          {showPreview && (
            <div className="flex shrink-0 items-center rounded-lg border border-zinc-200 bg-zinc-100/80 p-0.5 text-xs dark:border-white/10 dark:bg-zinc-900">
              <button
                type="button"
                onClick={() => setMode('interact')}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 transition-colors ${
                  mode === 'interact'
                    ? 'bg-white font-medium text-zinc-900 shadow-xs dark:bg-white/10 dark:text-white dark:shadow-none'
                    : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                <MousePointerClick className="h-3.5 w-3.5" />
                Interact
              </button>
              <button
                type="button"
                onClick={() => setMode('annotate')}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 transition-colors ${
                  mode === 'annotate'
                    ? 'bg-indigo-600 font-medium text-white shadow-xs dark:bg-indigo-500'
                    : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
                Annotate
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleOpenEditor()}
            className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-transparent dark:text-zinc-300 dark:hover:bg-white/5"
            title="Open Bot worktree in Cursor / VS Code / Zed"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            IDE
          </button>

          <button
            type="button"
            disabled={verifyBusy}
            onClick={() => void handleVerify()}
            className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-emerald-200 bg-emerald-50 px-2 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
            title="Run .flock.json verify hooks (auto-heals Bot on failure)"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {verifyBusy ? 'Verifying…' : 'Verify'}
          </button>

          <button
            type="button"
            onClick={() => void openReviewDrawer()}
            className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/40 dark:bg-indigo-500/10 dark:text-indigo-200 dark:hover:bg-indigo-500/20"
          >
            <GitMerge className="h-3.5 w-3.5" />
            Review & Merge
          </button>

          <button
            type="button"
            onClick={onStop}
            className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:border-rose-300 hover:text-rose-600 dark:border-white/10 dark:bg-transparent dark:text-zinc-300 dark:hover:border-rose-500/40 dark:hover:text-rose-300"
          >
            <Square className="h-3 w-3" />
            Pause
          </button>
        </div>
      </div>

      {/* Main Focus Split */}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-[3] border-r border-zinc-200 dark:border-white/10">
          {showCode && (
            <div
              className={`flex min-w-0 flex-1 ${
                showPreview
                  ? 'border-r border-zinc-200 dark:border-white/10'
                  : ''
              }`}
            >
              <CodeWorkspace
                botId={bot.id}
                theme={theme}
                onFetchTree={onFetchFileTree}
                onReadFile={onReadFile}
                onWriteFile={onWriteFile}
                onDeleteFile={onDeleteFile}
              />
            </div>
          )}

          {showPreview && (
            <div className="flex min-w-0 flex-1 flex-col bg-zinc-100/70 dark:bg-zinc-900/40">
              <form
                onSubmit={handleUrlSubmit}
                className="flex h-10 items-center gap-2 border-b border-zinc-200 bg-white px-3 dark:border-white/5 dark:bg-transparent"
              >
                <Globe className="h-3.5 w-3.5 text-zinc-400 dark:text-zinc-500" />
                <input
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="http://localhost:5173"
                  className="flex-1 bg-transparent text-xs text-zinc-800 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-200 dark:placeholder:text-zinc-600"
                />
                {bot.cdp_connected && (
                  <span className="rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300">
                    CDP Live
                  </span>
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
                  className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-200"
                  title="Reload viewport"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </form>

              <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-zinc-100 dark:bg-zinc-950">
                {viewportFrame ? (
                  <div
                    ref={viewportRef}
                    tabIndex={0}
                    onKeyDown={handleCdpKeyDown}
                    className="relative aspect-[16/10] max-h-full max-w-full w-full overflow-hidden rounded-sm shadow-sm focus:outline-none"
                  >
                    <img
                      src={viewportFrame}
                      alt={`${bot.name} CDP live stream`}
                      onClick={handleCdpClick}
                      onWheel={handleCdpWheel}
                      className={`h-full w-full object-fill select-none ${
                        mode === 'interact' ? 'cursor-pointer' : ''
                      }`}
                    />
                    <AnnotationCanvas
                      active={mode === 'annotate'}
                      annotations={bot.annotations}
                      botHighlights={bot.bot_highlights}
                      onSubmit={(rect, note) =>
                        onSendAnnotation(rect, note, bot.preview_url)
                      }
                      onClearHighlights={onClearHighlights}
                    />
                  </div>
                ) : hasLiveUrl ? (
                  <div
                    ref={viewportRef}
                    className="relative h-full w-full overflow-hidden"
                  >
                    <iframe
                      key={`${bot.preview_url}-${reloadKey}`}
                      src={bot.preview_url}
                      title={bot.name}
                      className="h-full w-full border-0 bg-white"
                    />
                    <AnnotationCanvas
                      active={mode === 'annotate'}
                      annotations={bot.annotations}
                      botHighlights={bot.bot_highlights}
                      onSubmit={(rect, note) =>
                        onSendAnnotation(rect, note, bot.preview_url)
                      }
                      onClearHighlights={onClearHighlights}
                    />
                  </div>
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-zinc-500">
                    <Globe className="h-10 w-10 opacity-30" />
                    <p className="text-sm text-zinc-600 dark:text-zinc-400">
                      Enter a preview URL above to launch this Bot&apos;s
                      isolated Chromium
                    </p>
                    <p className="text-xs text-zinc-400 dark:text-zinc-600">
                      Drag a box in Annotate mode to automatically capture the
                      DOM selector, screenshot, and console errors.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right 25%: Minimal Step Timeline + Pending Approval Card */}
        <div className="flex flex-1 min-w-[280px] max-w-[360px] flex-col bg-white dark:bg-zinc-950">
          <div className="flex h-10 items-center justify-between border-b border-zinc-200/80 px-3 dark:border-white/5">
            <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
              {showRawTerminal ? 'Interactive Terminal' : 'Activity'}
            </span>
            <button
              type="button"
              onClick={() => setShowRawTerminal((v) => !v)}
              className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                showRawTerminal
                  ? 'bg-zinc-200/80 text-zinc-900 dark:bg-white/10 dark:text-zinc-100'
                  : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-transparent dark:hover:text-zinc-300'
              }`}
            >
              <Terminal className="h-3 w-3" />
              CLI
            </button>
          </div>

          <div
            className={`flex-1 overflow-y-auto ${
              showRawTerminal ? 'p-0 overflow-hidden' : 'p-3'
            }`}
          >
            {showRawTerminal ? (
              <TerminalPane
                log={terminalLog}
                theme={theme}
                onInput={onSendTerminalInput}
                onResize={onResizeTerminal}
              />
            ) : (
              <div className="flex flex-col gap-2.5">
                {bot.steps.map((step) => (
                  <div
                    key={step.id}
                    className={`rounded-xl border px-3 py-2 text-xs leading-relaxed ${
                      step.kind === 'user'
                        ? 'border-zinc-200 bg-zinc-100/80 font-medium text-zinc-900 dark:border-white/10 dark:bg-white/5 dark:text-zinc-100'
                        : step.kind === 'annotation'
                          ? 'border-indigo-200 bg-indigo-50 text-indigo-900 dark:border-indigo-500/35 dark:bg-indigo-500/10 dark:text-indigo-100'
                          : step.kind === 'handoff'
                            ? 'border-violet-200 bg-violet-50 text-violet-900 dark:border-violet-500/35 dark:bg-violet-500/10 dark:text-violet-100'
                            : step.kind === 'guard'
                              ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200'
                              : step.kind === 'approval'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-500/35 dark:bg-emerald-500/10 dark:text-emerald-200'
                                : 'border-zinc-200/70 bg-zinc-50/70 text-zinc-700 dark:border-white/5 dark:bg-zinc-900/70 dark:text-zinc-300'
                    }`}
                  >
                    {step.text}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Pending Approval banner */}
          {bot.pending_approval && (
            <div className="mx-3 mb-2 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-400/40 dark:bg-amber-500/10">
              <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
                {bot.pending_approval.prompt}
              </p>
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onRespondApproval(true)}
                  className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                >
                  <Check className="h-3.5 w-3.5" />
                  Approve (y)
                </button>
                <button
                  type="button"
                  onClick={() => onRespondApproval(false)}
                  className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white py-1.5 text-xs text-zinc-700 hover:text-rose-600 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:text-rose-300"
                >
                  <X className="h-3.5 w-3.5" />
                  Deny (n)
                </button>
              </div>
            </div>
          )}

          {/* Instant steer / voice interrupt input */}
          <form
            onSubmit={handleChatSubmit}
            className="border-t border-zinc-200 p-3 dark:border-white/10"
          >
            <div className="flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 focus-within:border-indigo-400 focus-within:bg-white dark:border-white/10 dark:bg-zinc-900 dark:focus-within:border-indigo-500/60">
              <input
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Steer or interrupt this Bot…"
                className="flex-1 bg-transparent text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
              {voice.supported && (
                <button
                  type="button"
                  onClick={voice.toggle}
                  className={`flex h-7 w-7 items-center justify-center rounded-lg text-xs transition-colors ${
                    voice.listening
                      ? 'bg-rose-50 text-rose-600 animate-pulse dark:bg-rose-500/20 dark:text-rose-300'
                      : 'text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'
                  }`}
                  title={voice.listening ? 'Stop voice' : 'Talk to Bot'}
                >
                  {voice.listening ? (
                    <MicOff className="h-3.5 w-3.5" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                </button>
              )}
              <button
                type="submit"
                disabled={!chatInput.trim()}
                className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Minimal Review & Merge Slide-Over Drawer */}
      {reviewOpen && (
        <div className="absolute inset-0 z-40 flex justify-end bg-zinc-900/25 backdrop-blur-xs dark:bg-black/60">
          <div className="flex h-full w-full max-w-xl flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-white/15 dark:bg-zinc-950">
            <div className="flex h-12 items-center justify-between border-b border-zinc-200 px-4 dark:border-white/10">
              <div className="flex items-center gap-2">
                <GitMerge className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  Review & Merge
                </span>
                {diffSummary?.branch && (
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-600 dark:bg-white/5 dark:text-zinc-400">
                    {diffSummary.branch}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setTracePlaying(false)
                  setReviewOpen(false)
                }}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-white/5 dark:hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {/* Visual Trace Playback */}
              {traceFrames.length > 0 && (
                <div className="mb-5 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50 dark:border-white/10 dark:bg-zinc-900/70">
                  <div className="flex items-center justify-between border-b border-zinc-200 px-3 py-2 dark:border-white/5">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      <Film className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                      Visual Trace ({traceIdx + 1}/{traceFrames.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setTracePlaying((p) => !p)}
                      className="flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-transparent dark:bg-white/10 dark:text-zinc-100 dark:hover:bg-white/15"
                    >
                      {tracePlaying ? (
                        <>
                          <Pause className="h-3 w-3" /> Pause
                        </>
                      ) : (
                        <>
                          <Play className="h-3 w-3" /> Replay
                        </>
                      )}
                    </button>
                  </div>
                  <div className="bg-zinc-100 dark:bg-black">
                    <img
                      src={`data:${traceFrames[traceIdx].mime};base64,${traceFrames[traceIdx].data_base64}`}
                      alt="Visual trace frame"
                      className="max-h-56 w-full object-contain"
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
                        className="w-full accent-indigo-600"
                      />
                    </div>
                  )}
                </div>
              )}

              {diffLoading ? (
                <p className="text-xs text-zinc-500">Inspecting changes…</p>
              ) : !diffSummary || !diffSummary.has_changes ? (
                <p className="text-xs text-zinc-500">
                  No file changes detected in this Bot&apos;s workspace yet.
                </p>
              ) : (
                <div className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1.5">
                    {diffSummary.files.map((f) => (
                      <div
                        key={f.path}
                        className="flex items-center justify-between rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs dark:border-white/10 dark:bg-zinc-900/70"
                      >
                        <span className="truncate font-mono text-zinc-800 dark:text-zinc-200">
                          {f.path}
                        </span>
                        <span className="ml-3 shrink-0 font-mono text-[11px]">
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
                    />
                  )}
                </div>
              )}

              {verifyResult && (
                <div
                  className={`mt-4 rounded-xl border p-3 text-xs ${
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
                  className={`mt-4 rounded-xl border p-3 text-xs ${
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
                  className={`mt-4 rounded-xl border p-3 text-xs ${
                    mergeResult.merged
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200'
                      : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200'
                  }`}
                >
                  {mergeResult.message}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-zinc-200 p-4 dark:border-white/10">
              <button
                type="button"
                onClick={() => {
                  setTracePlaying(false)
                  setReviewOpen(false)
                }}
                className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-white/10 dark:text-zinc-300 dark:hover:bg-white/5"
              >
                Close
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={prBusy || !diffSummary?.has_changes}
                  onClick={() => void handleCreatePr()}
                  className="flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-100 disabled:opacity-40 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-200 dark:hover:bg-violet-500/25"
                >
                  <GitPullRequest className="h-3.5 w-3.5" />
                  {prBusy ? 'Creating PR…' : 'Create PR'}
                </button>
                <button
                  type="button"
                  disabled={mergeBusy || !diffSummary?.has_changes}
                  onClick={() => void handleMerge()}
                  className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  <GitMerge className="h-3.5 w-3.5" />
                  {mergeBusy ? 'Merging…' : 'Merge to Main'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </motion.div>
  )
}
