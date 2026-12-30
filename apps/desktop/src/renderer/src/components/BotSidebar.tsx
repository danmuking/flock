import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  AlertTriangle,
  Bot,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Moon,
  PanelLeft,
  Plus,
  Radio,
  Search,
  Settings,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import { EASE_OUT_FAST, SPRING_SNAPPY } from '../utils/motion'
import type {
  AccountUsageSnapshot,
  BotState,
  BotStatus,
  DeviceNode
} from '../types/protocol'
import { SidebarUsagePill } from './AccountUsageWidget'
import { RuntimeIcon } from './RuntimeIcon'
import { TaskStatusIcon } from './TaskPanel'
import flockIconUrl from '../assets/flock-icon.svg'

const MAX_VISIBLE_CHILD_TASKS = 5
const BOT_ORDER_STORAGE_KEY = 'flock:bot_manual_order'

function childTaskSortWeight(status: BotStatus): number {
  if (
    status === 'thinking' ||
    status === 'coding' ||
    status === 'inspecting_ui'
  ) {
    return 0
  }
  if (status === 'needs_input' || status === 'queued') {
    return 1
  }
  return 2
}

function deriveBotStatus(
  ownStatus: BotStatus,
  directChildren: BotState[]
): BotStatus {
  if (
    directChildren.some(
      (c) =>
        c.status === 'thinking' ||
        c.status === 'coding' ||
        c.status === 'inspecting_ui'
    )
  ) {
    return 'coding'
  }
  if (directChildren.some((c) => c.status === 'needs_input')) {
    return 'needs_input'
  }
  return ownStatus
}

