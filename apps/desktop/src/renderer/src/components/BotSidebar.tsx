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
  queued: { dot: 'bg-zinc-400 animate-pulse', label: 'Queued' },
  idle: { dot: 'bg-zinc-300 dark:bg-zinc-600', label: 'Idle' },
  thinking: { dot: 'bg-emerald-500 animate-pulse', label: 'Thinking' },
  coding: { dot: 'bg-emerald-500 animate-pulse', label: 'Coding' },
  inspecting_ui: { dot: 'bg-emerald-500 animate-pulse', label: 'Inspecting UI' },
  needs_input: { dot: 'bg-amber-500 animate-ping', label: 'Needs Approval' },
  done: { dot: 'bg-zinc-900 dark:bg-zinc-200', label: 'Ready' },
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
    <aside className="flex h-full w-68 shrink-0 flex-col border-r border-zinc-200/80 bg-[#F8F8F9] dark:border-white/8 dark:bg-[#0D0D10]">
      {/* Sidebar Header */}
      <div className="titlebar-drag flex h-12 shrink-0 items-center justify-between border-b border-zinc-200/70 px-3.5 dark:border-white/8">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Flock
          </span>
          <span className="rounded-md bg-zinc-200/70 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-white/8 dark:text-zinc-400">
            {bots.length}
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenPalette}
          className="titlebar-no-drag flex items-center gap-1 rounded-lg border border-zinc-200/90 bg-white px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:border-zinc-300 hover:text-zinc-900 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400 dark:hover:text-zinc-100"
          title="Command Palette (⌘K)"
        >
          <Search className="h-3 w-3" />
          <kbd className="font-sans text-[10px]">⌘K</kbd>
        </button>
      </div>

      {/* Primary "+ New Bot" CTA */}
      <div className="p-2.5">
        <button
          type="button"
          onClick={onNewBot}
          className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium transition-all ${
            selectedBotId === null
              ? 'border-zinc-900 bg-zinc-900 text-white shadow-xs dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
              : 'border-zinc-200/90 bg-white text-zinc-800 shadow-2xs hover:border-zinc-300 hover:bg-zinc-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-white/10'
          }`}
        >
          <span className="flex items-center gap-2">
            <Plus className="h-3.5 w-3.5" />
            New Bot
          </span>
          <kbd
            className={`rounded px-1 py-0.5 font-sans text-[10px] ${
              selectedBotId === null
                ? 'bg-white/15 text-zinc-200 dark:bg-black/10 dark:text-zinc-600'
                : 'bg-zinc-100 text-zinc-400 dark:bg-white/5'
            }`}
          >
            ⌘N
          </kbd>
        </button>
      </div>

      {/* Parallel Bot Roster */}
      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {bots.length === 0 ? (
          <div className="px-3 py-10 text-center">
            <Bot className="mx-auto mb-2 h-5 w-5 text-zinc-300 dark:text-zinc-700" />
            <p className="text-xs text-zinc-400 dark:text-zinc-500">
              No active Bots yet.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <div className="px-2 pb-1 pt-1 text-[10px] font-medium uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
              Bots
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
                      ? 'border-zinc-300/90 bg-white shadow-2xs dark:border-white/15 dark:bg-zinc-900'
                      : 'border-transparent hover:bg-zinc-200/45 dark:hover:bg-white/5'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`}
                        title={status.label}
                      />
                      <span
                        className={`truncate text-xs font-medium ${
                          selected
                            ? 'text-zinc-950 dark:text-white'
                            : 'text-zinc-700 dark:text-zinc-300'
                        }`}
                      >
                        {bot.name}
                      </span>
                      {bot.sandbox_mode === 'strict' && (
                        <span title="Strict OS sandbox">
                          <Shield className="h-3 w-3 shrink-0 text-zinc-400" />
                        </span>
                      )}
                      {bot.rate_limited && (
                        <span
                          title="API Rate Limited (429)"
                          className="inline-flex items-center gap-0.5 rounded bg-amber-100/90 px-1 text-[9px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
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
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-zinc-400 opacity-0 transition-opacity hover:bg-zinc-100 hover:text-zinc-800 group-hover:opacity-100 dark:hover:bg-white/10 dark:hover:text-zinc-200"
                      title="Dismiss Bot"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  <p className="line-clamp-1 pl-3.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    {bot.goal}
                  </p>

                  {/* Compact telemetry & runtime row */}
                  <div className="flex items-center justify-between gap-2 pl-3.5 text-[10px] text-zinc-400 dark:text-zinc-500">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate uppercase tracking-wide">
                        {bot.runtime.replace('_', ' ')}
                      </span>
                      {bot.depends_on.length > 0 && (
                        <span className="truncate rounded bg-zinc-200/70 px-1 text-[9px] font-medium text-zinc-600 dark:bg-white/8 dark:text-zinc-400">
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
                      className="mt-1 flex items-center justify-between gap-1.5 rounded-lg border border-amber-300/80 bg-amber-50/80 px-2 py-1 dark:border-amber-500/30 dark:bg-amber-500/10"
                    >
                      <span className="truncate text-[10px] font-medium text-amber-900 dark:text-amber-200">
                        {bot.pending_approval.prompt}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onRespondApproval(bot.id, true)}
                          className="flex h-5 items-center rounded bg-zinc-900 px-1.5 text-[10px] font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-950"
                          title="Allow"
                        >
                          <Check className="h-2.5 w-2.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRespondApproval(bot.id, false)}
                          className="flex h-5 items-center rounded border border-zinc-200 bg-white px-1.5 text-[10px] text-zinc-600 hover:text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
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
      <div className="flex shrink-0 flex-col gap-2 border-t border-zinc-200/70 p-2.5 dark:border-white/8">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onOpenExtensions}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200/90 bg-white px-2 py-1.5 text-[11px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:text-zinc-950 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
            title="Configure MCP Servers & Skills"
          >
            <Blocks className="h-3.5 w-3.5 text-zinc-500" />
            MCP &amp; Skills
          </button>

          <button
            type="button"
            onClick={onOpenRoutines}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200/90 bg-white px-2 py-1.5 text-[11px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:text-zinc-950 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
            title="Scheduled Bot Routines"
          >
            <Clock className="h-3.5 w-3.5 text-zinc-500" />
            Routines
          </button>
        </div>

        <div className="flex items-center justify-between gap-1.5 px-0.5">
          <span className="flex min-w-0 items-center gap-1.5 text-[10px] text-zinc-500 dark:text-zinc-400">
            <Radio
              className={`h-3 w-3 shrink-0 ${
                connected
                  ? 'text-emerald-500 dark:text-emerald-400'
                  : 'text-rose-500 dark:text-rose-400'
              }`}
            />
            <span className="truncate">
              {connected ? 'Core Connected' : 'Daemon Offline'}
            </span>
          </span>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onToggleTheme}
              className="flex h-6 w-6 items-center justify-center rounded-md border border-zinc-200/90 bg-white text-zinc-500 hover:text-zinc-900 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400 dark:hover:text-zinc-100"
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
              className="flex h-6 items-center gap-1 rounded-md border border-zinc-200/90 bg-white px-1.5 text-[10px] font-medium text-zinc-600 hover:text-zinc-900 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400 dark:hover:text-zinc-100"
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
