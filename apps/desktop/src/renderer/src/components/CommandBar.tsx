import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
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
  SandboxMode
} from '../types/protocol'
import { useVoiceInput } from '../hooks/useVoiceInput'

interface CommandBarProps {
  disabled: boolean
  bots: BotState[]
  onDispatch: (req: CreateBotRequest) => void
}

const RUNTIMES: { id: AgentRuntime; label: string }[] = [
  { id: 'simulated', label: 'Simulated' },
  { id: 'claude_code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'shell', label: 'Shell' }
]

const REPO_STORAGE_KEY = 'flock:last_repo_path'

export const CommandBar: React.FC<CommandBarProps> = ({
  disabled,
  bots,
  onDispatch
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [goal, setGoal] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [repoPath, setRepoPath] = useState(
    () => window.localStorage.getItem(REPO_STORAGE_KEY) ?? ''
  )
  const [dependsOnId, setDependsOnId] = useState('')
  const [showUrlField, setShowUrlField] = useState(false)
  const [showRepoField, setShowRepoField] = useState(false)
  const [showDepField, setShowDepField] = useState(false)
  const [runtime, setRuntime] = useState<AgentRuntime>('simulated')
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>('strict')
  const voice = useVoiceInput((transcript) => setGoal(transcript))

  // ⌘K / Ctrl+K focuses the dispatch pill immediately
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        inputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!goal.trim() || disabled) return
    onDispatch({
      goal: goal.trim(),
      runtime,
      sandbox_mode: sandboxMode,
      depends_on: dependsOnId ? [dependsOnId] : [],
      repo_path: repoPath.trim() || undefined,
      preview_url: previewUrl.trim() || undefined
    })
    setGoal('')
    setDependsOnId('')
  }

  const shortRepoLabel = repoPath
    ? repoPath.split(/[/\\]/).filter(Boolean).pop() ?? repoPath
    : null

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex justify-center px-4">
      <form
        onSubmit={handleSubmit}
        className="pointer-events-auto flex w-full max-w-2xl flex-col gap-2 rounded-2xl border border-white/15 bg-zinc-900/90 p-2 shadow-[0_20px_60px_rgba(0,0,0,0.65)] backdrop-blur-2xl"
      >
        <div className="flex items-center gap-2 px-1.5">
          <Sparkles className="h-4 w-4 shrink-0 text-indigo-400" />
          <input
            ref={inputRef}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="Dispatch a new Bot… (⌘K)"
            className="flex-1 bg-transparent py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />

          <select
            value={runtime}
            onChange={(e) => setRuntime(e.target.value as AgentRuntime)}
            className="rounded-lg border border-white/10 bg-zinc-950/80 px-2 py-1 text-[11px] text-zinc-300 focus:outline-none"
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
            className={`flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] transition-colors ${
              repoPath || showRepoField
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                : 'border-white/10 text-zinc-400 hover:text-zinc-200'
            }`}
            title={repoPath ? `Project: ${repoPath}` : 'Choose project folder'}
          >
            <FolderGit2 className="h-3.5 w-3.5" />
            {shortRepoLabel && (
              <span className="max-w-[96px] truncate">{shortRepoLabel}</span>
            )}
          </button>

          {bots.length > 0 && (
            <button
              type="button"
              onClick={() => setShowDepField((v) => !v)}
              className={`flex h-7 w-7 items-center justify-center rounded-lg border text-xs transition-colors ${
                dependsOnId || showDepField
                  ? 'border-violet-500/50 bg-violet-500/15 text-violet-300'
                  : 'border-white/10 text-zinc-400 hover:text-zinc-200'
              }`}
              title="Chain after an existing Bot (depends_on handoff)"
            >
              <Link2 className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              setSandboxMode((m) => (m === 'strict' ? 'standard' : 'strict'))
            }
            className={`flex h-7 w-7 items-center justify-center rounded-lg border text-xs transition-colors ${
              sandboxMode === 'strict'
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-white/10 text-zinc-500 hover:text-zinc-300'
            }`}
            title={
              sandboxMode === 'strict'
                ? 'OS Sandbox: Strict (confined to Bot worktree)'
                : 'OS Sandbox: Standard'
            }
          >
            <Shield className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setShowUrlField((v) => !v)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg border text-xs transition-colors ${
              showUrlField || previewUrl
                ? 'border-indigo-500/50 bg-indigo-500/15 text-indigo-300'
                : 'border-white/10 text-zinc-400 hover:text-zinc-200'
            }`}
            title="Attach live browser preview URL"
          >
            <Globe className="h-3.5 w-3.5" />
          </button>

          {voice.supported && (
            <button
              type="button"
              onClick={voice.toggle}
              className={`flex h-7 w-7 items-center justify-center rounded-lg border text-xs transition-colors ${
                voice.listening
                  ? 'border-rose-500/60 bg-rose-500/20 text-rose-300 animate-pulse'
                  : 'border-white/10 text-zinc-400 hover:text-zinc-200'
              }`}
              title={voice.listening ? 'Stop listening' : 'Voice dispatch'}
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
            disabled={!goal.trim() || disabled}
            className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-500 text-white shadow hover:bg-indigo-400 disabled:opacity-40"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        </div>

        {showDepField && bots.length > 0 && (
          <div className="flex items-center gap-2 border-t border-white/5 px-2 pt-2">
            <span className="text-[11px] text-zinc-500">Run After Bot</span>
            <select
              value={dependsOnId}
              onChange={(e) => setDependsOnId(e.target.value)}
              className="flex-1 rounded-md border border-white/10 bg-zinc-950/90 px-2 py-1 text-xs text-zinc-200 focus:outline-none"
            >
              <option value="">None (start immediately)</option>
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} — {b.goal.slice(0, 40)}
                </option>
              ))}
            </select>
          </div>
        )}

        {showRepoField && (
          <div className="flex items-center gap-2 border-t border-white/5 px-2 pt-2">
            <span className="text-[11px] text-zinc-500">Project Path</span>
            <input
              value={repoPath}
              onChange={(e) => updateRepoPath(e.target.value)}
              placeholder="/path/to/your/git-repo"
              className="flex-1 bg-transparent font-mono text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none"
            />
          </div>
        )}

        {showUrlField && (
          <div className="flex items-center gap-2 border-t border-white/5 px-2 pt-2">
            <span className="text-[11px] text-zinc-500">Preview URL</span>
            <input
              value={previewUrl}
              onChange={(e) => setPreviewUrl(e.target.value)}
              placeholder="http://localhost:5173"
              className="flex-1 bg-transparent text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none"
            />
          </div>
        )}
      </form>
    </div>
  )
}
