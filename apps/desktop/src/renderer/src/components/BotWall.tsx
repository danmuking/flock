import React, { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import {
  AlertTriangle,
  Bot,
  Check,
  Clock,
  Eye,
  Globe,
  Shield,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import type { BotState, BotStatus } from '../types/protocol'

interface BotWallProps {
  bots: BotState[]
  viewportFrames: Record<string, string>
  onSelect: (botId: string) => void
  onRemove: (botId: string) => void
  onRespondApproval: (botId: string, approve: boolean) => void
}

const STATUS_META: Record<
  BotStatus,
  { label: string; dot: string; ring: string }
> = {
  queued: {
    label: 'Queued',
    dot: 'bg-violet-500 animate-pulse',
    ring: 'border-violet-300 dark:border-violet-500/35'
  },
  idle: {
    label: 'Idle',
    dot: 'bg-zinc-400 dark:bg-zinc-500',
    ring: 'border-zinc-200/90 dark:border-white/10'
  },
  thinking: {
    label: 'Thinking',
    dot: 'bg-emerald-500 animate-pulse',
    ring: 'border-emerald-300 dark:border-emerald-500/35'
  },
  coding: {
    label: 'Coding',
    dot: 'bg-emerald-500 animate-pulse',
    ring: 'border-emerald-300 dark:border-emerald-500/40'
  },
  inspecting_ui: {
    label: 'Inspecting UI',
    dot: 'bg-indigo-500 animate-pulse',
    ring: 'border-indigo-300 shadow-[0_6px_24px_rgba(99,102,241,0.10)] dark:border-indigo-500/50 dark:shadow-[0_0_24px_rgba(99,102,241,0.14)]'
  },
  needs_input: {
    label: 'Needs Approval',
    dot: 'bg-amber-500 animate-ping',
    ring: 'border-amber-300 shadow-[0_6px_24px_rgba(245,158,11,0.12)] dark:border-amber-400/60'
  },
  done: {
    label: 'Ready',
    dot: 'bg-sky-500',
    ring: 'border-sky-300/80 dark:border-sky-400/30'
  },
  error: {
    label: 'Error',
    dot: 'bg-rose-500',
    ring: 'border-rose-300 dark:border-rose-500/40'
  }
}

function formatDuration(createdAt: string, updatedAt: string, active: boolean, nowMs: number): string {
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

export const BotWall: React.FC<BotWallProps> = ({
  bots,
  viewportFrames,
  onSelect,
  onRemove,
  onRespondApproval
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

  if (bots.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-white/10 dark:bg-zinc-900/80 dark:shadow-xl">
          <Sparkles className="h-6 w-6 text-indigo-500 dark:text-indigo-400" />
        </div>
        <h2 className="text-lg font-medium tracking-tight text-zinc-900 dark:text-zinc-100">
          Your Flock is ready
        </h2>
        <p className="mt-1.5 max-w-md text-sm text-zinc-500 dark:text-zinc-400">
          Dispatch one or more Bots below. Each Bot runs in an invisible
          isolated workspace with its own headless Chromium viewport you can
          draw on at any time.
        </p>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto px-6 pb-28 pt-5">
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {bots.map((bot) => {
          const meta = STATUS_META[bot.status]
          const frameSrc = viewportFrames[bot.id]
          const hasLiveUrl =
            bot.preview_url &&
            bot.preview_url !== 'about:blank' &&
            /^https?:\/\//i.test(bot.preview_url)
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
          const hasDiffStats = (bot.diff_files ?? 0) > 0

          return (
            <motion.div
              key={bot.id}
              layoutId={`bot-card-${bot.id}`}
              onClick={() => onSelect(bot.id)}
              className={`group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border bg-white shadow-xs transition-all hover:shadow-md dark:bg-zinc-900/70 dark:shadow-none dark:hover:bg-zinc-900/90 ${meta.ring}`}
            >
              {/* Live visual thumbnail viewport */}
              <div className="relative h-44 w-full overflow-hidden border-b border-zinc-100 bg-zinc-100/80 dark:border-white/5 dark:bg-zinc-950">
                {frameSrc ? (
                  <img
                    src={frameSrc}
                    alt={`${bot.name} live viewport`}
                    className="h-full w-full object-cover object-top"
                  />
                ) : hasLiveUrl ? (
                  <iframe
                    src={bot.preview_url}
                    title={bot.name}
                    className="pointer-events-none h-[200%] w-[200%] origin-top-left scale-50 border-0 bg-white"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-400 dark:text-zinc-600">
                    <Globe className="h-7 w-7 opacity-40" />
                    <span className="text-xs">
                      Click to attach a live preview URL
                    </span>
                  </div>
                )}

                {/* Status pill overlay */}
                <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full border border-zinc-200/90 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-zinc-800 shadow-xs backdrop-blur-md dark:border-white/10 dark:bg-zinc-950/80 dark:text-zinc-200">
                  <span className={`h-2 w-2 rounded-full ${meta.dot}`} />
                  {meta.label}
                  {bot.cdp_connected && (
                    <span className="ml-1 rounded bg-indigo-50 px-1 text-[9px] font-semibold text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300">
                      CDP
                    </span>
                  )}
                  {bot.rate_limited && (
                    <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 text-[9px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                      <AlertTriangle className="h-2.5 w-2.5" />
                      429
                    </span>
                  )}
                </div>

                {/* Quick delete on hover */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRemove(bot.id)
                  }}
                  className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200 bg-white/90 text-zinc-500 opacity-0 shadow-xs backdrop-blur-md transition-opacity hover:text-rose-500 group-hover:opacity-100 dark:border-white/10 dark:bg-zinc-950/80 dark:text-zinc-400 dark:hover:text-rose-400"
                  title="Dismiss Bot"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Compact Bot summary footer */}
              <div className="flex flex-col gap-1.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Bot className="h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-400" />
                    <span className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {bot.name}
                    </span>
                    {bot.sandbox_mode === 'strict' && (
                      <span
                        title="OS-level strict sandbox active"
                        className="inline-flex shrink-0"
                      >
                        <Shield className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 rounded-md border border-zinc-200 bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-600 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400">
                    {bot.runtime.replace('_', ' ')}
                  </span>
                </div>

                <p className="line-clamp-1 text-xs text-zinc-600 dark:text-zinc-400">
                  {bot.summary}
                </p>

                {(bot.parent_bot_id || bot.depends_on.length > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    {bot.parent_bot_id && (
                      <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300">
                        ↳ Worker of{' '}
                        {bots.find((b) => b.id === bot.parent_bot_id)?.name ??
                          bot.parent_bot_id.slice(0, 6)}
                      </span>
                    )}
                    {bot.depends_on.length > 0 && (
                      <span className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 font-medium text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300">
                        After{' '}
                        {bot.depends_on
                          .map(
                            (id) =>
                              bots.find((b) => b.id === id)?.name ??
                              id.slice(0, 6)
                          )
                          .join(', ')}
                      </span>
                    )}
                  </div>
                )}

                {/* Inline one-click approval bar */}
                {bot.pending_approval ? (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="mt-1.5 flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-2.5 py-1.5 dark:border-amber-400/30 dark:bg-amber-500/10"
                  >
                    <span className="truncate text-[11px] font-medium text-amber-800 dark:text-amber-200">
                      {bot.pending_approval.prompt}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onRespondApproval(bot.id, true)}
                        className="flex h-6 items-center gap-1 rounded-md bg-emerald-600 px-2 text-[11px] font-medium text-white hover:bg-emerald-500"
                      >
                        <Check className="h-3 w-3" />
                        Allow
                      </button>
                      <button
                        type="button"
                        onClick={() => onRespondApproval(bot.id, false)}
                        className="flex h-6 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 text-[11px] text-zinc-600 hover:text-rose-600 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:text-rose-300"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-zinc-500">
                    <span className="truncate">{bot.goal}</span>
                    <div className="flex shrink-0 items-center gap-2">
                      {hasDiffStats && (
                        <span
                          className="font-mono text-[10px]"
                          title={`${bot.diff_files} changed file(s)`}
                        >
                          <span className="text-emerald-600 dark:text-emerald-400">
                            +{bot.diff_additions ?? 0}
                          </span>{' '}
                          <span className="text-rose-600 dark:text-rose-400">
                            -{bot.diff_deletions ?? 0}
                          </span>
                        </span>
                      )}
                      {elapsed && (
                        <span className="inline-flex items-center gap-0.5 font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                          <Clock className="h-2.5 w-2.5" />
                          {elapsed}
                        </span>
                      )}
                      {bot.annotations.length > 0 && (
                        <span className="flex items-center gap-1 font-medium text-indigo-600 dark:text-indigo-400">
                          <Eye className="h-3 w-3" />
                          {bot.annotations.length}
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          )
        })}
      </div>
    </div>
  )
}
