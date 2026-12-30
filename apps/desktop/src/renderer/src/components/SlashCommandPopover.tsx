import React, { useMemo } from 'react'
import { Sparkles, Terminal } from 'lucide-react'
import type { SkillConfig } from '../types/protocol'

export interface SlashCommandOption {
  id: string
  category: 'Commands' | 'Skills'
  token: string
  label: string
  detail?: string
  kind: 'compact' | 'skill'
}

interface SlashCommandPopoverProps {
  open: boolean
  query: string
  activeIndex: number
  skills: SkillConfig[]
  includeCompact?: boolean
  onHover: (idx: number) => void
  onSelect: (option: SlashCommandOption) => void
}

export function buildSlashOptions(
  query: string,
  skills: SkillConfig[],
  includeCompact = true
): SlashCommandOption[] {
  const q = query.toLowerCase()
  const all: SlashCommandOption[] = []

  if (includeCompact) {
    all.push({
      id: 'cmd-compact',
      category: 'Commands',
      token: '/compact',
      label: '/compact',
      detail: 'Compress conversation context into a fresh session',
      kind: 'compact'
    })
  }

  for (const sk of skills) {
    if (!sk.enabled) continue
    all.push({
      id: `sk-${sk.id}`,
      category: 'Skills',
      token: `/${sk.name}`,
      label: `/${sk.name}`,
      detail: sk.description,
      kind: 'skill'
    })
  }

  if (!q) return all.slice(0, 14)

  return all
    .filter(
      (o) =>
        o.token.toLowerCase().includes(q) ||
        o.label.toLowerCase().includes(q) ||
        (o.detail && o.detail.toLowerCase().includes(q)) ||
        o.category.toLowerCase().includes(q)
    )
    .slice(0, 14)
}

/**
 * Detects an active `/query` token right before the caret (at start of input or after whitespace).
 * Excludes filesystem paths such as `/usr/bin` because it rejects embedded slashes.
 */
export function extractSlashTrigger(
  value: string,
  caretPos: number
): { start: number; query: string } | null {
  const before = value.slice(0, caretPos)
  const match = before.match(/(?:^|\s)\/([^\s/]*)$/)
  if (!match) return null
  const query = match[1] ?? ''
  const start = caretPos - query.length - 1
  return { start, query }
}

export const SlashCommandPopover: React.FC<SlashCommandPopoverProps> = ({
  open,
  query,
  activeIndex,
  skills,
  includeCompact = true,
  onHover,
  onSelect
}) => {
  const options = useMemo(
    () => buildSlashOptions(query, skills, includeCompact),
    [query, skills, includeCompact]
  )

  if (!open || options.length === 0) return null

  return (
    <div className="flock-pop-in absolute right-0 bottom-full left-0 z-40 mb-1.5 w-full max-w-md overflow-hidden rounded-xl border border-black/[0.08] bg-white shadow-xl dark:border-white/[0.12] dark:bg-[#141417]">
      <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-1.5 text-[10px] font-medium text-neutral-400 dark:border-white/[0.06]">
        <span>Run command or skill with /</span>
        <span>↑↓ · Enter / Tab</span>
      </div>
      <div className="max-h-64 overflow-y-auto p-1">
        {options.map((opt, idx) => {
          const prevCat = idx > 0 ? options[idx - 1].category : null
          const showCat = opt.category !== prevCat
          const active = idx === activeIndex
          return (
            <React.Fragment key={opt.id}>
              {showCat && (
                <div className="px-2 pb-0.5 pt-1.5 text-[9px] font-semibold uppercase tracking-wider text-neutral-400">
                  {opt.category}
                </div>
              )}
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  onSelect(opt)
                }}
                onMouseEnter={() => onHover(idx)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                  active
                    ? 'bg-black/[0.055] text-neutral-950 dark:bg-white/[0.1] dark:text-white'
                    : 'text-neutral-700 hover:bg-black/[0.035] dark:text-neutral-300 dark:hover:bg-white/[0.06]'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0">
                    {opt.kind === 'compact' ? (
                      <Terminal className="h-3.5 w-3.5 text-neutral-500 dark:text-neutral-400" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 text-neutral-700 dark:text-neutral-300" />
                    )}
                  </span>
                  <span className="truncate font-mono text-[11px] font-medium">
                    {opt.label}
                  </span>
                </div>
                {opt.detail && (
                  <span className="max-w-[180px] shrink-0 truncate text-[10px] text-neutral-400">
                    {opt.detail}
                  </span>
                )}
              </button>
            </React.Fragment>
          )
        })}
      </div>
    </div>
  )
}
