import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  AtSign,
  Bot,
  Check,
  Copy,
  FolderGit2,
  GitBranch,
  Globe,
  Link2,
  Mic,
  MicOff,
  RefreshCw,
  Shield
} from 'lucide-react'
import type {
  AgentRuntime,
  BotState,
  CreateBotRequest,
  RuntimeInfo,
  SandboxMode,
  SkillConfig,
  WorkspaceGitInfo
} from '../types/protocol'
import { useVoiceInput } from '../hooks/useVoiceInput'
import {
  buildMentionOptions,
  extractMentionTrigger,
  MentionPopover
} from './MentionPopover'
import type { FlockSettings } from '../hooks/useSettings'

interface NewBotStageProps {
  disabled: boolean
  isFirstBot?: boolean
  bots: BotState[]
  skills: SkillConfig[]
  runtimes: RuntimeInfo[]
  settings: FlockSettings
  onRefreshRuntimes: () => Promise<void>
  onFetchWorkspaceInfo: (path?: string) => Promise<WorkspaceGitInfo | null>
  onOpenSettings: () => void
  onDispatch: (req: CreateBotRequest) => void
}

const RUNTIMES: { id: AgentRuntime; label: string }[] = [
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'codebuddy', label: 'CodeBuddy' },
  { id: 'cursor_cli', label: 'Cursor CLI' },
  { id: 'claude_code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'gemini_cli', label: 'Gemini CLI' },
  { id: 'open_code', label: 'OpenCode' },
  { id: 'aider', label: 'Aider' },
  { id: 'shell', label: 'Shell' }
]

const QUICK_STARTERS = [
  'Refactor authentication flow and add unit tests',
  '@skill:ui-polish Inspect mobile responsive navigation and live preview',
  '@skill:code-review Audit API error handling and fix edge cases'
]

const REPO_STORAGE_KEY = 'flock:last_repo_path'

