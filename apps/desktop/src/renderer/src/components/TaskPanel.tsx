import React, { useEffect, useMemo, useState } from 'react'
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleDashed,
  CircleDot,
  CornerDownRight,
  Filter,
  ListTodo,
  Loader2,
  Plus,
  Search,
  Square,
  X,
  XCircle
} from 'lucide-react'
import type {
  AgentRuntime,
  BotState,
  BotStatus,
  CreateBotRequest,
  RuntimeInfo
} from '../types/protocol'
import { FALLBACK_RUNTIMES, getModelsForRuntime } from '../utils/models'
import { RuntimeIcon } from './RuntimeIcon'
import { UiSelect } from './UiSelect'

function formatRelativeTime(iso?: string | null): string {
  if (!iso) return ''
  const diffMs = Date.now() - new Date(iso).getTime()
  if (Number.isNaN(diffMs) || diffMs < 60_000) return 'now'
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  return `${days}d`
}

function isTaskActive(status: BotStatus): boolean {
  return (
    status === 'thinking' ||
    status === 'coding' ||
    status === 'inspecting_ui'
  )
}

export const TaskStatusIcon: React.FC<{
  status: BotStatus
  className?: string
}> = ({ status, className = 'h-3.5 w-3.5' }) => {
  if (isTaskActive(status)) {
    return (
      <Loader2
        className={`${className} shrink-0 animate-spin text-emerald-500`}
      />
    )
  }
  if (status === 'done') {
    return (
      <CheckCircle2
        className={`${className} shrink-0 text-neutral-500 dark:text-neutral-400`}
      />
    )
  }
  if (status === 'needs_input') {
    return <CircleDot className={`${className} shrink-0 text-sky-500`} />
  }
  if (status === 'queued' || status === 'idle') {
    return (
      <CircleDashed
        className={`${className} shrink-0 text-neutral-400 dark:text-neutral-500`}
      />
    )
  }
  if (status === 'cancelled') {
    return (
      <XCircle
        className={`${className} shrink-0 text-neutral-400 dark:text-neutral-500`}
      />
    )
  }
  if (status === 'error') {
    return <XCircle className={`${className} shrink-0 text-rose-500`} />
  }
  return (
    <Circle
      className={`${className} shrink-0 text-neutral-300 dark:text-neutral-600`}
    />
  )
}

interface PinnedTasksBarProps {
  tasks: BotState[]
  onOpenFullTask: (taskId: string) => void
  onOpenTasksPane: () => void
  onStopTask: (taskId: string) => void
  onRespondApproval: (taskId: string, approve: boolean) => void
}

/**
 * Cursor-style pinned Tasks bar anchored directly above the Chat Composer.
 * Stays visible even when scrolling deep through a long Agent conversation.
 */
