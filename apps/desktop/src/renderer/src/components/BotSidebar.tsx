import React, { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Blocks,
  Bot,
  Check,
  Clock,
  Minimize2,
  Moon,
  Plus,
  Radio,
  Search,
  Shield,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import type { BotState, BotStatus } from '../types/protocol'

interface BotSidebarProps {
  bots: BotState[]
  selectedBotId: string | null
  connected: boolean
  theme: 'light' | 'dark'
  onSelectBot: (botId: string) => void
  onNewBot: () => void
  onRemoveBot: (botId: string) => void
  onRespondApproval: (botId: string, approve: boolean) => void
  onOpenPalette: () => void
  onOpenExtensions: () => void
  onOpenRoutines: () => void
  onToggleTheme: () => void
  onEnterHud: () => void
}

const STATUS_DOT: Record<BotStatus, { dot: string; label: string }> = {
  queued: { dot: 'bg-violet-500 animate-pulse', label: 'Queued' },
  idle: { dot: 'bg-zinc-400 dark:bg-zinc-500', label: 'Idle' },
  thinking: { dot: 'bg-emerald-500 animate-pulse', label: 'Thinking' },
  coding: { dot: 'bg-emerald-500 animate-pulse', label: 'Coding' },
  inspecting_ui: { dot: 'bg-indigo-500 animate-pulse', label: 'Inspecting UI' },
  needs_input: { dot: 'bg-amber-500 animate-ping', label: 'Needs Approval' },
  done: { dot: 'bg-sky-500', label: 'Ready' },
  error: { dot: 'bg-rose-500', label: 'Error' }
}

function formatDuration(
  createdAt: string,
  updatedAt: string,
  active: boolean,
  nowMs: number
): string {
  const start = Date.parse(createdAt)
  if (Number.isNaN(start)) return ''
  const end = active ? nowMs : Date.parse(updatedAt) || nowMs
  const secs = Math.max(0, Math.floor((end - start) / 1000))
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  const rem = secs % 60
  if (mins < 60) return `${mins}m ${rem}s`
  const hrs = Math.floor(mins / 60)
  return `${hrs}h ${mins % 60}m`
}

export const BotSidebar: React.FC<BotSidebarProps> = ({
  bots,
  selectedBotId,
  connected,
  theme,
  onSelectBot,
  onNewBot,
  onRemoveBot,
  onRespondApproval,
  onOpenPalette,
  onOpenExtensions,
  onOpenRoutines,
  onToggleTheme,
  onEnterHud
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    const hasActive = bots.some(
      (b) =>
        b.status === 'thinking' ||
        b.status === 'coding' ||
        b.status === 'inspecting_ui'
    )
    if (!hasActive) return
    const t = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [bots])

  return (
    <aside className="flex h-full w-68 shrink-0 flex-col border-r border-zinc-200/90 bg-zinc-50/90 dark:border-white/10 dark:bg-zinc-950">
      {/* Sidebar Header (macOS traffic-light friendly) */}
      <div className="titlebar-drag flex h-12 shrink-0 items-center justify-between border-b border-zinc-200/80 px-3 pl-4 dark:border-white/5">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Flock
          </span>
          <span className="rounded-full border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-zinc-500 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400">
            {bots.length}
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenPalette}
          className="titlebar-no-drag flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
          title="Command Palette (⌘K)"
        >
          <Search className="h-3 w-3" />
          <kbd className="font-sans text-[10px] text-zinc-400">⌘K</kbd>
        </button>
      </div>

      {/* Primary "+ New Bot" CTA */}
      <div className="p-2.5">
        <button
          type="button"
          onClick={onNewBot}
          className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium transition-all ${
            selectedBotId === null
              ? 'border-indigo-300 bg-indigo-50 text-indigo-700 shadow-xs dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-200'
              : 'border-zinc-200 bg-white text-zinc-800 shadow-2xs hover:border-indigo-300 hover:bg-indigo-50/40 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-indigo-500/40'
          }`}
        >
          <span className="flex items-center gap-2">
            <Plus className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
            New Bot
          </span>
          <kbd className="rounded border border-zinc-200/80 bg-zinc-50 px-1 py-0.5 font-sans text-[10px] text-zinc-400 dark:border-white/10 dark:bg-white/5">
            ⌘N
          </kbd>
        </button>
      </div>

      {/* Parallel Bot Roster */}
      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {bots.length === 0 ? (
          <div className="px-3 py-8 text-center">
            <Bot className="mx-auto mb-2 h-6 w-6 text-zinc-300 dark:text-zinc-700" />
            <p className="text-xs text-zinc-400 dark:text-zinc-500">
              No active Bots yet.
              <br />
              Dispatch one in the center canvas.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <div className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
              Active Bots
            </div>
            {bots.map((bot) => {
              const selected = bot.id === selectedBotId
              const status = STATUS_DOT[bot.status]
              const isActive =
                bot.status === 'thinking' ||
                bot.status === 'coding' ||
                bot.status === 'inspecting_ui'
              const elapsed = formatDuration(
                bot.created_at,
                bot.updated_at,
                isActive,
                nowMs
              )
              const hasDiff = (bot.diff_files ?? 0) > 0

              return (
                <div
                  key={bot.id}
                  onClick={() => onSelectBot(bot.id)}
                  className={`group relative flex cursor-pointer flex-col gap-1 rounded-xl border px-2.5 py-2 transition-all ${
                    selected
                      ? 'border-indigo-200 bg-white shadow-xs dark:border-indigo-500/40 dark:bg-zinc-900'
                      : 'border-transparent hover:border-zinc-200/80 hover:bg-white/70 dark:hover:border-white/10 dark:hover:bg-zinc-900/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${status.dot}`}
                        title={status.label}
                      />
                      <span
                        className={`truncate text-xs font-medium ${
                          selected
                            ? 'text-zinc-950 dark:text-white'
                            : 'text-zinc-800 dark:text-zinc-200'
                        }`}
                      >
                        {bot.name}
                      </span>
                      {bot.sandbox_mode === 'strict' && (
                        <span title="Strict OS sandbox">
                          <Shield className="h-3 w-3 shrink-0 text-emerald-500" />
                        </span>
                      )}
                      {bot.rate_limited && (
                        <span
                          title="API Rate Limited (429)"
                          className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 text-[9px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
                        >
                          <AlertTriangle className="h-2.5 w-2.5" />
                          429
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onRemoveBot(bot.id)
                      }}
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-zinc-400 opacity-0 transition-opacity hover:bg-zinc-100 hover:text-rose-500 group-hover:opacity-100 dark:hover:bg-white/10 dark:hover:text-rose-400"
                      title="Dismiss Bot"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  <p className="line-clamp-1 pl-4 text-[11px] text-zinc-500 dark:text-zinc-400">
                    {bot.goal}
                  </p>

                  {/* Compact telemetry & runtime row */}
                  <div className="flex items-center justify-between gap-2 pl-4 text-[10px] text-zinc-400 dark:text-zinc-500">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate uppercase tracking-wide">
                        {bot.runtime.replace('_', ' ')}
                      </span>
                      {bot.depends_on.length > 0 && (
                        <span className="truncate rounded bg-violet-50 px-1 text-[9px] font-medium text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">
                          After{' '}
                          {bots.find((b) => b.id === bot.depends_on[0])?.name ??
                            bot.depends_on[0].slice(0, 6)}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 font-mono">
                      {hasDiff && (
                        <span>
                          <span className="text-emerald-600 dark:text-emerald-400">
                            +{bot.diff_additions ?? 0}
                          </span>
                          <span className="text-rose-600 dark:text-rose-400">
                            /{-(bot.diff_deletions ?? 0)}
                          </span>
                        </span>
                      )}
                      {elapsed && <span>{elapsed}</span>}
                    </div>
                  </div>

                  {/* Inline approval directly in sidebar */}
                  {bot.pending_approval && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="mt-1 flex items-center justify-between gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 dark:border-amber-500/40 dark:bg-amber-500/10"
                    >
                      <span className="truncate text-[10px] font-medium text-amber-900 dark:text-amber-200">
                        {bot.pending_approval.prompt}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onRespondApproval(bot.id, true)}
                          className="flex h-5 items-center rounded bg-emerald-600 px-1.5 text-[10px] font-medium text-white hover:bg-emerald-500"
                          title="Allow"
                        >
                          <Check className="h-2.5 w-2.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRespondApproval(bot.id, false)}
                          className="flex h-5 items-center rounded border border-zinc-200 bg-white px-1.5 text-[10px] text-zinc-600 hover:text-rose-600 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                          title="Deny"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Sidebar Footer: MCP & Skills, Routines, Theme, HUD, Daemon status */}
      <div className="flex shrink-0 flex-col gap-2 border-t border-zinc-200/80 p-2.5 dark:border-white/10">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onOpenExtensions}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-[11px] font-medium text-zinc-700 hover:border-indigo-300 hover:text-indigo-700 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
            title="Configure MCP Servers & Skills"
          >
            <Blocks className="h-3.5 w-3.5 text-indigo-500" />
            MCP &amp; Skills
          </button>

          <button
            type="button"
            onClick={onOpenRoutines}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
            title="Scheduled Bot Routines"
          >
            <Clock className="h-3.5 w-3.5" />
            Routines
          </button>
        </div>

        <div className="flex items-center justify-between gap-1.5">
          <span className="flex min-w-0 items-center gap-1.5 text-[10px] text-zinc-500 dark:text-zinc-400">
            <Radio
              className={`h-3 w-3 shrink-0 ${
                connected
                  ? 'text-emerald-500 dark:text-emerald-400'
                  : 'text-rose-500 dark:text-rose-400'
              }`}
            />
            <span className="truncate">
              {connected ? 'Rust Core Connected' : 'Daemon Offline'}
            </span>
          </span>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onToggleTheme}
              className="flex h-6 w-6 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
              title={
                theme === 'light'
                  ? 'Switch to dark mode'
                  : 'Switch to light mode'
              }
            >
              {theme === 'light' ? (
                <Moon className="h-3 w-3" />
              ) : (
                <Sun className="h-3 w-3" />
              )}
            </button>

            <button
              type="button"
              onClick={onEnterHud}
              className="flex h-6 items-center gap-1 rounded-md border border-zinc-200 bg-white px-1.5 text-[10px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
              title="Floating HUD Pill mode"
            >
              <Minimize2 className="h-2.5 w-2.5" />
              HUD
            </button>
          </div>
        </div>
      </div>
    </aside>
  )
}