export const NewBotStage: React.FC<NewBotStageProps> = ({
  disabled,
  isFirstBot = false,
  bots,
  skills,
  runtimes,
  settings,
  onRefreshRuntimes,
  onFetchWorkspaceInfo,
  onOpenSettings,
  onDispatch
}) => {
  const nameInputRef = useRef<HTMLInputElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const [botName, setBotName] = useState('')
  const [nameError, setNameError] = useState(false)
  const [goal, setGoal] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [repoPath, setRepoPath] = useState(
    () =>
      settings.defaultRepoPath ||
      window.localStorage.getItem(REPO_STORAGE_KEY) ||
      ''
  )
  const [dependsOnId, setDependsOnId] = useState('')
  const [showUrlField, setShowUrlField] = useState(false)
  const [showRepoField, setShowRepoField] = useState(false)
  const [showDepField, setShowDepField] = useState(false)
  const [runtime, setRuntime] = useState<AgentRuntime>(settings.defaultRuntime)
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>(
    settings.defaultSandboxMode
  )
  const [copiedInstall, setCopiedInstall] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [workspaceInfo, setWorkspaceInfo] = useState<WorkspaceGitInfo | null>(
    null
  )

  useEffect(() => {
    if (disabled) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void onFetchWorkspaceInfo(repoPath.trim() || undefined).then((info) => {
        if (!cancelled) setWorkspaceInfo(info)
      })
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [disabled, repoPath, onFetchWorkspaceInfo])

  const installedRuntimes = runtimes.filter((r) => r.installed)
  const uninstalledRuntimes = runtimes.filter((r) => !r.installed)
  const selectedRuntimeInfo = runtimes.find((r) => r.id === runtime) ?? null
  const [mentionTrigger, setMentionTrigger] = useState<{
    start: number
    query: string
  } | null>(null)
  const [mentionIdx, setMentionIdx] = useState(0)
  const voice = useVoiceInput((transcript) => setGoal(transcript))

  useEffect(() => {
    setRuntime(settings.defaultRuntime)
  }, [settings.defaultRuntime])

  useEffect(() => {
    setSandboxMode(settings.defaultSandboxMode)
  }, [settings.defaultSandboxMode])

  useEffect(() => {
    if (settings.defaultRepoPath) {
      setRepoPath(settings.defaultRepoPath)
    }
  }, [settings.defaultRepoPath])

  useEffect(() => {
    nameInputRef.current?.focus()
    const onFocusDispatch = () => nameInputRef.current?.focus()
    window.addEventListener('flock:focus-dispatch', onFocusDispatch)
    return () =>
      window.removeEventListener('flock:focus-dispatch', onFocusDispatch)
  }, [])

  const mentionOptions = mentionTrigger
    ? buildMentionOptions(mentionTrigger.query, [], skills, bots, false)
    : []

  const updateGoalWithCaret = (next: string, caret: number) => {
    setGoal(next)
    const trig = extractMentionTrigger(next, caret)
    setMentionTrigger(trig)
    setMentionIdx(0)
  }

  const insertMention = (token: string) => {
    if (!mentionTrigger) return
    const caret = inputRef.current?.selectionStart ?? goal.length
    const before = goal.slice(0, mentionTrigger.start)
    const after = goal.slice(caret)
    const next = `${before}${token} ${after}`
    setGoal(next)
    setMentionTrigger(null)
    window.setTimeout(() => {
      const pos = before.length + token.length + 1
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(pos, pos)
    }, 0)
  }

  const triggerAtSymbol = () => {
    const el = inputRef.current
    const pos = el?.selectionStart ?? goal.length
    const prefix = goal.slice(0, pos)
    const suffix = goal.slice(pos)
    const needsSpace = prefix.length > 0 && !/\s$/.test(prefix)
    const inserted = needsSpace ? ' @' : '@'
    const next = `${prefix}${inserted}${suffix}`
    const nextPos = pos + inserted.length
    updateGoalWithCaret(next, nextPos)
    window.setTimeout(() => {
      el?.focus()
      el?.setSelectionRange(nextPos, nextPos)
    }, 0)
  }

  const updateRepoPath = (next: string) => {
    setRepoPath(next)
    if (next.trim()) {
      window.localStorage.setItem(REPO_STORAGE_KEY, next.trim())
    } else {
      window.localStorage.removeItem(REPO_STORAGE_KEY)
    }
  }

  const handlePickRepo = async () => {
    if (window.flockNative?.pickDirectory) {
      const picked = await window.flockNative.pickDirectory()
      if (picked) {
        updateRepoPath(picked)
        return
      }
    }
    setShowRepoField((v) => !v)
  }

  const submitGoal = () => {
    if (disabled || !goal.trim()) return
    if (!botName.trim()) {
      setNameError(true)
      nameInputRef.current?.focus()
      return
    }
    onDispatch({
      name: botName.trim(),
      goal: goal.trim(),
      runtime,
      sandbox_mode: sandboxMode,
      depends_on: dependsOnId ? [dependsOnId] : [],
      repo_path: repoPath.trim() || undefined,
      preview_url: previewUrl.trim() || undefined,
      command: settings.customCommand.trim() || undefined,
      enable_cdp: settings.enableCdpByDefault
    })
    setBotName('')
    setNameError(false)
    setGoal('')
    setDependsOnId('')
    setMentionTrigger(null)
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    submitGoal()
  }

  const shortRepoLabel = repoPath
    ? repoPath.split(/[/\\]/).filter(Boolean).pop() ?? repoPath
    : null

  return (
    <div className="flex h-full w-full flex-col items-center justify-center bg-white px-6 dark:bg-[#09090B]">
      <div className="flex w-full max-w-2xl flex-col items-center">
        {isFirstBot && (
          <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-[#FAFAFA] px-2.5 py-0.5 text-[11px] font-medium text-neutral-600 dark:border-white/[0.08] dark:bg-[#121216] dark:text-neutral-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            Welcome to Flock
          </div>
        )}

        <h1 className="text-xl font-medium tracking-tight text-neutral-950 dark:text-neutral-100">
          {isFirstBot
            ? 'Create your first Bot'
            : 'What should your next Bot build?'}
        </h1>
        <p className="mt-1.5 text-center text-xs text-neutral-500 dark:text-neutral-400">
          {isFirstBot ? (
            'Name your first Bot, pick an installed CLI runtime, and describe its goal to enter the workspace.'
          ) : (
            <>
              Name your Bot, then type{' '}
              <code className="rounded bg-black/[0.05] px-1 py-0.5 font-mono text-[11px] font-medium text-neutral-800 dark:bg-white/[0.08] dark:text-neutral-200">
                @
              </code>{' '}
              to attach Skills or reference other Bots.
            </>
          )}
        </p>

        {/* Folder & Git Branch Bar above dialog box */}
        <div className="mt-6 mb-2 flex w-full items-center justify-between gap-2 px-1 text-[11px] text-neutral-500 dark:text-neutral-400">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void handlePickRepo()}
              className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              title={
                workspaceInfo?.path ||
                repoPath ||
                'Click to choose project folder'
              }
            >
              <FolderGit2 className="h-3.5 w-3.5 shrink-0 opacity-75" />
              <span className="truncate font-mono">
                {workspaceInfo?.folder_name ?? shortRepoLabel ?? 'Workspace'}
              </span>
            </button>

            {workspaceInfo?.branch && (
              <>
                <span className="text-neutral-300 dark:text-neutral-700">/</span>
                <span
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-black/[0.045] px-1.5 py-0.5 font-mono text-[10px] font-medium text-neutral-700 dark:bg-white/[0.07] dark:text-neutral-300"
                  title={`Active Git branch: ${workspaceInfo.branch}`}
                >
                  <GitBranch className="h-3 w-3 opacity-75" />
                  {workspaceInfo.branch}
                </span>
              </>
            )}
          </div>

          {workspaceInfo?.path && (
            <span
              className="hidden max-w-[260px] truncate font-mono text-[10px] text-neutral-400 sm:inline dark:text-neutral-500"
              title={workspaceInfo.path}
            >
              {workspaceInfo.path}
            </span>
          )}
        </div>

        {/* Central AI Prompt Composer */}
        <form
          onSubmit={handleSubmit}
          className="relative flex w-full flex-col rounded-2xl border border-black/[0.09] bg-white shadow-[0_2px_12px_-2px_rgba(0,0,0,0.05)] transition-colors focus-within:border-neutral-900/30 dark:border-white/[0.09] dark:bg-[#121216] dark:shadow-[0_12px_32px_-12px_rgba(0,0,0,0.7)] dark:focus-within:border-white/25"
        >
          <MentionPopover
            open={mentionTrigger !== null}
            query={mentionTrigger?.query ?? ''}
            activeIndex={mentionIdx}
            files={[]}
            skills={skills}
            bots={bots}
            includeContextMentions={false}
            onHover={setMentionIdx}
            onSelect={insertMention}
          />

          {/* Required Bot Name Bar */}
          <div
            className={`flex items-center gap-2 border-b px-4 py-2.5 transition-colors ${
              nameError
                ? 'border-rose-300 bg-rose-50/50 dark:border-rose-500/40 dark:bg-rose-500/10'
                : 'border-black/[0.06] dark:border-white/[0.06]'
            }`}
          >
            <Bot
              className={`h-3.5 w-3.5 shrink-0 ${
                nameError
                  ? 'text-rose-500'
                  : 'text-neutral-400 dark:text-neutral-500'
              }`}
            />
            <input
              ref={nameInputRef}
              value={botName}
              onChange={(e) => {
                setBotName(e.target.value)
                if (nameError && e.target.value.trim()) setNameError(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  inputRef.current?.focus()
                }
              }}
              placeholder="Bot name * (e.g. checkout-ui, api-refactor, qa-runner)"
              className="flex-1 bg-transparent text-xs font-medium text-neutral-950 placeholder:font-normal placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
            />
            {nameError && (
              <span className="shrink-0 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                Required
              </span>
            )}
          </div>

          <textarea
            ref={inputRef}
            rows={3}
            value={goal}
            onChange={(e) =>
              updateGoalWithCaret(e.target.value, e.target.selectionStart)
            }
            onKeyDown={(e) => {
              if (mentionTrigger && mentionOptions.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setMentionIdx((i) => (i + 1) % mentionOptions.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setMentionIdx(
                    (i) =>
                      (i - 1 + mentionOptions.length) % mentionOptions.length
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
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submitGoal()
              }
            }}
            placeholder="Describe a task or type @ to attach a Skill or Bot… (Enter to dispatch)"
            className="w-full resize-none bg-transparent px-4 pt-3 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
          />

          {/* Expandable optional fields */}
          {showRepoField && (
            <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-slate-200 bg-[#FAFAFA] px-2.5 py-1.5 dark:border-white/10 dark:bg-slate-950/60">
              <span className="text-[11px] font-medium text-slate-500">
                Project Path
              </span>
              <input
                value={repoPath}
                onChange={(e) => updateRepoPath(e.target.value)}
                placeholder="/path/to/your/git-repo"
                className="flex-1 bg-transparent font-mono text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none dark:text-slate-200"
              />
            </div>
          )}

          {showUrlField && (
            <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-slate-200 bg-[#FAFAFA] px-2.5 py-1.5 dark:border-white/10 dark:bg-slate-950/60">
              <span className="text-[11px] font-medium text-slate-500">
                Preview URL
              </span>
              <input
                value={previewUrl}
                onChange={(e) => setPreviewUrl(e.target.value)}
                placeholder="http://localhost:5173"
                className="flex-1 bg-transparent text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none dark:text-slate-200"
              />
            </div>
          )}

          {showDepField && bots.length > 0 && (
            <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-slate-200 bg-[#FAFAFA] px-2.5 py-1.5 dark:border-white/10 dark:bg-slate-950/60">
              <span className="text-[11px] font-medium text-slate-500">
                Run After Bot
              </span>
              <select
                value={dependsOnId}
                onChange={(e) => setDependsOnId(e.target.value)}
                className="flex-1 bg-transparent text-xs text-slate-800 focus:outline-none dark:text-slate-200"
              >
                <option value="">None (start immediately)</option>
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} — {b.goal.slice(0, 42)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Composer Bottom Toolbar */}
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 dark:border-white/5">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={triggerAtSymbol}
                className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                title="Insert @ mention (Skill or Bot)"
              >
                <AtSign className="h-3.5 w-3.5" />
              </button>

              <select
                value={runtime}
                onChange={(e) => setRuntime(e.target.value as AgentRuntime)}
                className="h-7 rounded-md bg-transparent px-2 text-[11px] font-medium text-neutral-800 transition-colors hover:bg-black/[0.05] focus:outline-none dark:text-neutral-200 dark:hover:bg-white/[0.06]"
              >
                {runtimes.length > 0 ? (
                  <>
                    {installedRuntimes.length > 0 && (
                      <optgroup label="Installed">
                        {installedRuntimes.map((r) => (
                          <option
                            key={r.id}
                            value={r.id}
                            className="bg-white text-neutral-900 dark:bg-[#121216] dark:text-neutral-100"
                          >
                            {r.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {uninstalledRuntimes.length > 0 && (
                      <optgroup label="Not Installed">
                        {uninstalledRuntimes.map((r) => (
                          <option
                            key={r.id}
                            value={r.id}
                            className="bg-white text-neutral-500 dark:bg-[#121216] dark:text-neutral-400"
                          >
                            {r.label} (not installed)
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </>
                ) : (
                  RUNTIMES.map((r) => (
                    <option
                      key={r.id}
                      value={r.id}
                      className="bg-white text-neutral-900 dark:bg-[#121216] dark:text-neutral-100"
                    >
                      {r.label}
                    </option>
                  ))
                )}
              </select>

              <button
                type="button"
                onClick={() => void handlePickRepo()}
                className={`flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors ${
                  repoPath || showRepoField
                    ? 'bg-black/[0.06] text-neutral-950 dark:bg-white/[0.09] dark:text-neutral-100'
                    : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
                }`}
                title={repoPath ? `Project: ${repoPath}` : 'Choose project folder'}
              >
                <FolderGit2 className="h-3.5 w-3.5" />
                <span className="max-w-[110px] truncate">
                  {shortRepoLabel ?? 'Project'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowUrlField((v) => !v)}
                className={`flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors ${
                  showUrlField || previewUrl
                    ? 'bg-black/[0.06] text-neutral-950 dark:bg-white/[0.09] dark:text-neutral-100'
                    : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
                }`}
                title="Attach live browser preview URL"
              >
                <Globe className="h-3.5 w-3.5" />
                Preview
              </button>

              {bots.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowDepField((v) => !v)}
                  className={`flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors ${
                    dependsOnId || showDepField
                      ? 'bg-black/[0.06] text-neutral-950 dark:bg-white/[0.09] dark:text-neutral-100'
                      : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
                  }`}
                  title="Chain after an existing Bot"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Chain
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  setSandboxMode((m) =>
                    m === 'strict' ? 'standard' : 'strict'
                  )
                }
                className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                  sandboxMode === 'strict'
                    ? 'bg-black/[0.06] text-neutral-900 dark:bg-white/[0.09] dark:text-neutral-100'
                    : 'text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-800 dark:text-neutral-500 dark:hover:bg-white/[0.06]'
                }`}
                title={
                  sandboxMode === 'strict'
                    ? 'OS Sandbox: Strict (confined to Bot worktree)'
                    : 'OS Sandbox: Standard'
                }
              >
                <Shield className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {voice.supported && (
                <button
                  type="button"
                  onClick={voice.toggle}
                  className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                    voice.listening
                      ? 'bg-rose-500/15 text-rose-600 animate-pulse dark:text-rose-300'
                      : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
                  }`}
                  title={voice.listening ? 'Stop listening' : 'Voice dispatch'}
                >
                  {voice.listening ? (
                    <MicOff className="h-4 w-4" />
                  ) : (
                    <Mic className="h-4 w-4" />
                  )}
                </button>
              )}

              <button
                type="submit"
                disabled={!botName.trim() || !goal.trim() || disabled}
                title={!botName.trim() ? 'Enter a Bot name first' : undefined}
                className="flex h-8 items-center gap-1.5 rounded-lg bg-neutral-950 px-3.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-35 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
              >
                {isFirstBot ? 'Create First Bot' : 'Dispatch'}
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </form>

        {/* Quiet inline install guidance when selected CLI is not detected */}
        {selectedRuntimeInfo && !selectedRuntimeInfo.installed && (
          <div className="mt-3 flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-black/[0.08] bg-[#FAFAFA] px-3.5 py-2 text-[11px] dark:border-white/[0.08] dark:bg-[#121216]">
            <div className="flex min-w-0 items-center gap-2 text-neutral-600 dark:text-neutral-400">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
              <span className="shrink-0 font-medium text-neutral-800 dark:text-neutral-200">
                {selectedRuntimeInfo.label} not installed
              </span>
              {selectedRuntimeInfo.install_cmd && (
                <code className="truncate rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-neutral-700 dark:bg-white/[0.07] dark:text-neutral-300">
                  {selectedRuntimeInfo.install_cmd}
                </code>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {selectedRuntimeInfo.install_cmd && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(
                      selectedRuntimeInfo.install_cmd!
                    )
                    setCopiedInstall(true)
                    window.setTimeout(() => setCopiedInstall(false), 1500)
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium text-neutral-700 transition-colors hover:bg-black/[0.06] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                >
                  {copiedInstall ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  setRefreshing(true)
                  try {
                    await onRefreshRuntimes()
                  } finally {
                    window.setTimeout(() => setRefreshing(false), 300)
                  }
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                title="Re-scan installed CLIs"
              >
                <RefreshCw
                  className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                className="rounded-md px-2 py-0.5 text-[10px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
              >
                All Agents
              </button>
            </div>
          </div>
        )}

        {/* Quick starter prompts */}
        <div className="mt-4 flex flex-wrap justify-center gap-1.5">
          {QUICK_STARTERS.map((starter) => (
            <button
              key={starter}
              type="button"
              onClick={() => {
                setGoal(starter)
                if (!botName.trim()) {
                  nameInputRef.current?.focus()
                } else {
                  inputRef.current?.focus()
                }
              }}
              className="rounded-lg bg-black/[0.03] px-3 py-1 text-[11px] text-neutral-500 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 dark:bg-white/[0.04] dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
            >
              {starter}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
