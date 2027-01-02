import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Blocks,
  Bot,
  Check,
  CheckSquare,
  Clock,
  GitPullRequest,
  Minimize2,
  Moon,
  PanelRight,
  PauseCircle,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Square,
  Sun,
  X
} from 'lucide-react'
import type { BotState } from '../types/protocol'
import { INSPECTOR_PANELS, type InspectorPanelId } from './inspector'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  bots: BotState[]
  focusedBot: BotState | null
  theme: 'light' | 'dark'
  onSelectBot: (botId: string) => void
  onFocusNewBot: () => void
  onOpenJobs?: () => void
  onOpenExtensions: () => void
  onOpenRoutines: () => void
  onOpenSettings: () => void
  onToggleTheme: () => void
  onEnterHud: () => void
  onOpenInspectorPanel?: (panelId: InspectorPanelId) => void
  onToggleInspector?: () => void
  onRespondApproval: (botId: string, approve: boolean) => void
  onVerifyBot: (botId: string) => void
  onCreatePr: (botId: string) => void
  onStopBot: (botId: string) => void
  onCompactBot?: (botId: string) => void
  onHibernateBot?: (botId: string) => void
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
  onOpenJobs,
  onOpenExtensions,
  onOpenRoutines,
  onOpenSettings,
  onToggleTheme,
  onEnterHud,
  onOpenInspectorPanel,
  onToggleInspector,
  onRespondApproval,
  onVerifyBot,
  onCreatePr,
  onStopBot,
  onCompactBot,
  onHibernateBot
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
        ...(onCompactBot
          ? [
              {
                id: 'focused-compact',
                group: `Current Bot (${focusedBot.name})`,
                label: 'Compact Context Into Fresh Session',
                hint: '/compact',
                icon: <Minimize2 className="h-3.5 w-3.5 opacity-70" />,
                run: () => onCompactBot(focusedBot.id)
              }
            ]
          : []),
        ...(onHibernateBot
          ? [
              {
                id: 'focused-hibernate',
                group: `Current Bot (${focusedBot.name})`,
                label: 'Hibernate Idle Process (keeps session ID)',
                hint: 'Hibernate',
                icon: <PauseCircle className="h-3.5 w-3.5 opacity-70" />,
                run: () => onHibernateBot(focusedBot.id)
              }
            ]
          : []),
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

    // Inspector panels (generated from declarative registry)
    if (focusedBot && (onOpenInspectorPanel || onToggleInspector)) {
      if (onToggleInspector) {
        list.push({
          id: 'inspector-toggle',
          group: 'Inspector',
          label: 'Toggle Right Sidebar',
          hint: '⌘\\',
          icon: <PanelRight className="h-3.5 w-3.5 opacity-70" />,
          run: onToggleInspector
        })
      }
      if (onOpenInspectorPanel) {
        for (const panel of INSPECTOR_PANELS) {
          const Icon = panel.icon
          list.push({
            id: `inspector-${panel.id}`,
            group: 'Inspector',
            label: `Open Inspector: ${panel.label}`,
            hint: panel.pinned ? 'Pinned' : 'Panel',
            icon: <Icon className="h-3.5 w-3.5 opacity-70" />,
            run: () => onOpenInspectorPanel(panel.id)
          })
        }
      }
    }

    // Switch to any Bot
    for (const bot of bots) {
      list.push({
        id: `bot-${bot.id}`,
        group: 'Bots',
        label: `${bot.name} — ${bot.goal}`,
        hint: bot.rate_limited
          ? 'Rate Limited'
          : bot.hibernated
            ? 'Hibernated'
            : bot.status,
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
      ...(onOpenJobs
        ? [
            {
              id: 'open-jobs',
              group: 'Actions',
              label: 'Open Jobs / Todo Drawer',
              hint: 'Jobs',
              icon: <CheckSquare className="h-3.5 w-3.5 opacity-70" />,
              run: onOpenJobs
            }
          ]
        : []),
      {
        id: 'open-extensions',
        group: 'Actions',
        label: 'Settings: MCP Servers & Skills',
        hint: 'MCP / /skill',
        icon: <Blocks className="h-3.5 w-3.5 opacity-70" />,
        run: onOpenExtensions
      },
      {
        id: 'open-routines',
        group: 'Actions',
        label: 'Open Scheduled Automations',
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
    onOpenJobs,
    onOpenExtensions,
    onOpenRoutines,
    onOpenSettings,
    onToggleTheme,
    onEnterHud,
    onOpenInspectorPanel,
    onToggleInspector,
    onRespondApproval,
    onVerifyBot,
    onCreatePr,
    onStopBot,
    onCompactBot,
    onHibernateBot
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
      className="flock-backdrop-in fixed inset-0 z-50 flex items-start justify-center bg-zinc-900/20 px-4 pt-24 dark:bg-black/60"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flock-pop-in flex w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-2xl dark:border-white/15 dark:bg-[#09090B]"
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
                        ? 'bg-black/[0.045] text-blue-900 dark:bg-white/[0.1] dark:text-blue-100'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`shrink-0 ${
                          active ? 'text-neutral-800 dark:text-neutral-200 dark:text-neutral-200' : ''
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
                            ? 'bg-black/[0.06]/80 text-neutral-900 dark:text-neutral-100 dark:bg-neutral-100/25 dark:text-neutral-200'
                            : 'border border-slate-200/80 bg-[#FAFAFA] text-slate-500 dark:border-white/10 dark:bg-white/5 dark:text-slate-400'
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
