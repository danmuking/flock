import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Blocks,
  Bot,
  Check,
  Clock,
  ExternalLink,
  GitPullRequest,
  Minimize2,
  Moon,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Square,
  Sun,
  X
} from 'lucide-react'
import type { BotState } from '../types/protocol'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  bots: BotState[]
  focusedBot: BotState | null
  theme: 'light' | 'dark'
  onSelectBot: (botId: string) => void
  onGoToWall: () => void
  onFocusNewBot: () => void
  onOpenExtensions: () => void
  onOpenRoutines: () => void
  onOpenSettings: () => void
  onToggleTheme: () => void
  onEnterHud: () => void
  onRespondApproval: (botId: string, approve: boolean) => void
  onOpenInEditor: (botId: string) => void
  onVerifyBot: (botId: string) => void
  onCreatePr: (botId: string) => void
  onStopBot: (botId: string) => void
}

interface PaletteItem {
  id: string
  group: string
  label: string
  hint?: string
  icon: React.ReactNode
  run: () => void
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  bots,
  focusedBot,
  theme,
  onSelectBot,
  onFocusNewBot,
  onOpenExtensions,
  onOpenRoutines,
  onOpenSettings,
  onToggleTheme,
  onEnterHud,
  onRespondApproval,
  onOpenInEditor,
  onVerifyBot,
  onCreatePr,
  onStopBot
}) => {
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIdx(0)
      window.setTimeout(() => inputRef.current?.focus(), 10)
    }
  }, [open])

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = []

    // Pending approvals at the very top for instant keyboard approval
    for (const bot of bots) {
      if (bot.pending_approval) {
        list.push({
          id: `approve-${bot.id}`,
          group: 'Approvals',
          label: `Allow: ${bot.name} — ${bot.pending_approval.prompt}`,
          hint: 'Approve [y]',
          icon: <Check className="h-3.5 w-3.5 text-emerald-500" />,
          run: () => onRespondApproval(bot.id, true)
        })
        list.push({
          id: `deny-${bot.id}`,
          group: 'Approvals',
          label: `Deny: ${bot.name} — ${bot.pending_approval.prompt}`,
          hint: 'Deny [n]',
          icon: <X className="h-3.5 w-3.5 text-rose-500" />,
          run: () => onRespondApproval(bot.id, false)
        })
      }
    }

    // Focused Bot quick actions
    if (focusedBot) {
      list.push(
        {
          id: 'focused-open-ide',
          group: `Current Bot (${focusedBot.name})`,
          label: 'Open Workspace in External IDE (Cursor / VS Code / Zed)',
          hint: 'IDE',
          icon: <ExternalLink className="h-3.5 w-3.5 opacity-70" />,
          run: () => onOpenInEditor(focusedBot.id)
        },
        {
          id: 'focused-verify',
          group: `Current Bot (${focusedBot.name})`,
          label: 'Run .flock.json Verify Hooks (auto-heal on fail)',
          hint: 'Verify',
          icon: <ShieldCheck className="h-3.5 w-3.5 opacity-70" />,
          run: () => onVerifyBot(focusedBot.id)
        },
        {
          id: 'focused-pr',
          group: `Current Bot (${focusedBot.name})`,
          label: 'Push Branch & Create GitHub Pull Request',
          hint: 'gh pr',
          icon: <GitPullRequest className="h-3.5 w-3.5 opacity-70" />,
          run: () => onCreatePr(focusedBot.id)
        },
        {
          id: 'focused-stop',
          group: `Current Bot (${focusedBot.name})`,
          label: `Stop ${focusedBot.name}`,
          hint: 'Ctrl+C',
          icon: <Square className="h-3.5 w-3.5 opacity-70" />,
          run: () => onStopBot(focusedBot.id)
        }
      )
    }

    // Switch to any Bot
    for (const bot of bots) {
      list.push({
        id: `bot-${bot.id}`,
        group: 'Bots',
        label: `${bot.name} — ${bot.goal}`,
        hint: bot.rate_limited ? 'Rate Limited' : bot.status,
        icon: bot.rate_limited ? (
          <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
        ) : (
          <Bot className="h-3.5 w-3.5 opacity-70" />
        ),
        run: () => onSelectBot(bot.id)
      })
    }

    // Global actions
    list.push(
      {
        id: 'new-bot',
        group: 'Actions',
        label: 'Dispatch New Bot',
        hint: '⌘N',
        icon: <Plus className="h-3.5 w-3.5 opacity-70" />,
        run: onFocusNewBot
      },
      {
        id: 'open-extensions',
        group: 'Actions',
        label: 'Configure MCP Servers & Skills',
        hint: 'MCP / @skill',
        icon: <Blocks className="h-3.5 w-3.5 opacity-70" />,
        run: onOpenExtensions
      },
      {
        id: 'open-routines',
        group: 'Actions',
        label: 'Open Scheduled Routines',
        hint: 'Cron',
        icon: <Clock className="h-3.5 w-3.5 opacity-70" />,
        run: onOpenRoutines
      },
      {
        id: 'open-settings',
        group: 'Actions',
        label: 'Open Settings',
        hint: '⌘,',
        icon: <Settings className="h-3.5 w-3.5 opacity-70" />,
        run: onOpenSettings
      },
      {
        id: 'toggle-theme',
        group: 'Actions',
        label:
          theme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme',
        hint: 'Theme',
        icon:
          theme === 'light' ? (
            <Moon className="h-3.5 w-3.5 opacity-70" />
          ) : (
            <Sun className="h-3.5 w-3.5 opacity-70" />
          ),
        run: onToggleTheme
      },
      {
        id: 'enter-hud',
        group: 'Actions',
        label: 'Switch to Floating HUD Pill Mode',
        hint: 'HUD',
        icon: <Minimize2 className="h-3.5 w-3.5 opacity-70" />,
        run: onEnterHud
      }
    )

    return list
  }, [
    bots,
    focusedBot,
    theme,
    onSelectBot,
    onFocusNewBot,
    onOpenExtensions,
    onOpenRoutines,
    onOpenSettings,
    onToggleTheme,
    onEnterHud,
    onRespondApproval,
    onOpenInEditor,
    onVerifyBot,
    onCreatePr,
    onStopBot
  ])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        i.group.toLowerCase().includes(q) ||
        (i.hint && i.hint.toLowerCase().includes(q))
    )
  }, [items, query])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

  if (!open) return null

  const execute = (item: PaletteItem) => {
    onClose()
    item.run()
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center bg-zinc-900/20 px-4 pt-24 backdrop-blur-xs dark:bg-black/60"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-2xl dark:border-white/15 dark:bg-zinc-950"
      >
        <div className="flex items-center gap-2.5 border-b border-zinc-200/80 px-3.5 py-2.5 dark:border-white/10">
          <Search className="h-4 w-4 text-zinc-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIdx((i) =>
                  filtered.length ? (i + 1) % filtered.length : 0
                )
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIdx((i) =>
                  filtered.length
                    ? (i - 1 + filtered.length) % filtered.length
                    : 0
                )
              } else if (e.key === 'Enter' && filtered[activeIdx]) {
                e.preventDefault()
                execute(filtered[activeIdx])
              }
            }}
            placeholder="Jump to Bot, approve action, open IDE, create PR…"
            className="flex-1 bg-transparent text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
          <kbd className="rounded border border-zinc-200 bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-zinc-500">
              No matching commands or Bots.
            </p>
          ) : (
            filtered.map((item, idx) => {
              const prevGroup = idx > 0 ? filtered[idx - 1].group : null
              const showGroup = item.group !== prevGroup
              const active = idx === activeIdx
              return (
                <React.Fragment key={item.id}>
                  {showGroup && (
                    <div className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => execute(item)}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                      active
                        ? 'bg-blue-50 text-blue-900 dark:bg-blue-500/20 dark:text-blue-100'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`shrink-0 ${
                          active ? 'text-blue-600 dark:text-blue-300' : ''
                        }`}
                      >
                        {item.icon}
                      </span>
                      <span className="truncate font-medium">{item.label}</span>
                    </div>
                    {item.hint && (
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                          active
                            ? 'bg-blue-100/80 text-blue-700 dark:bg-blue-500/25 dark:text-blue-200'
                            : 'border border-slate-200/80 bg-[#F6F8FB] text-slate-500 dark:border-white/10 dark:bg-white/5 dark:text-slate-400'
                        }`}
                      >
                        {item.hint}
                      </span>
                    )}
                  </button>
                </React.Fragment>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
