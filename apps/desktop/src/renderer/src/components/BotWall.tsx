import React from 'react'
import { motion } from 'framer-motion'
import { Bot, Eye, Globe, Sparkles, Trash2 } from 'lucide-react'
import type { BotState, BotStatus } from '../types/protocol'

interface BotWallProps {
  bots: BotState[]
  onSelect: (botId: string) => void
  onRemove: (botId: string) => void
}

const STATUS_META: Record<
  BotStatus,
  { label: string; dot: string; ring: string }
> = {
  idle: {
    label: 'Idle',
    dot: 'bg-zinc-500',
    ring: 'border-white/10'
  },
  thinking: {
    label: 'Thinking',
    dot: 'bg-emerald-400 animate-pulse',
    ring: 'border-emerald-500/35'
  },
  coding: {
    label: 'Coding',
    dot: 'bg-emerald-400 animate-pulse',
    ring: 'border-emerald-500/40'
  },
  inspecting_ui: {
    label: 'Inspecting UI',
    dot: 'bg-indigo-400 animate-pulse',
    ring: 'border-indigo-500/50 shadow-[0_0_24px_rgba(99,102,241,0.14)]'
  },
  needs_input: {
    label: 'Needs Input',
    dot: 'bg-amber-400 animate-ping',
    ring: 'border-amber-400/50'
  },
  done: {
    label: 'Ready',
    dot: 'bg-sky-400',
    ring: 'border-sky-400/30'
  },
  error: {
    label: 'Error',
    dot: 'bg-rose-500',
    ring: 'border-rose-500/40'
  }
}

export const BotWall: React.FC<BotWallProps> = ({
  bots,
  onSelect,
  onRemove
}) => {
  if (bots.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-zinc-900/80 shadow-xl">
          <Sparkles className="h-6 w-6 text-indigo-400" />
        </div>
        <h2 className="text-lg font-medium tracking-tight text-zinc-100">
          Your Flock is ready
        </h2>
        <p className="mt-1.5 max-w-md text-sm text-zinc-400">
          Dispatch one or more Bots below. Each Bot runs in an invisible isolated
          workspace with its own live browser viewport you can draw on at any
          time.
        </p>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto px-6 pb-28 pt-4">
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {bots.map((bot) => {
          const meta = STATUS_META[bot.status]
          const hasLiveUrl =
            bot.preview_url &&
            bot.preview_url !== 'about:blank' &&
            /^https?:\/\//i.test(bot.preview_url)

          return (
            <motion.div
              key={bot.id}
              layoutId={`bot-card-${bot.id}`}
              onClick={() => onSelect(bot.id)}
              className={`group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border bg-zinc-900/70 backdrop-blur-md transition-colors hover:bg-zinc-900/90 ${meta.ring}`}
            >
              {/* Live visual thumbnail viewport */}
              <div className="relative h-44 w-full overflow-hidden border-b border-white/5 bg-zinc-950">
                {hasLiveUrl ? (
                  <iframe
                    src={bot.preview_url}
                    title={bot.name}
                    className="pointer-events-none h-[200%] w-[200%] origin-top-left scale-50 border-0 bg-white"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-600">
                    <Globe className="h-7 w-7 opacity-40" />
                    <span className="text-xs">
                      Click to attach a live preview URL
                    </span>
                  </div>
                )}

                {/* Subtle status pill overlay */}
                <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full border border-white/10 bg-zinc-950/80 px-2.5 py-1 text-[11px] font-medium text-zinc-200 backdrop-blur-md">
                  <span className={`h-2 w-2 rounded-full ${meta.dot}`} />
                  {meta.label}
                </div>

                {/* Quick delete on hover */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRemove(bot.id)
                  }}
                  className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-zinc-950/80 text-zinc-400 opacity-0 backdrop-blur-md transition-opacity hover:text-rose-400 group-hover:opacity-100"
                  title="Dismiss Bot"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Compact Bot summary footer */}
              <div className="flex flex-col gap-1.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Bot className="h-4 w-4 shrink-0 text-indigo-400" />
                    <span className="truncate text-sm font-medium text-zinc-100">
                      {bot.name}
                    </span>
                  </div>
                  <span className="shrink-0 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-zinc-400">
                    {bot.runtime.replace('_', ' ')}
                  </span>
                </div>

                <p className="line-clamp-1 text-xs text-zinc-400">
                  {bot.summary}
                </p>

                <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-500">
                  <span className="truncate">{bot.goal}</span>
                  {bot.annotations.length > 0 && (
                    <span className="ml-2 flex shrink-0 items-center gap-1 text-indigo-400">
                      <Eye className="h-3 w-3" />
                      {bot.annotations.length}
                    </span>
                  )}
                </div>
              </div>
            </motion.div>
          )
        })}
      </div>
    </div>
  )
}