export const PinnedTasksBar: React.FC<PinnedTasksBarProps> = ({
  tasks,
  onOpenFullTask,
  onOpenTasksPane,
  onStopTask,
  onRespondApproval
}) => {
  const [expanded, setExpanded] = useState(false)

  const doneCount = tasks.filter((t) => t.status === 'done').length
  const runningTasks = tasks.filter((t) => isTaskActive(t.status))

  if (runningTasks.length === 0) return null

  return (
    <div className="mb-1.5 overflow-hidden rounded-lg border border-black/[0.06] bg-[#FAFAFA]/80 dark:border-white/[0.07] dark:bg-[#0F0F12]/80">
      {/* Compact single-line header strip */}
      <div
        onClick={() => setExpanded((v) => !v)}
        className="flex h-7 cursor-pointer items-center justify-between gap-2 px-2.5 text-[11px] transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
      >
        <div className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
          )}
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-500" />
          <span className="font-medium text-neutral-900 dark:text-neutral-100">
            Tasks
          </span>
          <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
            {doneCount}/{tasks.length}
          </span>
          <span className="rounded bg-emerald-500/12 px-1.5 py-0.25 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
            {runningTasks.length} running
          </span>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onOpenTasksPane()
          }}
          className="rounded-md px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
        >
          Manage
        </button>
      </div>

      {/* Expandable checklist (running tasks only) */}
      {expanded && (
        <div className="max-h-36 overflow-y-auto border-t border-black/[0.06] px-1.5 py-1 dark:border-white/[0.06]">
          {runningTasks.map((task) => (
            <div
              key={task.id}
              onClick={() => onOpenFullTask(task.id)}
              className="group flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-[11px] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <TaskStatusIcon status={task.status} className="h-3 w-3" />
                <span className="truncate font-medium text-neutral-900 dark:text-neutral-100">
                  {task.name}
                </span>
              </div>

              <div
                onClick={(e) => e.stopPropagation()}
                className="flex shrink-0 items-center gap-1 text-[10px] text-neutral-400 dark:text-neutral-500"
              >
                {task.pending_approval && (
                  <>
                    <button
                      type="button"
                      onClick={() => onRespondApproval(task.id, true)}
                      className="flex h-4 items-center rounded bg-neutral-950 px-1 text-[9px] text-white dark:bg-neutral-100 dark:text-neutral-950"
                      title="Allow"
                    >
                      <Check className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRespondApproval(task.id, false)}
                      className="flex h-4 items-center rounded border border-black/10 px-1 text-[9px] text-neutral-600 dark:border-white/10 dark:text-neutral-300"
                      title="Deny"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </>
                )}
                {isTaskActive(task.status) && (
                  <button
                    type="button"
                    onClick={() => onStopTask(task.id)}
                    className="rounded p-0.5 text-neutral-400 hover:bg-rose-500/10 hover:text-rose-500"
                    title="Stop task"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

interface TasksInspectorPaneProps {
  parentBot: BotState
  activeBotId: string
  tasks: BotState[]
  runtimes: RuntimeInfo[]
  onOpenFullTask: (taskId: string) => void
  onDelegateTask: (req: CreateBotRequest) => void
  onReuseTask?: (taskId: string, prompt: string) => Promise<void>
  onStopTask: (taskId: string) => void
  onRemoveTask: (taskId: string) => void
  onRespondApproval: (taskId: string, approve: boolean) => void
}

type StatusBucket = 'running' | 'review' | 'queued' | 'done'

/**
 * Right-sidebar Tasks status list:
 * - Search bar (`Search tasks`) + Active-only filter + `+` quick dispatch
 * - Collapsible status buckets: `In progress`, `For review`, `Queued`, `Done`
 * - Clicking any task immediately opens its full conversation in the center stage
 *   and pins it into the left sidebar tree under its parent Bot.
 */
const TasksInspectorPaneInner: React.FC<TasksInspectorPaneProps> = ({
  parentBot,
  activeBotId,
  tasks,
  runtimes,
  onOpenFullTask,
  onDelegateTask,
  onReuseTask,
  onStopTask,
  onRemoveTask,
  onRespondApproval
}) => {
  const [searchQuery, setSearchQuery] = useState('')
  const [activeOnly, setActiveOnly] = useState(false)
  const [reviewedIds, setReviewedIds] = useState<Record<string, boolean>>({})
  const [reuseTargetId, setReuseTargetId] = useState<string | null>(null)
  const [reusePrompt, setReusePrompt] = useState('')
  const [reuseBusy, setReuseBusy] = useState(false)
  const [collapsedSections, setCollapsedSections] = useState<
    Record<StatusBucket, boolean>
  >({
    running: false,
    review: false,
    queued: false,
    done: false
  })
  const [showCreate, setShowCreate] = useState(false)
  const [taskName, setTaskName] = useState('')
  const [taskGoal, setTaskGoal] = useState('')
  const [taskRuntime, setTaskRuntime] = useState<AgentRuntime>(
    parentBot.runtime
  )
  const [taskModel, setTaskModel] = useState<string>(parentBot.model ?? '')

  useEffect(() => {
    setTaskRuntime(parentBot.runtime)
    setTaskModel(parentBot.model ?? '')
  }, [parentBot.id, parentBot.runtime, parentBot.model])

  const availableRuntimes =
    runtimes.length > 0 ? runtimes : FALLBACK_RUNTIMES
  const modelOptions = useMemo(
    () => getModelsForRuntime(taskRuntime, availableRuntimes),
    [taskRuntime, availableRuntimes]
  )

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return tasks.filter((t) => {
      if (activeOnly && t.status === 'done' && reviewedIds[t.id]) return false
      if (!q) return true
      return (
        t.name.toLowerCase().includes(q) ||
        t.goal.toLowerCase().includes(q) ||
        t.summary.toLowerCase().includes(q) ||
        (t.model?.toLowerCase().includes(q) ?? false)
      )
    })
  }, [tasks, searchQuery, activeOnly, reviewedIds])

  const buckets = useMemo(() => {
    const running: BotState[] = []
    const review: BotState[] = []
    const queued: BotState[] = []
    const done: BotState[] = []

    for (const t of filteredTasks) {
      if (isTaskActive(t.status)) {
        running.push(t)
      } else if (
        t.status === 'needs_input' ||
        t.pending_approval ||
        (t.status === 'done' &&
          (t.diff_files ?? 0) > 0 &&
          !reviewedIds[t.id])
      ) {
        review.push(t)
      } else if (t.status === 'queued' || t.status === 'idle') {
        queued.push(t)
      } else {
        done.push(t)
      }
    }
    const qTsById = new Map<string, number>()
    const createdTsById = new Map<string, number>()
    for (const bot of filteredTasks) {
      const created = Date.parse(bot.created_at || '') || 0
      createdTsById.set(bot.id, created)
      let qTs = created
      for (let i = bot.steps.length - 1; i >= 0; i--) {
        const s = bot.steps[i]
        if (s.kind === 'user') {
          const ts = Date.parse(s.timestamp || '')
          if (Number.isFinite(ts)) {
            qTs = ts
            break
          }
        }
      }
      qTsById.set(bot.id, qTs)
    }
    const byNewest = (a: BotState, b: BotState) => {
      const ta = qTsById.get(a.id) ?? 0
      const tb = qTsById.get(b.id) ?? 0
      if (tb !== ta) return tb - ta
      return (createdTsById.get(b.id) ?? 0) - (createdTsById.get(a.id) ?? 0)
    }
    running.sort(byNewest)
    review.sort(byNewest)
    queued.sort(byNewest)
    done.sort(byNewest)
    return { running, review, queued, done }
  }, [filteredTasks, reviewedIds])

  const toggleSection = (key: StatusBucket) => {
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault()
    const cleanName = taskName.trim()
    const cleanGoal = taskGoal.trim()
    if (!cleanName || !cleanGoal) return
    onDelegateTask({
      name: cleanName,
      goal: cleanGoal,
      runtime: taskRuntime,
      model: taskModel.trim() || undefined,
      parent_bot_id: parentBot.id,
      repo_path: parentBot.repo_path,
      sandbox_mode: parentBot.sandbox_mode
    })
    setTaskName('')
    setTaskGoal('')
    setShowCreate(false)
  }

  const renderBucketSection = (
    key: StatusBucket,
    title: string,
    icon: React.ReactNode,
    items: BotState[]
  ) => {
    if (items.length === 0) return null
    const collapsed = collapsedSections[key]
    const isRunningBucket = key === 'running'

    return (
      <div key={key} className="mb-4 last:mb-1">
        <button
          type="button"
          onClick={() => toggleSection(key)}
          className="mb-1 flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.03] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.04] dark:hover:text-neutral-100"
        >
          {collapsed ? (
            <ChevronRight className="h-3 w-3 shrink-0 opacity-60" />
          ) : (
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
          )}
          {icon}
          <span className="tracking-tight">{title}</span>
          <span className="rounded-full bg-black/[0.05] px-1.5 py-0.25 font-mono text-[10px] font-normal text-neutral-500 dark:bg-white/[0.07] dark:text-neutral-400">
            {items.length}
          </span>
        </button>

        {!collapsed && (
          <div
            className={
              isRunningBucket
                ? 'ml-[13px] mt-1 flex flex-col gap-1.5 border-l border-black/[0.08] pl-2.5 pr-1 dark:border-white/[0.09]'
                : 'ml-[13px] mt-0.5 flex flex-col gap-0.5 border-l border-black/[0.08] pl-2.5 pr-1 dark:border-white/[0.09]'
            }
          >
            {items.map((task) => {
              const isActiveInStage = activeBotId === task.id
              const isDoneRow = key === 'done'
              const isReviewRow = key === 'review'
              const relTime = formatRelativeTime(task.updated_at || task.created_at)

              if (isRunningBucket) {
                return (
                  <div
                    key={task.id}
                    onClick={() => onOpenFullTask(task.id)}
                    title="Open task in full view (pins to left sidebar tree)"
                    className={`group flex cursor-pointer items-start justify-between gap-2.5 rounded-xl border px-3 py-2.5 transition-all ${
                      isActiveInStage
                        ? 'border-neutral-900/20 bg-neutral-950/[0.04] shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-white/20 dark:bg-white/[0.07]'
                        : 'border-black/[0.07] bg-[#FAFAFA] hover:border-black/[0.14] hover:bg-white dark:border-white/[0.08] dark:bg-[#111114] dark:hover:border-white/[0.16] dark:hover:bg-[#151519]'
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
                        <TaskStatusIcon status={task.status} className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <RuntimeIcon
                            runtime={task.runtime}
                            className="h-3 w-3 shrink-0"
                          />
                          <span className="truncate text-[12px] font-semibold text-neutral-950 dark:text-neutral-50">
                            {task.name}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                          {task.pending_approval?.prompt ||
                            task.summary ||
                            task.goal}
                        </p>
                      </div>
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex h-5 shrink-0 items-center gap-1"
                    >
                      {task.model && (
                        <span className="max-w-[96px] truncate font-mono text-[10px] leading-none text-neutral-400 group-hover:hidden dark:text-neutral-500">
                          {task.model}
                        </span>
                      )}
                      <div className="hidden h-5 items-center gap-0.5 group-hover:flex">
                        <button
                          type="button"
                          onClick={() => onStopTask(task.id)}
                          className="flex h-5 w-5 items-center justify-center rounded-md text-neutral-400 hover:bg-rose-500/10 hover:text-rose-500"
                          title="Stop task"
                        >
                          <Square className="h-2.5 w-2.5 fill-current" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveTask(task.id)}
                          className="flex h-5 w-5 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-700 dark:hover:bg-white/[0.08] dark:hover:text-neutral-200"
                          title="Remove task"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                )
              }

              return (
                <React.Fragment key={task.id}>
                <div
                  onClick={() => onOpenFullTask(task.id)}
                  title="Open task in full view (pins to left sidebar tree)"
                  style={{
                    contentVisibility: 'auto',
                    containIntrinsicSize: '0 36px',
                    contain: 'layout paint style'
                  }}
                  className={`group flex cursor-pointer justify-between gap-2 rounded-lg px-2 transition-colors ${
                    isDoneRow ? 'items-center py-1.5' : 'items-start py-2'
                  } ${
                    isActiveInStage
                      ? 'bg-black/[0.06] dark:bg-white/[0.08]'
                      : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <div
                    className={`flex min-w-0 flex-1 gap-2 ${
                      isDoneRow ? 'items-center' : 'items-start'
                    }`}
                  >
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center ${
                        isDoneRow ? '' : 'mt-0.5'
                      }`}
                    >
                      {isReviewRow ? (
                        <CircleDot className="h-3.5 w-3.5 text-sky-500" />
                      ) : isDoneRow ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-neutral-300 dark:text-neutral-600" />
                      ) : (
                        <TaskStatusIcon
                          status={task.status}
                          className="h-3.5 w-3.5"
                        />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <RuntimeIcon
                          runtime={task.runtime}
                          className={`h-3 w-3 shrink-0 ${
                            isDoneRow ? 'opacity-65' : ''
                          }`}
                        />
                        <span
                          className={`truncate text-[12px] ${
                            isActiveInStage
                              ? 'font-semibold text-neutral-950 dark:text-neutral-50'
                              : isDoneRow
                                ? 'text-neutral-700 group-hover:text-neutral-950 dark:text-neutral-300 dark:group-hover:text-neutral-100'
                                : 'font-medium text-neutral-900 dark:text-neutral-100'
                          }`}
                        >
                          {task.name}
                        </span>
                        {task.depends_on.length > 0 && (
                          <span className="shrink-0 rounded bg-black/[0.05] px-1 text-[9px] text-neutral-500 dark:bg-white/[0.07] dark:text-neutral-400">
                            Dep
                          </span>
                        )}
                      </div>
                      {!isDoneRow && (
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                          {task.pending_approval?.prompt ||
                            task.summary ||
                            task.goal}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Right-side metadata (flush right, fixed height to prevent hover bounce) */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className={`flex h-5 shrink-0 items-center gap-1.5 ${
                      isDoneRow ? '' : 'pt-0.5'
                    }`}
                  >
                    {isReviewRow ? (
                      task.pending_approval ? (
                        <button
                          type="button"
                          onClick={() => onRespondApproval(task.id, true)}
                          className="inline-flex h-5 items-center gap-1 rounded-full border border-black/[0.08] bg-white px-2 text-[10.5px] font-medium leading-none text-neutral-700 transition-colors hover:bg-neutral-950 hover:text-white dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-200 dark:hover:bg-neutral-100 dark:hover:text-neutral-950"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                          Allow
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setReviewedIds((prev) => ({
                              ...prev,
                              [task.id]: true
                            }))
                          }
                          className="inline-flex h-5 items-center gap-1 rounded-full border border-black/[0.08] bg-white px-2 text-[10.5px] font-medium leading-none text-neutral-600 transition-colors hover:border-neutral-900 hover:text-neutral-950 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300 dark:hover:border-neutral-200 dark:hover:text-white"
                          title="Mark reviewed"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                          Done
                        </button>
                      )
                    ) : (
                      <div className="flex h-5 items-center gap-2 group-hover:hidden">
                        {task.model && (
                          <span
                            className="hidden max-w-[112px] truncate font-mono text-[10px] leading-none text-neutral-400 sm:inline dark:text-neutral-500"
                            title={task.model}
                          >
                            {task.model}
                          </span>
                        )}
                        {relTime && (
                          <span className="w-7 text-right font-mono text-[10px] leading-none text-neutral-300 dark:text-neutral-600">
                            {relTime}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="hidden h-5 items-center gap-0.5 group-hover:flex">
                      {onReuseTask && isDoneRow && (
                        <button
                          type="button"
                          onClick={() => {
                            setReuseTargetId((cur) =>
                              cur === task.id ? null : task.id
                            )
                            setReusePrompt('')
                          }}
                          className="flex h-5 w-5 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-950 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                          title="Reuse this task & resume its session for follow-up work"
                        >
                          <CornerDownRight className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveTask(task.id)}
                        className="flex h-5 w-5 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-700 dark:hover:bg-white/[0.08] dark:hover:text-neutral-200"
                        title="Remove task"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
                {reuseTargetId === task.id && onReuseTask && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault()
                      const text = reusePrompt.trim()
                      if (!text || reuseBusy) return
                      setReuseBusy(true)
                      try {
                        await onReuseTask(task.id, text)
                        setReuseTargetId(null)
                        setReusePrompt('')
                      } finally {
                        setReuseBusy(false)
                      }
                    }}
                    className="mx-2 mb-1.5 flex items-center gap-1.5 rounded-lg border border-black/[0.09] bg-[#FAFAFA] px-2 py-1.5 dark:border-white/[0.1] dark:bg-[#111114]"
                  >
                    <CornerDownRight className="h-3 w-3 shrink-0 text-neutral-400" />
                    <input
                      value={reusePrompt}
                      onChange={(e) => setReusePrompt(e.target.value)}
                      placeholder={`Follow up on ${task.name} (reuses session)…`}
                      autoFocus
                      className="min-w-0 flex-1 bg-transparent text-[11px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
                    />
                    <button
                      type="submit"
                      disabled={!reusePrompt.trim() || reuseBusy}
                      className="rounded bg-neutral-950 px-2 py-0.5 text-[10px] font-medium text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950"
                    >
                      {reuseBusy ? '…' : 'Send'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setReuseTargetId(null)}
                      className="text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </form>
                )}
                </React.Fragment>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-white dark:bg-[#09090B]">
      {/* Search, Filter & Dispatch Strip */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-black/[0.05] px-3 py-2 dark:border-white/[0.06]">
        <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-black/[0.07] bg-[#FAFAFA] px-2.5 transition-colors focus-within:border-neutral-900/30 focus-within:bg-white dark:border-white/[0.08] dark:bg-[#0F0F12] dark:focus-within:border-white/25 dark:focus-within:bg-[#141417]">
          <Search className="h-3 w-3 shrink-0 text-neutral-400" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search tasks…"
            className="min-w-0 flex-1 bg-transparent text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setActiveOnly((v) => !v)}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors ${
            activeOnly
              ? 'border-neutral-900 bg-neutral-950 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-950'
              : 'border-black/[0.07] bg-[#FAFAFA] text-neutral-500 hover:bg-white hover:text-neutral-900 dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-400 dark:hover:bg-[#18181B] dark:hover:text-neutral-100'
          }`}
          title={activeOnly ? 'Showing open tasks' : 'Filter open tasks only'}
        >
          <Filter className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors ${
            showCreate
              ? 'border-neutral-900 bg-neutral-950 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-950'
              : 'border-black/[0.07] bg-[#FAFAFA] text-neutral-600 hover:bg-white hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-300 dark:hover:bg-[#18181B] dark:hover:text-neutral-100'
          }`}
          title="Dispatch new task under this Bot"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Quick Delegate Task Form */}
      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="flex shrink-0 flex-col gap-2 border-b border-black/[0.06] bg-[#FAFAFA] p-3 dark:border-white/[0.08] dark:bg-[#0F0F12]"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
            <span>New Task under {parentBot.name}</span>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            value={taskName}
            onChange={(e) => setTaskName(e.target.value)}
            placeholder="Task name (e.g. write-auth-tests)"
            className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:outline-none dark:border-white/[0.1] dark:bg-[#09090B] dark:text-neutral-100 dark:focus:border-neutral-300"
            required
          />
          <textarea
            rows={2}
            value={taskGoal}
            onChange={(e) => setTaskGoal(e.target.value)}
            placeholder="Describe what this sub-agent task should accomplish…"
            className="resize-none rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:outline-none dark:border-white/[0.1] dark:bg-[#09090B] dark:text-neutral-100 dark:focus:border-neutral-300"
            required
          />
          <div className="grid grid-cols-2 gap-2">
            <UiSelect
              value={taskRuntime}
              options={availableRuntimes.map((rt) => ({
                value: rt.id,
                label: rt.label
              }))}
              onChange={(val) => {
                const next = val as AgentRuntime
                setTaskRuntime(next)
                setTaskModel('')
              }}
              variant="compact"
              ariaLabel="Task Runtime"
            />
            <UiSelect
              value={taskModel}
              options={[
                { value: '', label: 'Default model' },
                ...modelOptions.map((m) => ({ value: m, label: m }))
              ]}
              onChange={(val) => setTaskModel(val)}
              variant="compact"
              align="right"
              ariaLabel="Task Model"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!taskName.trim() || !taskGoal.trim()}
              className="rounded-lg bg-neutral-950 px-3 py-1 text-[11px] font-medium text-white hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
            >
              Dispatch Task
            </button>
          </div>
        </form>
      )}

      {/* Grouped Status Sections (In Progress / For review / Queued / Done) */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2.5">
        {filteredTasks.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <ListTodo className="mb-2 h-5 w-5 text-neutral-300 dark:text-neutral-700" />
            <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
              {tasks.length === 0
                ? 'No delegated tasks yet'
                : 'No matching tasks'}
            </p>
            <p className="mt-1 text-[11px] text-neutral-400 dark:text-neutral-500">
              {tasks.length === 0
                ? `Tasks spawned by ${parentBot.name} or created via + appear here grouped by status.`
                : 'Try a different search filter.'}
            </p>
          </div>
        ) : (
          <>
            {renderBucketSection(
              'running',
              'In progress',
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-500" />,
              buckets.running
            )}
            {renderBucketSection(
              'review',
              'For review',
              <CircleDot className="h-3.5 w-3.5 shrink-0 text-sky-500" />,
              buckets.review
            )}
            {renderBucketSection(
              'queued',
              'Queued',
              <CircleDashed className="h-3.5 w-3.5 shrink-0 text-neutral-400" />,
              buckets.queued
            )}
            {renderBucketSection(
              'done',
              'Done',
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-neutral-400" />,
              buckets.done
            )}
          </>
        )}
      </div>
    </div>
  )
}

export const TasksInspectorPane = React.memo(TasksInspectorPaneInner)
