import React from 'react'
import { Maximize2 } from 'lucide-react'
import type { BotState } from '../types/protocol'

interface HudPillProps {
  bots: BotState[]
  onExpand: (botId?: string) => void
}

export const HudPill: React.FC<HudPillProps> = ({ bots, onExpand }) => {
  const activeCount = bots.filter(
    (b) =>
      b.status === 'thinking' ||
      b.status === 'coding' ||
      b.status === 'inspecting_ui'
  ).length
  const attentionBot = bots.find((b) => b.status === 'needs_input')

  return (
    <div className="titlebar-drag flex h-full w-full items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-white/95 px-4 shadow-lg backdrop-blur-2xl dark:border-white/15 dark:bg-zinc-950/90">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-1">
          {bots.slice(0, 6).map((bot) => (
            <span
              key={bot.id}
              title={`${bot.name}: ${bot.summary}`}
              className={`h-2.5 w-2.5 rounded-full ${
                bot.status === 'needs_input'
                  ? 'bg-amber-500 animate-ping'
                  : bot.status === 'done'
                    ? 'bg-sky-500'
                    : bot.status === 'error'
                      ? 'bg-rose-500'
                      : bot.status === 'queued'
                        ? 'bg-violet-500 animate-pulse'
                        : 'bg-emerald-500 animate-pulse'
              }`}
            />
          ))}
          {bots.length === 0 && (
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-300 dark:bg-zinc-600" />
          )}
        </div>

        <span className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-200">
          {attentionBot
            ? `${attentionBot.name} needs your input`
            : activeCount > 0
              ? `${activeCount} Bot${activeCount > 1 ? 's' : ''} working…`
              : `${bots.length} Bot${bots.length === 1 ? '' : 's'} ready`}
        </span>
      </div>

      <button
        type="button"
        onClick={() => onExpand(attentionBot?.id)}
        className="titlebar-no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-white"
        title="Expand Flock"
      >
        <Maximize2 className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
