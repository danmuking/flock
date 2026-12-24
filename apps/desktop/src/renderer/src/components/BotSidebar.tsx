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
  Settings,
  Shield,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import type { BotState, BotStatus } from '../types/protocol'

interface BotSidebarProps {
  bots: BotState[]
  selectedBotId: string | null
  settingsOpen: boolean
  connected: boolean
  theme: 'light' | 'dark'
  onSelectBot: (botId: string) => void
  onNewBot: () => void
  onRemoveBot: (botId: string) => void
  onRespondApproval: (botId: string, approve: boolean) => void
  onOpenPalette: () => void
  onOpenExtensions: () => void
  onOpenRoutines: () => void
  onOpenSettings: () => void
  onToggleTheme: () => void
  onEnterHud: () => void
}

const STATUS_DOT: Record<BotStatus, { dot: string; label: string }> = {
  queued: { dot: 'bg-neutral-400 animate-pulse', label: 'Queued' },
  idle: { dot: 'bg-neutral-300 dark:bg-neutral-600', label: 'Idle' },
  thinking: { dot: 'bg-emerald-500 animate-pulse', label: 'Thinking' },
  coding: { dot: 'bg-emerald-500 animate-pulse', label: 'Coding' },
  inspecting_ui: { dot: 'bg-emerald-500 animate-pulse', label: 'Inspecting UI' },
  needs_input: { dot: 'bg-amber-500 animate-ping', label: 'Needs Approval' },
  done: { dot: 'bg-neutral-900 dark:bg-neutral-200', label: 'Ready' },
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
  settingsOpen,
  connected,
  theme,
  onSelectBot,
  onNewBot,
  onRemoveBot,
  onRespondApproval,
  onOpenPalette,
  onOpenExtensions,
  onOpenRoutines,
  onOpenSettings,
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
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-black/[0.06] bg-[#FAFAFA] dark:border-white/[0.06] dark:bg-[#0F0F12]">
      {/* Sidebar Header */}
      <div className="titlebar-drag flex h-12 shrink-0 items-center justify-between px-3.5">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-neutral-900 dark:bg-neutral-100" />
          <span className="text-[13px] font-semibold tracking-tight text-neutral-950 dark:text-neutral-100">
            Flock
          </span>
          <span className="text-[11px] font-mono text-neutral-400 dark:text-neutral-500">
            {bots.length}
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenPalette}
          className="titlebar-no-drag flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
          title="Command Palette (⌘K)"
        >
          <Search className="h-3 w-3" />
          <kbd className="font-sans text-[10px]">⌘K</kbd>
        </button>
      </div>

      {/* Quiet "+ New Bot" CTA */}
      <div className="px-2.5 pb-2">
        <button
          type="button"
          onClick={onNewBot}
          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
            selectedBotId === null && !settingsOpen
              ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
              : 'text-neutral-600 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
          }`}
        >
          <span className="flex items-center gap-2">
            <Plus className="h-3.5 w-3.5" />
            New Bot
          </span>
          <kbd
            className={`font-sans text-[10px] ${
              selectedBotId === null && !settingsOpen
                ? 'text-white/60 dark:text-neutral-950/60'
                : 'text-neutral-400 dark:text-neutral-500'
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
            <Bot className="mx-auto mb-2 h-4 w-4 text-neutral-300 dark:text-neutral-700" />
            <p className="text-xs text-neutral-400 dark:text-neutral-500">
              No active Bots yet.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            <div className="px-2.5 pb-1 pt-1 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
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
                  className={`group relative flex cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 transition-colors ${
                    selected
                      ? 'bg-black/[0.055] dark:bg-white/[0.075]'
                      : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`}
                        title={status.label}
                      />
                      <span
                        className={`truncate text-xs ${
                          selected
                            ? 'font-medium text-neutral-950 dark:text-neutral-50'
                            : 'text-neutral-700 dark:text-neutral-300'
                        }`}
                      >
                        {bot.name}
                      </span>
                      {bot.sandbox_mode === 'strict' && (
                        <span title="Strict OS sandbox">
                          <Shield className="h-3 w-3 shrink-0 text-neutral-400 dark:text-neutral-500" />
                        </span>
                      )}
                      {bot.rate_limited && (
                        <span
                          title="API Rate Limited (429)"
                          className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 text-[9px] font-medium text-amber-700 dark:text-amber-300"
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
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-neutral-400 opacity-0 transition-opacity hover:bg-black/[0.06] hover:text-rose-500 group-hover:opacity-100 dark:hover:bg-white/[0.08] dark:hover:text-rose-400"
                      title="Dismiss Bot"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  <p className="line-clamp-1 pl-3.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                    {bot.goal}
                  </p>

                  {/* Compact telemetry & runtime row */}
                  <div className="flex items-center justify-between gap-2 pl-3.5 text-[10px] text-neutral-400 dark:text-neutral-500">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate uppercase tracking-wide">
                        {bot.runtime.replace('_', ' ')}
                      </span>
                      {bot.depends_on.length > 0 && (
                        <span className="truncate rounded bg-black/[0.05] px-1 text-[9px] font-medium text-neutral-600 dark:bg-white/[0.08] dark:text-neutral-300">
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
                          className="flex h-5 items-center rounded bg-neutral-950 px-1.5 text-[10px] font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950"
                          title="Allow"
                        >
                          <Check className="h-2.5 w-2.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRespondApproval(bot.id, false)}
                          className="flex h-5 items-center rounded border border-slate-200 bg-white px-1.5 text-[10px] text-slate-600 hover:text-rose-600 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300"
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

      {/* Sidebar Footer: Ghost MCP & Skills, Routines, Settings, Theme, HUD */}
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-black/[0.06] p-2.5 dark:border-white/[0.06]">
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            onClick={onOpenExtensions}
            className="flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
            title="Configure MCP Servers & Skills"
          >
            <Blocks className="h-3.5 w-3.5 opacity-70" />
            MCP &amp; Skills
          </button>

          <button
            type="button"
            onClick={onOpenRoutines}
            className="flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
            title="Scheduled Bot Routines"
          >
            <Clock className="h-3.5 w-3.5 opacity-70" />
            Routines
          </button>
        </div>

        <div className="flex items-center justify-between gap-1.5 px-1 pt-0.5">
          <span className="flex min-w-0 items-center gap-1.5 text-[10px] text-neutral-500 dark:text-neutral-400">
            <Radio
              className={`h-3 w-3 shrink-0 ${
                connected
                  ? 'text-emerald-500 dark:text-emerald-400'
                  : 'text-rose-500 dark:text-rose-400'
              }`}
            />
            <span className="truncate">
              {connected ? 'Connected' : 'Offline'}
            </span>
          </span>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={onOpenSettings}
              className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                settingsOpen
                  ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
                  : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
              }`}
              title="Settings (⌘,)"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              title={
                theme === 'light'
                  ? 'Switch to Stealth Dark'
                  : 'Switch to Geist Light'
              }
            >
              {theme === 'light' ? (
                <Moon className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={onEnterHud}
              className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[10px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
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
