import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  AtSign,
  Bot,
  FolderGit2,
  Globe,
  Link2,
  Mic,
  MicOff,
  Shield,
  Sparkles
} from 'lucide-react'
import type {
  AgentRuntime,
  BotState,
  CreateBotRequest,
  SandboxMode,
  SkillConfig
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
  bots: BotState[]
  skills: SkillConfig[]
  settings: FlockSettings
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
  bots,
  skills,
  settings,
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
    <div className="flex h-full w-full flex-col items-center justify-center bg-white px-6 dark:bg-zinc-950">
      <div className="flex w-full max-w-2xl flex-col items-center">
        <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl border border-blue-200/80 bg-blue-50 text-blue-600 shadow-2xs dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-400">
          <Sparkles className="h-5 w-5" />
        </div>

        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          What should your next Bot build?
        </h1>
        <p className="mt-1.5 text-center text-xs text-slate-500 dark:text-slate-400">
          Give your Bot a clear name, then type{' '}
          <code className="rounded bg-blue-50 px-1 py-0.5 font-medium text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">
            @
          </code>{' '}
          to attach Skills or reference other Bots.
        </p>

        {/* Central AI Prompt Composer */}
        <form
          onSubmit={handleSubmit}
          className="relative mt-6 flex w-full flex-col rounded-2xl border border-slate-200 bg-white shadow-[0_8px_28px_rgba(37,99,235,0.06)] transition-colors focus-within:border-blue-500 dark:border-white/15 dark:bg-slate-900/90 dark:shadow-none dark:focus-within:border-blue-400/70"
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
                : 'border-slate-100 dark:border-white/5'
            }`}
          >
            <Bot
              className={`h-4 w-4 shrink-0 ${
                nameError
                  ? 'text-rose-500'
                  : 'text-blue-600 dark:text-blue-400'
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
              className="flex-1 bg-transparent text-xs font-medium text-slate-900 placeholder:font-normal placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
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
            <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-slate-200 bg-[#F6F8FB] px-2.5 py-1.5 dark:border-white/10 dark:bg-slate-950/60">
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
            <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-slate-200 bg-[#F6F8FB] px-2.5 py-1.5 dark:border-white/10 dark:bg-slate-950/60">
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
            <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-slate-200 bg-[#F6F8FB] px-2.5 py-1.5 dark:border-white/10 dark:bg-slate-950/60">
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
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={triggerAtSymbol}
                className="flex h-7 items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-300"
                title="Insert @ mention (Skill or Bot)"
              >
                <AtSign className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              </button>

              <select
                value={runtime}
                onChange={(e) => setRuntime(e.target.value as AgentRuntime)}
                className="h-7 rounded-lg border border-slate-200/90 bg-[#F6F8FB] px-2 text-[11px] font-medium text-slate-700 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-300"
              >
                {RUNTIMES.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => void handlePickRepo()}
                className={`flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
                  repoPath || showRepoField
                    ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-200'
                    : 'border-slate-200/90 text-slate-500 hover:border-blue-300 hover:text-blue-700 dark:border-white/10 dark:text-slate-400'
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
                className={`flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
                  showUrlField || previewUrl
                    ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-200'
                    : 'border-slate-200/90 text-slate-500 hover:border-blue-300 hover:text-blue-700 dark:border-white/10 dark:text-slate-400'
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
                  className={`flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
                    dependsOnId || showDepField
                      ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-200'
                      : 'border-slate-200/90 text-slate-500 hover:border-blue-300 hover:text-blue-700 dark:border-white/10 dark:text-slate-400'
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
                className={`flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
                  sandboxMode === 'strict'
                    ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-200'
                    : 'border-slate-200/90 text-slate-400 hover:text-slate-700 dark:border-white/10 dark:text-slate-500'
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
                  className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
                    voice.listening
                      ? 'border-rose-300 bg-rose-50 text-rose-600 animate-pulse dark:border-rose-500/60 dark:bg-rose-500/20 dark:text-rose-300'
                      : 'border-slate-200/90 text-slate-500 hover:border-blue-300 hover:text-blue-700 dark:border-white/10 dark:text-slate-400'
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
                className="flex h-8 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-40 dark:bg-blue-500 dark:hover:bg-blue-400"
              >
                Dispatch
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </form>

        {/* Quick starter prompts */}
        <div className="mt-4 flex flex-wrap justify-center gap-2">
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
              className="rounded-full border border-slate-200/90 bg-[#F6F8FB] px-3 py-1 text-[11px] text-slate-600 transition-colors hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-700 dark:border-white/10 dark:bg-slate-900 dark:text-slate-400 dark:hover:border-blue-500/40 dark:hover:text-blue-300"
            >
              {starter}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