function loadManualOrder(): string[] {
  try {
    const raw = window.localStorage.getItem(BOT_ORDER_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : []
  } catch {
    return []
  }
}

interface BotSidebarProps {
  bots: BotState[]
  nodes?: DeviceNode[]
  selectedNodeFilter?: string
  onSelectNodeFilter?: (nodeId: string) => void
  selectedBotId: string | null
  openedTaskIds: string[]
  newBotModalOpen: boolean
  connected: boolean
  isMacDesktop: boolean
  theme: 'light' | 'dark'
  settingsOpen: boolean
  onToggleLeftSidebar: () => void
  onOpenPalette: () => void
  onToggleTheme: () => void
  onOpenSettings: () => void
  onSelectBot: (botId: string) => void
  onHideTaskFromSidebar: (taskId: string) => void
  onNewBot: () => void
  onRemoveBot: (botId: string) => void
  onRespondApproval: (botId: string, approve: boolean) => void
  onOpenJobs?: () => void
  onOpenRoutines: () => void
  accountUsage?: AccountUsageSnapshot | null
  onRefreshAccountUsage?: () => Promise<AccountUsageSnapshot>
  onOpenUsageSettings?: () => void
}

const STATUS_DOT: Record<
  BotStatus,
  { dot: string; label: string; shortLabel: string; pill: string }
> = {
  queued: {
    dot: 'bg-neutral-400 animate-pulse',
    label: 'Queued',
    shortLabel: 'Queued',
    pill: 'bg-neutral-500/10 text-neutral-500 dark:text-neutral-400'
  },
  idle: {
    dot: 'bg-neutral-300 dark:bg-neutral-600',
    label: 'Idle',
    shortLabel: 'Idle',
    pill: 'bg-neutral-500/10 text-neutral-500 dark:text-neutral-400'
  },
  thinking: {
    dot: 'bg-emerald-500 animate-pulse',
    label: 'Thinking',
    shortLabel: 'Thinking',
    pill: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
  },
  coding: {
    dot: 'bg-emerald-500 animate-pulse',
    label: 'Coding',
    shortLabel: 'Coding',
    pill: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
  },
  inspecting_ui: {
    dot: 'bg-emerald-500 animate-pulse',
    label: 'Inspecting UI',
    shortLabel: 'Inspecting',
    pill: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
  },
  needs_input: {
    dot: 'bg-amber-500 animate-ping',
    label: 'Needs Approval',
    shortLabel: 'Waiting',
    pill: 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
  },
  done: {
    dot: 'bg-neutral-900 dark:bg-neutral-200',
    label: 'Done',
    shortLabel: 'Done',
    pill: 'bg-black/[0.05] text-neutral-600 dark:bg-white/[0.08] dark:text-neutral-300'
  },
  cancelled: {
    dot: 'bg-neutral-400 dark:bg-neutral-600',
    label: 'Cancelled',
    shortLabel: 'Cancelled',
    pill: 'bg-black/[0.04] text-neutral-400 line-through dark:bg-white/[0.06] dark:text-neutral-500'
  },
  error: {
    dot: 'bg-rose-500',
    label: 'Error',
    shortLabel: 'Error',
    pill: 'bg-rose-500/12 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300'
  }
}

export const BotSidebar: React.FC<BotSidebarProps> = React.memo(({
  bots,
  nodes = [],
  selectedNodeFilter = 'all',
  onSelectNodeFilter,
  selectedBotId,
  openedTaskIds,
  newBotModalOpen,
  connected,
  isMacDesktop,
  theme,
  settingsOpen,
  onToggleLeftSidebar,
  onOpenPalette,
  onToggleTheme,
  onOpenSettings,
  onSelectBot,
  onHideTaskFromSidebar,
  onNewBot,
  onRemoveBot,
  onRespondApproval,
  onOpenJobs,
  onOpenRoutines,
  accountUsage = null,
  onRefreshAccountUsage,
  onOpenUsageSettings
}) => {
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({})
  const [expandedAllChildrenIds, setExpandedAllChildrenIds] = useState<
    Record<string, boolean>
  >({})
  const [manualOrder, setManualOrder] = useState<string[]>(loadManualOrder)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [botQuery, setBotQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'needs_input'>('all')
  const listContainerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!selectedBotId || !listContainerRef.current) return
    const safeId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(selectedBotId)
        : selectedBotId.replace(/"/g, '\\"')
    const target = listContainerRef.current.querySelector<HTMLElement>(
      `[data-sidebar-bot-id="${safeId}"]`
    )
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [selectedBotId])

  const persistManualOrder = (next: string[]) => {
    setManualOrder(next)
    try {
      window.localStorage.setItem(BOT_ORDER_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Ignore storage quota errors
    }
  }

  const orderIndexMap = useMemo(() => {
    const map = new Map<string, number>()
    manualOrder.forEach((id, idx) => map.set(id, idx))
    return map
  }, [manualOrder])

  const nodeNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const n of nodes) {
      map.set(n.id, n.name)
    }
    return map
  }, [nodes])

  const allRootBots = useMemo(() => {
    const idSet = new Set(bots.map((b) => b.id))
    return bots.filter(
      (b) =>
        !(b.parent_bot_id && idSet.has(b.parent_bot_id) && b.parent_bot_id !== b.id)
    )
  }, [bots])

  const filteredBots = useMemo(() => {
    if (!selectedNodeFilter || selectedNodeFilter === 'all') return bots
    return bots.filter((b) => (b.node_id || 'hub') === selectedNodeFilter)
  }, [bots, selectedNodeFilter])

  const { rootBots, allChildrenByParent, visibleChildrenByParent, totalTasks } =
    useMemo(() => {
      const idSet = new Set(filteredBots.map((b) => b.id))
      const openedSet = new Set(openedTaskIds)
      if (selectedBotId) openedSet.add(selectedBotId)

      const roots: BotState[] = []
      const allChildren = new Map<string, BotState[]>()
      let taskCount = 0

      for (const b of filteredBots) {
        if (
          b.parent_bot_id &&
          idSet.has(b.parent_bot_id) &&
          b.parent_bot_id !== b.id
        ) {
          const list = allChildren.get(b.parent_bot_id) ?? []
          list.push(b)
          allChildren.set(b.parent_bot_id, list)
          taskCount += 1
        } else {
          roots.push(b)
        }
      }

      // Root Bots strictly respect manual order (never jumping on status change)
      roots.sort((a, b) => {
        const ia = orderIndexMap.get(a.id) ?? Number.MAX_SAFE_INTEGER
        const ib = orderIndexMap.get(b.id) ?? Number.MAX_SAFE_INTEGER
        if (ia !== ib) return ia - ib
        return 0
      })

      // Sibling child tasks sort: active -> queued/needs_input -> settled (manual order tie-breaker)
      for (const [, list] of allChildren) {
        list.sort((a, b) => {
          const wa = childTaskSortWeight(a.status)
          const wb = childTaskSortWeight(b.status)
          if (wa !== wb) return wa - wb
          const ia = orderIndexMap.get(a.id) ?? Number.MAX_SAFE_INTEGER
          const ib = orderIndexMap.get(b.id) ?? Number.MAX_SAFE_INTEGER
          if (ia !== ib) return ia - ib
          return Date.parse(b.created_at) - Date.parse(a.created_at)
        })
      }

      // Only tasks that the user explicitly clicked into (or ancestors of such tasks)
      // are rendered in the left sidebar tree.
      const hasVisibleDescendant = (id: string): boolean => {
        if (openedSet.has(id)) return true
        const kids = allChildren.get(id) ?? []
        return kids.some((k) => hasVisibleDescendant(k.id))
      }

      const visibleChildren = new Map<string, BotState[]>()
      for (const [parentId, list] of allChildren) {
        const filtered = list.filter((child) => hasVisibleDescendant(child.id))
        if (filtered.length > 0) {
          visibleChildren.set(parentId, filtered)
        }
      }

      return {
        rootBots: roots,
        allChildrenByParent: allChildren,
        visibleChildrenByParent: visibleChildren,
        totalTasks: taskCount
      }
    }, [filteredBots, openedTaskIds, selectedBotId, orderIndexMap])

  const handleDropSibling = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return
    const srcBot = bots.find((b) => b.id === sourceId)
    const dstBot = bots.find((b) => b.id === targetId)
    if (!srcBot || !dstBot) return
    // Reject cross-level or cross-parent drops
    if ((srcBot.parent_bot_id ?? null) !== (dstBot.parent_bot_id ?? null)) {
      return
    }
    const siblingList = (srcBot.parent_bot_id
      ? allChildrenByParent.get(srcBot.parent_bot_id)
      : rootBots) ?? []
    const ids = siblingList.map((b) => b.id)
    const fromIdx = ids.indexOf(sourceId)
    const toIdx = ids.indexOf(targetId)
    if (fromIdx === -1 || toIdx === -1) return
    const nextSiblings = [...ids]
    const [moved] = nextSiblings.splice(fromIdx, 1)
    nextSiblings.splice(toIdx, 0, moved)

    const siblingSet = new Set(nextSiblings)
    const preserved = manualOrder.filter((id) => !siblingSet.has(id))
    persistManualOrder([...preserved, ...nextSiblings])
  }

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const countSubtree = (
    parentId: string
  ): { total: number; done: number; active: number } => {
    const direct = allChildrenByParent.get(parentId) ?? []
    let total = 0
    let done = 0
    let active = 0
    for (const child of direct) {
      total += 1
      if (child.status === 'done') done += 1
      if (
        child.status === 'thinking' ||
        child.status === 'coding' ||
        child.status === 'inspecting_ui'
      ) {
        active += 1
      }
      const nested = countSubtree(child.id)
      total += nested.total
      done += nested.done
      active += nested.active
    }
    return { total, done, active }
  }

  const renderNode = (bot: BotState, depth: number): React.ReactNode => {
    const isTask = depth > 0
    const selected = bot.id === selectedBotId
    const allChildren = allChildrenByParent.get(bot.id) ?? []
    const visibleChildren = visibleChildrenByParent.get(bot.id) ?? []
    const hasVisibleChildren = visibleChildren.length > 0
    const effectiveStatus = isTask
      ? bot.status
      : deriveBotStatus(bot.status, allChildren)
    const status = STATUS_DOT[effectiveStatus]
    const isActive =
      effectiveStatus === 'thinking' ||
      effectiveStatus === 'coding' ||
      effectiveStatus === 'inspecting_ui'
    const isCollapsed = !!collapsedIds[bot.id]
    const isExpandedAll = !!expandedAllChildrenIds[bot.id]
    const displayedChildren =
      isExpandedAll || visibleChildren.length <= MAX_VISIBLE_CHILD_TASKS
        ? visibleChildren
        : visibleChildren.slice(0, MAX_VISIBLE_CHILD_TASKS)
    const hiddenCount = visibleChildren.length - displayedChildren.length
    const isDragTarget = dragOverId === bot.id && draggingId !== bot.id

    const dragProps = {
      draggable: true,
      onDragStart: (e: React.DragEvent) => {
        setDraggingId(bot.id)
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', bot.id)
      },
      onDragOver: (e: React.DragEvent) => {
        e.preventDefault()
        if (dragOverId !== bot.id) setDragOverId(bot.id)
      },
      onDragLeave: () => {
        if (dragOverId === bot.id) setDragOverId(null)
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault()
        const srcId = e.dataTransfer.getData('text/plain') || draggingId
        if (srcId) handleDropSibling(srcId, bot.id)
        setDraggingId(null)
        setDragOverId(null)
      },
      onDragEnd: () => {
        setDraggingId(null)
        setDragOverId(null)
      }
    }

    if (isTask) {
      return (
        <div key={bot.id} className="flex flex-col">
          <div
            {...dragProps}
            onClick={() => onSelectBot(bot.id)}
            title={`${bot.name} · ${status.label}${bot.model ? ` · ${bot.model}` : ''}${bot.goal ? `\n${bot.goal}` : ''}`}
            className={`group relative flex h-7 cursor-pointer items-center justify-between gap-1.5 rounded-md px-2 transition-colors ${
              isDragTarget ? 'ring-1 ring-neutral-900/40 dark:ring-white/40' : ''
            } ${
              selected
                ? 'bg-black/[0.06] text-neutral-950 dark:bg-white/[0.08] dark:text-neutral-50'
                : 'text-neutral-600 hover:bg-black/[0.035] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
            }`}
          >
            <div className="flex min-w-0 items-center gap-2">
              {hasVisibleChildren && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleCollapse(bot.id)
                  }}
                  className="-ml-1 flex h-4 w-4 shrink-0 items-center justify-center rounded text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.08]"
                  title={isCollapsed ? 'Expand sub-tasks' : 'Collapse sub-tasks'}
                >
                  {isCollapsed ? (
                    <ChevronRight className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                </button>
              )}
              <span
                className="flex h-3.5 w-3.5 shrink-0 items-center justify-center"
                title={status.label}
              >
                {isActive ||
                bot.status === 'needs_input' ||
                bot.status === 'error' ? (
                  <TaskStatusIcon status={bot.status} className="h-3 w-3" />
                ) : (
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${status.dot}`}
                  />
                )}
              </span>
              <RuntimeIcon runtime={bot.runtime} className="h-3 w-3 shrink-0" />
              <span
                className={`truncate text-[11.5px] ${
                  selected ? 'font-medium' : ''
                }`}
              >
                {bot.name}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <span
                className={`rounded px-1 py-0.25 text-[9.5px] font-medium group-hover:hidden ${status.pill}`}
                title={`Task status: ${status.label}`}
              >
                {status.shortLabel}
              </span>
              <div className="hidden items-center gap-0.5 group-hover:flex">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onHideTaskFromSidebar(bot.id)
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-700 dark:hover:bg-white/[0.08] dark:hover:text-neutral-200"
                  title="Hide from sidebar (task keeps running)"
                >
                  <X className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRemoveBot(bot.id)
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 hover:bg-black/[0.06] hover:text-rose-500 dark:hover:bg-white/[0.08] dark:hover:text-rose-400"
                  title="Delete Task"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>

          {bot.pending_approval && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="mx-1 mt-0.5 flex items-center justify-between gap-1.5 rounded-md border border-amber-300/80 bg-amber-50/80 px-2 py-1 dark:border-amber-500/30 dark:bg-amber-500/10"
            >
              <span className="truncate text-[10px] font-medium text-amber-900 dark:text-amber-200">
                {bot.pending_approval.prompt}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => onRespondApproval(bot.id, true)}
                  className="flex h-4 items-center rounded bg-neutral-950 px-1 text-[9px] text-white dark:bg-neutral-100 dark:text-neutral-950"
                  title="Allow"
                >
                  <Check className="h-2.5 w-2.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onRespondApproval(bot.id, false)}
                  className="flex h-4 items-center rounded border border-black/[0.08] bg-white px-1 text-[9px] text-neutral-600 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300"
                  title="Deny"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            </div>
          )}

          {hasVisibleChildren && !isCollapsed && (
            <div className="ml-3 mt-0.5 flex flex-col gap-0.5 border-l border-black/[0.06] pl-2 dark:border-white/[0.07]">
              {visibleChildren.map((child) => renderNode(child, depth + 1))}
            </div>
          )}
        </div>
      )
    }

    const isDragging = draggingId === bot.id
    return (
      <div key={bot.id} className="flex flex-col">
        <div
          {...dragProps}
          onClick={() => onSelectBot(bot.id)}
          title={`${bot.name} · ${bot.runtime.replace('_', ' ')}${bot.model ? ` · ${bot.model}` : ''}`}
          className={`group relative flex cursor-pointer flex-col gap-0.5 rounded-lg px-2 py-1.5 transition-all duration-150 ${
            isDragging ? 'scale-[0.98] opacity-60 shadow-md' : ''
          } ${
            selected
              ? 'bg-black/[0.06] dark:bg-white/[0.08]'
              : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
          }`}
        >
          {isDragTarget && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -top-0.5 left-1.5 right-1.5 h-0.5 rounded-full bg-sky-500 shadow-[0_0_6px_rgba(14,165,233,0.65)]"
            />
          )}
          <div className="flex h-5 items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              {/* Fixed-width chevron slot so all top-level Bots align cleanly */}
              {hasVisibleChildren ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleCollapse(bot.id)
                  }}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.08] dark:hover:text-neutral-200"
                  title={isCollapsed ? 'Expand tasks' : 'Collapse tasks'}
                >
                  {isCollapsed ? (
                    <ChevronRight className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                </button>
              ) : (
                <span className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span
                key={`${bot.id}-${effectiveStatus}`}
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot} ${
                  effectiveStatus === 'done' || effectiveStatus === 'needs_input'
                    ? 'flock-status-pop'
                    : ''
                }`}
                title={status.label}
              />
              <RuntimeIcon runtime={bot.runtime} />
              <span
                className={`truncate text-xs leading-5 ${
                  selected
                    ? 'font-medium text-neutral-950 dark:text-neutral-50'
                    : 'text-neutral-800 dark:text-neutral-200'
                }`}
              >
                {bot.name}
              </span>
              {(nodes.length > 1 || (bot.node_id && bot.node_id !== 'hub')) &&
                (() => {
                  const effectiveNodeId = bot.node_id || 'hub'
                  const isHub = effectiveNodeId === 'hub'
                  const label =
                    nodeNameById.get(effectiveNodeId) ??
                    (isHub ? 'Hub' : effectiveNodeId)
                  return (
                    <span
                      className="max-w-[72px] shrink-0 truncate rounded bg-black/[0.05] px-1 py-0.25 text-[9px] font-medium text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400"
                      title={
                        isHub
                          ? `Running on hub: ${label}`
                          : `Running on remote device: ${label}`
                      }
                    >
                      {label}
                    </span>
                  )
                })()}
              {bot.rate_limited && (
                <span
                  title="API Rate Limited (429)"
                  className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1 text-[9px] font-medium text-amber-700 dark:text-amber-300"
                >
                  <AlertTriangle className="h-2.5 w-2.5" />
                  429
                </span>
              )}
              {bot.resuming && (
                <span
                  title="正在恢复会话…"
                  className="inline-flex shrink-0 items-center rounded bg-sky-500/15 px-1 text-[9px] font-medium text-sky-700 dark:text-sky-300"
                >
                  恢复中
                </span>
              )}
              {!bot.resuming && bot.hibernated && (
                <span
                  title="进程已休眠以节省资源，发送消息将自动恢复会话"
                  className="inline-flex shrink-0 items-center rounded bg-black/[0.05] px-1 text-[9px] font-medium text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400"
                >
                  休眠
                </span>
              )}
            </div>

            <div className="flex h-5 shrink-0 items-center">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onRemoveBot(bot.id)
                }}
                className="hidden h-5 w-5 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.06] hover:text-rose-500 group-hover:flex dark:hover:bg-white/[0.08] dark:hover:text-rose-400"
                title="Dismiss Bot"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pl-[46px] text-[10.5px] text-neutral-400 dark:text-neutral-500">
            <span className="truncate">{bot.goal || bot.summary}</span>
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
                  className="flex h-5 items-center rounded border border-black/[0.08] bg-white px-1.5 text-[10px] text-neutral-600 hover:text-rose-600 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300"
                  title="Deny"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Nested Task Tree Branch (collapsed after 5 items) */}
        <AnimatePresence initial={false}>
          {hasVisibleChildren && !isCollapsed && (
            <motion.div
              key={`${bot.id}-children`}
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={EASE_OUT_FAST}
              className="overflow-hidden"
            >
              <div className="ml-4 mt-0.5 flex flex-col gap-0.5 border-l border-black/[0.08] pl-2 dark:border-white/[0.08]">
                {displayedChildren.map((child) => renderNode(child, depth + 1))}
                {visibleChildren.length > MAX_VISIBLE_CHILD_TASKS && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setExpandedAllChildrenIds((prev) => ({
                        ...prev,
                        [bot.id]: !prev[bot.id]
                      }))
                    }}
                    className="flock-press rounded px-2 py-0.5 text-left text-[10.5px] text-neutral-500 transition-colors hover:bg-black/[0.04] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                  >
                    {isExpandedAll ? '收起' : `展开剩余 ${hiddenCount} 个`}
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    )
  }

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-black/[0.06] bg-[#FAFAFA] dark:border-white/[0.06] dark:bg-[#0F0F12]">
      {/* Unified Column Top Strip (Cursor-style: PanelLeft + Search, aligned with Center & Right h-10 headers) */}
      <div
        className={`titlebar-drag flex h-10 shrink-0 items-center justify-between gap-1.5 pr-2.5 ${
          isMacDesktop ? 'pl-[76px]' : 'pl-2.5'
        }`}
      >
        <div className="titlebar-no-drag flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleLeftSidebar}
            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
            title="Collapse Left Sidebar (⌘B)"
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenPalette}
            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
            title="Search / Command Palette (⌘K)"
          >
            <Search className="h-3.5 w-3.5" />
          </button>
        </div>

        <span className="pointer-events-none inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-tight text-neutral-500 dark:text-neutral-400">
          <img
            src={flockIconUrl}
            alt="Flock"
            draggable={false}
            className="h-4 w-4 rounded-[4px] shadow-2xs"
          />
          Flock
        </span>
      </div>

      {/* Quiet "+ New Bot" & Automations navigation */}
      <div className="flex flex-col gap-0.5 px-2 pb-2 pt-0.5">
        <button
          type="button"
          onClick={onNewBot}
          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
            newBotModalOpen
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
              newBotModalOpen
                ? 'text-white/60 dark:text-neutral-950/60'
                : 'text-neutral-400 dark:text-neutral-500'
            }`}
          >
            ⌘N
          </kbd>
        </button>

        {onOpenJobs && (
          <button
            type="button"
            onClick={onOpenJobs}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
            title="Jobs — Pluggable Todo & External Issue Providers"
          >
            <CheckSquare className="h-3.5 w-3.5 opacity-75" />
            Jobs
          </button>
        )}

        <button
          type="button"
          onClick={onOpenRoutines}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
          title="Scheduled Automations"
        >
          <Clock className="h-3.5 w-3.5 opacity-75" />
          Automations
        </button>
      </div>

      {/* Connected Device Nodes filter (Server Hub + MacBook / Remote Nodes) */}
      {nodes.length > 1 && onSelectNodeFilter && (
        <div className="px-2 pb-1.5 pt-2">
          <div className="mb-1 flex items-center justify-between px-2 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
            <span>Devices</span>
            <span className="inline-flex items-center gap-1 font-mono text-[9.5px] font-normal lowercase tracking-normal text-neutral-400 dark:text-neutral-500">
              <span className="flock-status-breath h-1.5 w-1.5 rounded-full bg-emerald-500" />
              {nodes.filter((n) => n.online).length}/{nodes.length} online
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => onSelectNodeFilter('all')}
              className={`flock-press relative flex h-7 w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-[11.5px] transition-colors ${
                selectedNodeFilter === 'all'
                  ? 'font-medium text-neutral-950 dark:text-neutral-50'
                  : 'text-neutral-600 hover:bg-black/[0.035] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
              }`}
            >
              {selectedNodeFilter === 'all' && (
                <motion.span
                  layoutId="sidebar-device-pill"
                  transition={SPRING_SNAPPY}
                  className="pointer-events-none absolute inset-0 rounded-lg bg-black/[0.06] dark:bg-white/[0.09]"
                />
              )}
              <span className="relative z-10 flex min-w-0 items-center gap-2">
                <span className="flex h-3 w-3 shrink-0 items-center justify-center">
                  <span className="h-1.5 w-1.5 rounded-full bg-neutral-400 dark:bg-neutral-500" />
                </span>
                <span className="truncate">All Devices</span>
              </span>
              <span className="relative z-10 shrink-0 font-mono text-[10px] tabular-nums text-neutral-400 dark:text-neutral-500">
                {allRootBots.length}
              </span>
            </button>
            {nodes.map((node) => {
              const active = selectedNodeFilter === node.id
              const nodeBotCount = allRootBots.filter(
                (b) => (b.node_id || 'hub') === node.id
              ).length
              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => onSelectNodeFilter(node.id)}
                  title={`${node.name} (${node.os}/${node.arch})`}
                  className={`flock-press relative flex h-7 w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-[11.5px] transition-colors ${
                    active
                      ? 'font-medium text-neutral-950 dark:text-neutral-50'
                      : 'text-neutral-600 hover:bg-black/[0.035] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="sidebar-device-pill"
                      transition={SPRING_SNAPPY}
                      className="pointer-events-none absolute inset-0 rounded-lg bg-black/[0.06] dark:bg-white/[0.09]"
                    />
                  )}
                  <span className="relative z-10 flex min-w-0 items-center gap-2">
                    <span className="flex h-3 w-3 shrink-0 items-center justify-center">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          node.online
                            ? 'bg-emerald-500'
                            : 'bg-neutral-300 dark:bg-neutral-600'
                        }`}
                      />
                    </span>
                    <span className="truncate">{node.name}</span>
                  </span>
                  <span className="relative z-10 shrink-0 font-mono text-[10px] tabular-nums text-neutral-400 dark:text-neutral-500">
                    {nodeBotCount}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="mx-2 mt-2 border-b border-black/[0.05] dark:border-white/[0.06]" />
        </div>
      )}

      {/* Parallel Bot Roster with Nested Task Trees */}
      <div ref={listContainerRef} className="flex-1 overflow-y-auto px-2 pb-3">
        {rootBots.length === 0 ? (
          <div className="px-3 py-10 text-center">
            <Bot className="mx-auto mb-2 h-4 w-4 text-neutral-300 dark:text-neutral-700" />
            <p className="text-xs text-neutral-400 dark:text-neutral-500">
              No active Bots yet.
            </p>
          </div>
        ) : (() => {
          const showControls = rootBots.length >= 6
          const q = showControls ? botQuery.trim().toLowerCase() : ''
          const activeFilter = showControls ? statusFilter : 'all'
          const displayedRoots = rootBots.filter((bot) => {
            if (activeFilter !== 'all') {
              const eff = deriveBotStatus(
                bot.status,
                allChildrenByParent.get(bot.id) ?? []
              )
              if (activeFilter === 'active') {
                const isActive =
                  eff === 'thinking' ||
                  eff === 'coding' ||
                  eff === 'inspecting_ui' ||
                  eff === 'queued'
                if (!isActive) return false
              } else if (activeFilter === 'needs_input') {
                if (eff !== 'needs_input') return false
              }
            }
            if (!q) return true
            return (
              bot.name.toLowerCase().includes(q) ||
              (bot.goal && bot.goal.toLowerCase().includes(q)) ||
              (bot.repo_path && bot.repo_path.toLowerCase().includes(q))
            )
          })
          return (
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center justify-between px-2.5 pb-1 pt-1">
                <span className="text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                  Bots
                </span>
                {showControls && (
                  <div className="inline-flex items-center gap-0.5 rounded-md bg-black/[0.04] p-0.5 dark:bg-white/[0.06]">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'active', label: 'Active' },
                        { id: 'needs_input', label: 'Input' }
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setStatusFilter(opt.id)}
                        className={`flock-press relative rounded px-1.5 py-0.5 text-[9.5px] font-medium transition-colors ${
                          statusFilter === opt.id
                            ? 'text-neutral-950 dark:text-neutral-100'
                            : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                        }`}
                      >
                        {statusFilter === opt.id && (
                          <motion.span
                            layoutId="sidebar-status-filter-pill"
                            transition={SPRING_SNAPPY}
                            className="pointer-events-none absolute inset-0 rounded bg-white shadow-2xs dark:bg-[#1E1E24]"
                          />
                        )}
                        <span className="relative z-10">{opt.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {showControls && (
                <div className="relative px-1.5 pb-1.5">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3 w-3 -translate-y-1/2 text-neutral-400" />
                  <input
                    value={botQuery}
                    onChange={(e) => setBotQuery(e.target.value)}
                    placeholder="Filter bots…"
                    aria-label="Filter bots"
                    className="h-6 w-full rounded-md border border-black/[0.06] bg-black/[0.02] pl-6 pr-6 text-[11px] text-neutral-800 placeholder:text-neutral-400 focus:border-neutral-900/20 focus:bg-white focus:outline-none dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-neutral-200 dark:focus:border-white/25 dark:focus:bg-[#16161B]"
                  />
                  {botQuery && (
                    <button
                      type="button"
                      onClick={() => setBotQuery('')}
                      aria-label="Clear filter"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
              {displayedRoots.length === 0 ? (
                <div className="px-3 py-6 text-center text-[11px] text-neutral-400 dark:text-neutral-500">
                  No matching bots.
                </div>
              ) : (
                displayedRoots.map((bot) => (
                  <div
                    key={bot.id}
                    data-sidebar-bot-id={bot.id}
                    style={{
                      contentVisibility: 'auto',
                      containIntrinsicSize: '0 44px'
                    }}
                  >
                    {renderNode(bot, 0)}
                  </div>
                ))
              )}
            </div>
          )
        })()}
      </div>

      {/* Sidebar Footer: Connection Status, CLI Usage Pill & Compact Utility Icons */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 border-t border-black/[0.06] px-2.5 py-2 dark:border-white/[0.06]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="flex min-w-0 items-center gap-1.5 text-[10px] text-neutral-500 dark:text-neutral-400"
            title={`${rootBots.length} bots${totalTasks > 0 ? ` · ${totalTasks} tasks` : ''}`}
          >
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
          {onRefreshAccountUsage && onOpenUsageSettings && (
            <SidebarUsagePill
              usage={accountUsage}
              onRefresh={onRefreshAccountUsage}
              onOpenUsageSettings={onOpenUsageSettings}
            />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onToggleTheme}
            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
            title={theme === 'light' ? 'Switch to Stealth Dark' : 'Switch to Geist Light'}
          >
            {theme === 'light' ? (
              <Moon className="h-3.5 w-3.5" />
            ) : (
              <Sun className="h-3.5 w-3.5" />
            )}
          </button>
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
        </div>
      </div>
    </aside>
  )
})
BotSidebar.displayName = 'BotSidebar'
