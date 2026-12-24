import React, { useMemo } from 'react'
import {
  AlertCircle,
  Bot,
  FileCode2,
  GitCompare,
  Sparkles
} from 'lucide-react'
import type { BotState, SkillConfig } from '../types/protocol'

export interface MentionOption {
  id: string
  category: 'Context' | 'Skills' | 'Files' | 'Bots'
  token: string
  label: string
  detail?: string
}

interface MentionPopoverProps {
  open: boolean
  query: string
  activeIndex: number
  files: string[]
  skills: SkillConfig[]
  bots: BotState[]
  includeContextMentions?: boolean
  onHover: (idx: number) => void
  onSelect: (token: string) => void
}

export function buildMentionOptions(
  query: string,
  files: string[],
  skills: SkillConfig[],
  bots: BotState[],
  includeContextMentions = true
): MentionOption[] {
  const q = query.toLowerCase()
  const all: MentionOption[] = []

  if (includeContextMentions) {
    all.push(
      {
        id: 'ctx-diff',
        category: 'Context',
        token: '@diff',
        label: '@diff',
        detail: 'Attach current branch Git diff'
      },
      {
        id: 'ctx-errors',
        category: 'Context',
        token: '@errors',
        label: '@errors',
        detail: 'Attach live browser console errors'
      }
    )
  }

  for (const sk of skills) {
    if (!sk.enabled) continue
    all.push({
      id: `sk-${sk.id}`,
      category: 'Skills',
      token: `@skill:${sk.name}`,
      label: `@skill:${sk.name}`,
      detail: sk.description
    })
  }

  for (const b of bots) {
    all.push({
      id: `bot-${b.id}`,
      category: 'Bots',
      token: `@bot:${b.name}`,
      label: `@bot:${b.name}`,
      detail: b.goal
    })
  }

  for (const f of files.slice(0, 120)) {
    all.push({
      id: `file-${f}`,
      category: 'Files',
      token: `@file:${f}`,
      label: f,
      detail: 'File'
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

/** Detects an active `@query` right before the caret. */
export function extractMentionTrigger(
  value: string,
  caretPos: number
): { start: number; query: string } | null {
  const before = value.slice(0, caretPos)
  const match = before.match(/(?:^|\s)@([^\s]*)$/)
  if (!match) return null
  const query = match[1] ?? ''
  const start = caretPos - query.length - 1
  return { start, query }
}

export const MentionPopover: React.FC<MentionPopoverProps> = ({
  open,
  query,
  activeIndex,
  files,
  skills,
  bots,
  includeContextMentions = true,
  onHover,
  onSelect
}) => {
  const options = useMemo(
    () =>
      buildMentionOptions(query, files, skills, bots, includeContextMentions),
    [query, files, skills, bots, includeContextMentions]
  )

  if (!open || options.length === 0) return null

  const iconFor = (cat: MentionOption['category'], id: string) => {
    if (cat === 'Skills')
      return <Sparkles className="h-3.5 w-3.5 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
    if (cat === 'Bots')
      return <Bot className="h-3.5 w-3.5 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
    if (cat === 'Files')
      return <FileCode2 className="h-3.5 w-3.5 text-slate-500" />
    if (id === 'ctx-errors')
      return <AlertCircle className="h-3.5 w-3.5 text-rose-500" />
    return <GitCompare className="h-3.5 w-3.5 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
  }

  return (
    <div className="absolute bottom-full left-0 z-40 mb-2 w-full max-w-md overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl dark:border-white/15 dark:bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-100 px-3 py-1.5 text-[10px] font-medium text-slate-400 dark:border-white/5">
        <span>Attach context with @</span>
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
                <div className="px-2 pb-0.5 pt-1.5 text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                  {opt.category}
                </div>
              )}
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  onSelect(opt.token)
                }}
                onMouseEnter={() => onHover(idx)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                  active
                    ? 'bg-black/[0.045] text-blue-900 dark:bg-white/[0.1] dark:text-blue-100'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0">
                    {iconFor(opt.category, opt.id)}
                  </span>
                  <span className="truncate font-mono text-[11px] font-medium">
                    {opt.label}
                  </span>
                </div>
                {opt.detail && (
                  <span
                    className={`max-w-[160px] shrink-0 truncate text-[10px] ${
                      active ? 'text-neutral-800 dark:text-neutral-200/80 dark:text-neutral-200/80' : 'text-slate-400'
                    }`}
                  >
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
