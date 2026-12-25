import React, { useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleDashed,
  CircleDot,
  ExternalLink,
  Filter,
  GitBranch,
  ListTodo,
  Loader2,
  PanelRightClose,
  Plus,
  Search,
  Square,
  Trash2,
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
  onInspectTask: (taskId: string) => void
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
  onInspectTask,
  onOpenFullTask,
  onOpenTasksPane,
  onStopTask,
  onRespondApproval
}) => {
  const [expanded, setExpanded] = useState(true)

  const doneCount = tasks.filter((t) => t.status === 'done').length
  const activeCount = tasks.filter((t) => isTaskActive(t.status)).length
  const waitingCount = tasks.filter((t) => t.status === 'needs_input').length

  if (tasks.length === 0) return null

  return (
    <div className="mb-2 overflow-hidden rounded-xl border border-black/[0.08] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#0F0F12]">
      {/* Header strip */}
      <div
        onClick={() => setExpanded((v) => !v)}
        className="flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-[11px] transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
      >
        <div className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
          )}
          {activeCount > 0 ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-500" />
          ) : doneCount === tasks.length ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-neutral-900 dark:text-neutral-200" />
          ) : (
            <ListTodo className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
          )}
          <span className="font-medium text-neutral-900 dark:text-neutral-100">
            Tasks
          </span>
          <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
            {doneCount}/{tasks.length}
          </span>
          {activeCount > 0 && (
            <span className="rounded bg-emerald-500/12 px-1.5 py-0.25 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
              {activeCount} running
            </span>
          )}
          {waitingCount > 0 && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.25 text-[10px] font-medium text-amber-700 dark:text-amber-300">
              {waitingCount} waiting
            </span>
          )}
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

      {/* Expandable checklist */}
      {expanded && (
        <div className="max-h-36 overflow-y-auto border-t border-black/[0.06] px-1.5 py-1 dark:border-white/[0.06]">
          {tasks.map((task) => (
            <div
              key={task.id}
              onClick={() => onInspectTask(task.id)}
              className="group flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-[11px] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <TaskStatusIcon status={task.status} className="h-3 w-3" />
                <span
                  className={`truncate font-medium ${
                    task.status === 'done'
                      ? 'text-neutral-500 dark:text-neutral-400'
                      : 'text-neutral-900 dark:text-neutral-100'
                  }`}
                >
                  {task.name}
                </span>
                <span className="hidden truncate text-[10px] text-neutral-400 sm:inline dark:text-neutral-500">
                  {task.summary || task.goal}
                </span>
              </div>

              <div
                onClick={(e) => e.stopPropagation()}
                className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-neutral-400 dark:text-neutral-500"
              >
                <span className="hidden uppercase md:inline">
                  {task.runtime.replace('_', ' ')}
                  {task.model ? ` · ${task.model}` : ''}
                </span>
                {(task.diff_files ?? 0) > 0 && (
                  <span>
                    <span className="text-emerald-600 dark:text-emerald-400">
                      +{task.diff_additions ?? 0}
                    </span>
                    <span className="text-rose-600 dark:text-rose-400">
                      /{-(task.diff_deletions ?? 0)}
                    </span>
                  </span>
                )}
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
                <button
                  type="button"
                  onClick={() => onOpenFullTask(task.id)}
                  className="rounded p-0.5 text-neutral-400 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 dark:hover:bg-white/[0.1] dark:hover:text-neutral-100"
                  title="Enter task session (pins to sidebar tree)"
                >
                  <ExternalLink className="h-3 w-3" />
                </button>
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
  tasks: BotState[]
  runtimes: RuntimeInfo[]
  selectedTaskId: string | null
  onSelectTask: (taskId: string | null) => void
  onOpenFullTask: (taskId: string) => void
  onDelegateTask: (req: CreateBotRequest) => void
  onSendTaskMessage: (taskId: string, text: string) => void
  onStopTask: (taskId: string) => void
  onRemoveTask: (taskId: string) => void
  onRespondApproval: (taskId: string, approve: boolean) => void
  onClose: () => void
}

type StatusBucket = 'running' | 'review' | 'queued' | 'done'

/**
 * Cursor-style Tasks right sidebar panel:
 * - Tab bar (`✓ Tasks` + `+` new task + close)
 * - Search bar (`Search tasks`) + Active-only filter toggle
 * - Collapsible status buckets: `In Progress`, `For review`, `Queued`, `Done`
 * - Each `For review` row has a crisp `• Done` / `• Allow` pill
 * - Selecting any task shows its live detail drawer + inline reply + `Full View` jump
 */
export const TasksInspectorPane: React.FC<TasksInspectorPaneProps> = ({
  parentBot,
  tasks,
  runtimes,
  selectedTaskId,
  onSelectTask,
  onOpenFullTask,
  onDelegateTask,
  onSendTaskMessage,
  onStopTask,
  onRemoveTask,
  onRespondApproval,
  onClose
}) => {
  const [searchQuery, setSearchQuery] = useState('')
  const [activeOnly, setActiveOnly] = useState(false)
  const [reviewedIds, setReviewedIds] = useState<Record<string, boolean>>({})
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
  const [replyText, setReplyText] = useState('')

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
    return { running, review, queued, done }
  }, [filteredTasks, reviewedIds])

  const activeTask = selectedTaskId
    ? tasks.find((t) => t.id === selectedTaskId) ?? null
    : null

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

  const handleReply = (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeTask || !replyText.trim()) return
    onSendTaskMessage(activeTask.id, replyText.trim())
    setReplyText('')
  }

  const renderBucketSection = (
    key: StatusBucket,
    title: string,
    icon: React.ReactNode,
    items: BotState[]
  ) => {
    if (items.length === 0) return null
    const collapsed = collapsedSections[key]

    return (
      <div key={key} className="mb-2.5">
        <button
          type="button"
          onClick={() => toggleSection(key)}
          className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11.5px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.03] hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-white/[0.04] dark:hover:text-neutral-200"
        >
          {collapsed ? (
            <ChevronRight className="h-3 w-3 shrink-0 opacity-60" />
          ) : (
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
          )}
          {icon}
          <span>{title}</span>
          <span className="font-mono text-[11px] font-normal text-neutral-400 dark:text-neutral-500">
            {items.length}
          </span>
        </button>

        {!collapsed && (
          <div className="mt-0.5 flex flex-col gap-0.5 pl-2">
            {items.map((task) => {
              const isSelected = activeTask?.id === task.id
              const isDoneRow = key === 'done'
              const isReviewRow = key === 'review'

              return (
                <div
                  key={task.id}
                  onClick={() =>
                    onSelectTask(isSelected ? null : task.id)
                  }
                  className={`group flex cursor-pointer items-start justify-between gap-2 rounded-lg px-2.5 py-2 transition-colors ${
                    isSelected
                      ? 'bg-black/[0.06] dark:bg-white/[0.08]'
                      : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    <div className="mt-0.5">
                      {isReviewRow ? (
                        <CircleDot className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                      ) : isDoneRow ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
                      ) : (
                        <TaskStatusIcon
                          status={task.status}
                          className="h-3.5 w-3.5"
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`truncate text-xs ${
                            isDoneRow
                              ? 'text-neutral-600 dark:text-neutral-400'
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

                  {/* Right-side Cursor-style action pill / model chip */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="flex shrink-0 items-center gap-1"
                  >
                    {isReviewRow ? (
                      task.pending_approval ? (
                        <button
                          type="button"
                          onClick={() => onRespondApproval(task.id, true)}
                          className="inline-flex items-center gap-1 rounded-full border border-black/[0.08] bg-white px-2 py-0.5 text-[10.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-950 hover:text-white dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-200 dark:hover:bg-neutral-100 dark:hover:text-neutral-950"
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
                          className="inline-flex items-center gap-1 rounded-full border border-black/[0.08] bg-white px-2 py-0.5 text-[10.5px] font-medium text-neutral-600 transition-colors hover:border-neutral-900 hover:text-neutral-950 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300 dark:hover:border-neutral-200 dark:hover:text-white"
                          title="Mark reviewed"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                          Done
                        </button>
                      )
                    ) : isTaskActive(task.status) ? (
                      <button
                        type="button"
                        onClick={() => onStopTask(task.id)}
                        className="rounded p-1 text-neutral-400 opacity-0 transition-opacity hover:bg-rose-500/10 hover:text-rose-500 group-hover:opacity-100"
                        title="Stop task"
                      >
                        <Square className="h-2.5 w-2.5 fill-current" />
                      </button>
                    ) : task.model ? (
                      <span className="hidden rounded border border-black/[0.07] bg-white px-1.5 py-0.5 font-mono text-[9.5px] text-neutral-500 sm:inline dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-400">
                        {task.model}
                      </span>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => onOpenFullTask(task.id)}
                      className="rounded p-1 text-neutral-400 opacity-0 transition-opacity hover:bg-black/[0.06] hover:text-neutral-900 group-hover:opacity-100 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                      title="Enter task session (pins to left sidebar tree)"
                    >
                      <ExternalLink className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveTask(task.id)}
                      className="rounded p-1 text-neutral-400 opacity-0 transition-opacity hover:bg-black/[0.06] hover:text-rose-500 group-hover:opacity-100 dark:hover:bg-white/[0.08]"
                      title="Delete task"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-white dark:bg-[#09090B]">
      {/* Cursor-style Top Tab Bar (`✓ Tasks` + `+` + Close) */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] bg-[#FAFAFA] px-2.5 dark:border-white/[0.08] dark:bg-[#0F0F12]">
        <div className="flex items-center gap-1">
          <div className="flex items-center gap-1.5 rounded-lg bg-black/[0.05] px-2.5 py-1 text-xs font-medium text-neutral-900 dark:bg-white/[0.08] dark:text-neutral-100">
            <Check className="h-3.5 w-3.5 opacity-80" />
            <span>Tasks</span>
            <span className="font-mono text-[10px] text-neutral-500 dark:text-neutral-400">
              {tasks.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
              showCreate
                ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
                : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.07] dark:hover:text-neutral-100'
            }`}
            title="Dispatch new task under this Bot"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-700 dark:hover:bg-white/[0.08] dark:hover:text-neutral-200"
          title="Close Tasks panel"
        >
          <PanelRightClose className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Search & Filter Strip */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-black/[0.05] px-3 py-2 dark:border-white/[0.06]">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-2.5 py-1 dark:border-white/[0.08] dark:bg-[#0F0F12]">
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
              : 'border-black/[0.08] bg-white text-neutral-500 hover:text-neutral-900 dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-400 dark:hover:text-neutral-100'
          }`}
          title={activeOnly ? 'Showing open tasks' : 'Filter open tasks only'}
        >
          <Filter className="h-3 w-3" />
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
            <select
              value={taskRuntime}
              onChange={(e) => {
                const next = e.target.value as AgentRuntime
                setTaskRuntime(next)
                setTaskModel('')
              }}
              className="rounded-lg border border-black/[0.1] bg-white px-2 py-1.5 text-[11px] text-neutral-800 dark:border-white/[0.1] dark:bg-[#09090B] dark:text-neutral-200"
            >
              {availableRuntimes.map((rt) => (
                <option key={rt.id} value={rt.id}>
                  {rt.label}
                </option>
              ))}
            </select>
            <select
              value={taskModel}
              onChange={(e) => setTaskModel(e.target.value)}
              className="rounded-lg border border-black/[0.1] bg-white px-2 py-1.5 text-[11px] text-neutral-800 dark:border-white/[0.1] dark:bg-[#09090B] dark:text-neutral-200"
            >
              <option value="">Default model</option>
              {modelOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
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

      {/* Collapsible Selected Task Live Detail Drawer */}
      {activeTask && (
        <div className="flex max-h-[46%] shrink-0 flex-col border-t border-black/[0.08] bg-[#FAFAFA] dark:border-white/[0.1] dark:bg-[#0F0F12]">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] bg-white px-3 py-2 dark:border-white/[0.08] dark:bg-[#141417]">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <TaskStatusIcon
                  status={activeTask.status}
                  className="h-3.5 w-3.5"
                />
                <span className="truncate text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                  {activeTask.name}
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-neutral-400">
                <span className="uppercase">
                  {activeTask.runtime.replace('_', ' ')}
                  {activeTask.model ? ` · ${activeTask.model}` : ''}
                </span>
                {activeTask.branch && (
                  <span className="inline-flex items-center gap-0.5">
                    <GitBranch className="h-2.5 w-2.5" />
                    {activeTask.branch}
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => onOpenFullTask(activeTask.id)}
                className="flex items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 py-1 text-[10px] font-medium text-neutral-700 hover:bg-black/[0.04] dark:border-white/[0.1] dark:bg-[#0F0F12] dark:text-neutral-200 dark:hover:bg-white/[0.08]"
                title="Open full task session (pins to left sidebar)"
              >
                <ExternalLink className="h-2.5 w-2.5" />
                Full View
              </button>
              <button
                type="button"
                onClick={() => onSelectTask(null)}
                className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-700 dark:hover:bg-white/[0.08]"
                title="Close detail"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5">
            <div className="flex flex-col gap-1.5">
              {activeTask.goal && (
                <div className="rounded-lg border border-black/[0.06] bg-white px-2.5 py-1.5 text-[11px] text-neutral-700 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-300">
                  <span className="font-medium text-neutral-400">Goal: </span>
                  {activeTask.goal}
                </div>
              )}
              {activeTask.steps.slice(-4).map((step) => (
                <div
                  key={step.id}
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] leading-relaxed ${
                    step.kind === 'user'
                      ? 'ml-6 bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-950'
                      : 'border border-black/[0.06] bg-white text-neutral-700 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-300'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{step.text}</p>
                </div>
              ))}
              {activeTask.pending_approval && (
                <div className="rounded-lg border border-amber-300/80 bg-amber-50/80 p-2 dark:border-amber-500/30 dark:bg-amber-500/10">
                  <div className="flex items-center gap-1 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="h-3 w-3" />
                    Approval Required
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-amber-900 dark:text-amber-200">
                    {activeTask.pending_approval.prompt}
                  </p>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onRespondApproval(activeTask.id, true)}
                      className="flex items-center gap-1 rounded bg-neutral-950 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-neutral-100 dark:text-neutral-950"
                    >
                      <Check className="h-3 w-3" />
                      Allow
                    </button>
                    <button
                      type="button"
                      onClick={() => onRespondApproval(activeTask.id, false)}
                      className="flex items-center gap-1 rounded border border-black/10 bg-white px-2 py-0.5 text-[10px] font-medium text-neutral-700 dark:border-white/10 dark:bg-[#141417] dark:text-neutral-300"
                    >
                      <X className="h-3 w-3" />
                      Deny
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <form
            onSubmit={handleReply}
            className="flex shrink-0 items-center gap-1.5 border-t border-black/[0.06] bg-white p-2 dark:border-white/[0.08] dark:bg-[#141417]"
          >
            <input
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder={`Reply to ${activeTask.name}…`}
              className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-2.5 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:outline-none dark:border-white/[0.1] dark:bg-[#09090B] dark:text-neutral-100 dark:focus:border-neutral-300"
            />
            <button
              type="submit"
              disabled={!replyText.trim()}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-neutral-950 text-white hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
              title="Send message to task"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      )}
    </div>
  )
}
