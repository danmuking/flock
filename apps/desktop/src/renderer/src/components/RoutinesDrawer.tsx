import React, { useCallback, useEffect, useState } from 'react'
import { Clock, Play, Plus, Trash2, X } from 'lucide-react'
import type {
  AgentRuntime,
  CreateRoutineRequest,
  Routine
} from '../types/protocol'

interface RoutinesDrawerProps {
  open: boolean
  onClose: () => void
  onFetchRoutines: () => Promise<Routine[]>
  onCreateRoutine: (req: CreateRoutineRequest) => Promise<Routine>
  onToggleRoutine: (id: string, enabled: boolean) => Promise<Routine>
  onRunRoutineNow: (id: string) => Promise<void>
  onDeleteRoutine: (id: string) => Promise<void>
}

const INTERVAL_PRESETS = [
  { label: 'Every 15m', minutes: 15 },
  { label: 'Hourly', minutes: 60 },
  { label: 'Every 6h', minutes: 360 },
  { label: 'Daily', minutes: 1440 }
]

export const RoutinesDrawer: React.FC<RoutinesDrawerProps> = ({
  open,
  onClose,
  onFetchRoutines,
  onCreateRoutine,
  onToggleRoutine,
  onRunRoutineNow,
  onDeleteRoutine
}) => {
  const [routines, setRoutines] = useState<Routine[]>([])
  const [name, setName] = useState('')
  const [goal, setGoal] = useState('')
  const [runtime, setRuntime] = useState<AgentRuntime>('claude_code')
  const [intervalMinutes, setIntervalMinutes] = useState(60)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const list = await onFetchRoutines()
    setRoutines(list)
  }, [onFetchRoutines])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  if (!open) return null

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !goal.trim() || busy) return
    setBusy(true)
    try {
      const repoPath =
        window.localStorage.getItem('flock:last_repo_path') || undefined
      await onCreateRoutine({
        name: name.trim(),
        goal: goal.trim(),
        runtime,
        repo_path: repoPath,
        interval_minutes: intervalMinutes
      })
      setName('')
      setGoal('')
      await load()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-zinc-900/25 backdrop-blur-xs dark:bg-black/60"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-md flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-white/15 dark:bg-[#09090B]"
      >
        <div className="flex h-12 items-center justify-between border-b border-slate-200/80 px-4 dark:border-white/10">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
            <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Scheduled Routines
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-white/5 dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* New Routine Form */}
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="flex flex-col gap-2.5 border-b border-slate-200/80 bg-[#FAFAFA] p-4 dark:border-white/10 dark:bg-slate-900/40"
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Routine / Bot name * (e.g. Nightly-QA)"
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
          />
          <textarea
            rows={2}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="What should the Bot run automatically on schedule?"
            className="resize-none rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
          />

          <div className="flex items-center gap-2">
            <select
              value={runtime}
              onChange={(e) => setRuntime(e.target.value as AgentRuntime)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-300"
            >
              <option value="antigravity">Antigravity</option>
              <option value="codebuddy">CodeBuddy</option>
              <option value="cursor_cli">Cursor CLI</option>
              <option value="claude_code">Claude Code</option>
              <option value="codex">Codex</option>
              <option value="gemini_cli">Gemini CLI</option>
              <option value="open_code">OpenCode</option>
              <option value="aider">Aider</option>
              <option value="shell">Shell</option>
            </select>

            <select
              value={intervalMinutes}
              onChange={(e) => setIntervalMinutes(Number(e.target.value))}
              className="flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-300"
            >
              {INTERVAL_PRESETS.map((p) => (
                <option key={p.minutes} value={p.minutes}>
                  {p.label}
                </option>
              ))}
            </select>

            <button
              type="submit"
              disabled={!name.trim() || !goal.trim() || busy}
              className="flex items-center gap-1 rounded-lg bg-neutral-950 dark:bg-neutral-100 dark:text-neutral-950 px-3 py-1.5 text-xs font-medium text-white shadow-2xs hover:bg-neutral-800 dark:hover:bg-white disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </div>
        </form>

        {/* Routine List */}
        <div className="flex-1 overflow-y-auto p-4">
          {routines.length === 0 ? (
            <p className="py-8 text-center text-xs text-zinc-400 dark:text-zinc-500">
              No scheduled routines yet. Add one above to run Bots
              automatically in the background.
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {routines.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-col gap-2 rounded-xl border border-zinc-200 bg-white p-3 shadow-2xs dark:border-white/10 dark:bg-zinc-900/60"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      {r.name}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          await onRunRoutineNow(r.id)
                          await load()
                        }}
                        className="flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-200"
                        title="Trigger a Bot run right now"
                      >
                        <Play className="h-2.5 w-2.5" />
                        Run
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          await onToggleRoutine(r.id, !r.enabled)
                          await load()
                        }}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                          r.enabled
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : 'bg-zinc-100 text-zinc-500 dark:bg-white/5 dark:text-zinc-400'
                        }`}
                      >
                        {r.enabled ? 'Active' : 'Paused'}
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          await onDeleteRoutine(r.id)
                          await load()
                        }}
                        className="rounded p-1 text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400"
                        title="Delete routine"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <p className="text-xs text-zinc-600 dark:text-zinc-400">
                    {r.goal}
                  </p>

                  <div className="flex items-center justify-between text-[10px] text-zinc-400 dark:text-zinc-500">
                    <span>
                      Every {r.interval_minutes}m ·{' '}
                      {r.runtime.replace('_', ' ')}
                    </span>
                    <span>
                      Next: {new Date(r.next_run_at).toLocaleTimeString()}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
