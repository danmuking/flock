import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { SPRING_SNAPPY } from '../utils/motion'
import {
  AlertCircle,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X
} from 'lucide-react'
import type {
  JobItem,
  JobPriority,
  JobProviderDescriptor,
  JobsListResponse,
  JobSourceConfig,
  JobSourceError,
  JobStatus
} from '../types/protocol'

interface DispatchTargetBotOption {
  id: string
  name: string
  status: string
  node_id?: string | null
}

interface JobsDrawerProps {
  open: boolean
  activeBotId?: string | null
  activeRepoPath?: string | null
  availableBots?: DispatchTargetBotOption[]
  onFetchJobs: () => Promise<JobsListResponse>
  onCreateJob: (req: {
    title: string
    description?: string
    priority?: JobPriority
    labels?: string[]
  }) => Promise<JobItem>
  onUpdateJob: (
    id: string,
    req: {
      status?: JobStatus
      priority?: JobPriority
      title?: string
      description?: string
      labels?: string[]
    }
  ) => Promise<JobItem>
  onDeleteJob: (id: string) => Promise<void>
  onDispatchJob: (
    job: JobItem,
    opts?: {
      parent_bot_id?: string | null
      target_bot_id?: string | null
      repo_path?: string | null
    }
  ) => Promise<{ botId?: string; reused?: boolean }>
  onCreateJobSource: (req: {
    kind: string
    name: string
    enabled?: boolean
    config: Record<string, unknown>
  }) => Promise<JobSourceConfig>
  onUpdateJobSource: (
    id: string,
    req: { enabled?: boolean; name?: string }
  ) => Promise<JobSourceConfig>
  onDeleteJobSource: (id: string) => Promise<void>
  onSelectBot?: (botId: string) => void
  onClose: () => void
}

const PRIORITY_DOT: Record<JobPriority, string> = {
  high: 'bg-rose-500',
  normal: 'bg-neutral-300 dark:bg-neutral-600',
  low: 'bg-sky-400'
}

function statusDotClass(status: string): string {
  switch (status) {
    case 'coding':
    case 'thinking':
    case 'inspecting_ui':
      return 'bg-sky-500'
    case 'done':
      return 'bg-emerald-500'
    case 'error':
      return 'bg-rose-500'
    case 'needs_input':
      return 'bg-amber-500'
    default:
      return 'bg-neutral-400'
  }
}

export const JobsDrawer: React.FC<JobsDrawerProps> = ({
  open,
  activeBotId,
  activeRepoPath,
  availableBots = [],
  onFetchJobs,
  onCreateJob,
  onUpdateJob,
  onDeleteJob,
  onDispatchJob,
  onCreateJobSource,
  onUpdateJobSource,
  onDeleteJobSource,
  onSelectBot,
  onClose
}) => {
  const [view, setView] = useState<'jobs' | 'sources'>('jobs')
  const [loading, setLoading] = useState(false)
  const [jobs, setJobs] = useState<JobItem[]>([])
  const [sources, setSources] = useState<JobSourceConfig[]>([])
  const [providers, setProviders] = useState<JobProviderDescriptor[]>([])
  const [errors, setErrors] = useState<JobSourceError[]>([])
  const [statusFilter, setStatusFilter] = useState<'all' | JobStatus>('all')
  const [priorityFilter, setPriorityFilter] = useState<'all' | JobPriority>('all')
  const [sourceFilter, setSourceFilter] = useState<string>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [dispatchTargetBotId, setDispatchTargetBotId] = useState<string>('')
  const [newTitle, setNewTitle] = useState('')
  const [newDescription, setNewDescription] = useState('')
  const [showNewDesc, setShowNewDesc] = useState(false)
  const [newPriority, setNewPriority] = useState<JobPriority>('normal')
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editLabels, setEditLabels] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [bannerError, setBannerError] = useState<string | null>(null)

  const botById = useMemo(() => {
    const map = new Map<string, DispatchTargetBotOption>()
    for (const b of availableBots) map.set(b.id, b)
    return map
  }, [availableBots])

  const idleBots = useMemo(
    () =>
      availableBots.filter(
        (b) =>
          b.status !== 'thinking' &&
          b.status !== 'coding' &&
          b.status !== 'inspecting_ui'
      ),
    [availableBots]
  )

  // New pluggable source form state
  const [sourceKind, setSourceKind] = useState<'github' | 'webhook'>('github')
  const [sourceName, setSourceName] = useState('')
  const [sourceRepo, setSourceRepo] = useState('')
  const [sourceUrl, setSourceUrl] = useState('')
  const [sourceTokenEnv, setSourceTokenEnv] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setBannerError(null)
    try {
      const res = await onFetchJobs()
      setJobs(res.jobs)
      setSources(res.sources)
      setProviders(res.providers)
      setErrors(res.errors)
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to load jobs')
    } finally {
      setLoading(false)
    }
  }, [onFetchJobs])

  useEffect(() => {
    if (open) {
      void load()
    }
  }, [open, load])

  // Esc collapses expanded job detail first, otherwise closes drawer
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmDeleteId) {
          setConfirmDeleteId(null)
        } else if (expandedJobId) {
          setExpandedJobId(null)
        } else {
          onClose()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, expandedJobId, confirmDeleteId, onClose])

  const statusCounts = useMemo(() => {
    let todo = 0
    let in_progress = 0
    let done = 0
    for (const j of jobs) {
      if (sourceFilter !== 'all' && j.source_id !== sourceFilter) continue
      if (j.status === 'todo') todo += 1
      else if (j.status === 'in_progress') in_progress += 1
      else done += 1
    }
    return { all: todo + in_progress + done, todo, in_progress, done }
  }, [jobs, sourceFilter])

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return jobs.filter((j) => {
      if (statusFilter !== 'all' && j.status !== statusFilter) return false
      if (priorityFilter !== 'all' && j.priority !== priorityFilter) return false
      if (sourceFilter !== 'all' && j.source_id !== sourceFilter) return false
      if (q) {
        const hay = [
          j.title,
          j.description,
          j.source_name,
          j.external_id ?? '',
          ...j.labels
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [jobs, statusFilter, priorityFilter, sourceFilter, searchQuery])

  const openCount = useMemo(
    () => jobs.filter((j) => j.status !== 'done').length,
    [jobs]
  )

  const toggleExpandJob = (job: JobItem) => {
    if (expandedJobId === job.id) {
      setExpandedJobId(null)
      return
    }
    setExpandedJobId(job.id)
    setEditTitle(job.title)
    setEditDescription(job.description)
    setEditLabels(job.labels.join(', '))
    setConfirmDeleteId(null)
  }

  const handleAddJob = async (e: React.FormEvent) => {
    e.preventDefault()
    const title = newTitle.trim()
    if (!title) return
    setBusyId('create')
    setBannerError(null)
    try {
      const created = await onCreateJob({
        title,
        description: newDescription.trim() || undefined,
        priority: newPriority
      })
      setJobs((prev) => [created, ...prev])
      setNewTitle('')
      setNewDescription('')
      setShowNewDesc(false)
      setNewPriority('normal')
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to create job')
    } finally {
      setBusyId(null)
    }
  }

  const handleSaveEdit = async (job: JobItem) => {
    if (!job.writable) return
    const title = editTitle.trim()
    if (!title) return
    const labels = editLabels
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    setBusyId(job.id)
    setBannerError(null)
    try {
      const updated = await onUpdateJob(job.id, {
        title,
        description: editDescription.trim(),
        labels
      })
      setJobs((prev) => prev.map((x) => (x.id === job.id ? updated : x)))
      setExpandedJobId(null)
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to save job')
    } finally {
      setBusyId(null)
    }
  }

  const handleUpdateField = async (
    job: JobItem,
    patch: { status?: JobStatus; priority?: JobPriority }
  ) => {
    if (!job.writable) return
    setBusyId(job.id)
    setBannerError(null)
    try {
      const updated = await onUpdateJob(job.id, patch)
      setJobs((prev) => prev.map((x) => (x.id === job.id ? updated : x)))
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to update job')
    } finally {
      setBusyId(null)
    }
  }

  const handleToggleDone = async (job: JobItem) => {
    const nextStatus: JobStatus = job.status === 'done' ? 'todo' : 'done'
    await handleUpdateField(job, { status: nextStatus })
  }

  const handleDeleteJob = async (job: JobItem) => {
    if (!job.writable) return
    if (confirmDeleteId !== job.id) {
      setConfirmDeleteId(job.id)
      return
    }
    setBusyId(job.id)
    setConfirmDeleteId(null)
    try {
      await onDeleteJob(job.id)
      setJobs((prev) => prev.filter((x) => x.id !== job.id))
      if (expandedJobId === job.id) setExpandedJobId(null)
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to delete job')
    } finally {
      setBusyId(null)
    }
  }

  const handleDispatch = async (job: JobItem) => {
    setBusyId(job.id)
    setBannerError(null)
    try {
      const res = await onDispatchJob(job, {
        parent_bot_id: activeBotId ?? null,
        target_bot_id: dispatchTargetBotId || null,
        repo_path: activeRepoPath ?? null
      })
      if (job.writable) {
        setJobs((prev) =>
          prev.map((x) =>
            x.id === job.id
              ? {
                  ...x,
                  status: 'in_progress',
                  linked_bot_id: res.botId ?? x.linked_bot_id
                }
              : x
          )
        )
      }
      if (res.botId && onSelectBot) {
        onSelectBot(res.botId)
        onClose()
      }
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : 'Failed to dispatch job to Bot'
      )
    } finally {
      setBusyId(null)
    }
  }

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault()
    const name = sourceName.trim()
    if (!name) return
    setBusyId('add-source')
    setBannerError(null)
    try {
      const config =
        sourceKind === 'github'
          ? { repo: sourceRepo.trim(), limit: 30 }
          : {
              url: sourceUrl.trim(),
              ...(sourceTokenEnv.trim() ? { token_env: sourceTokenEnv.trim() } : {})
            }
      await onCreateJobSource({ kind: sourceKind, name, enabled: true, config })
      setSourceName('')
      setSourceRepo('')
      setSourceUrl('')
      setSourceTokenEnv('')
      await load()
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to add source')
    } finally {
      setBusyId(null)
    }
  }

  if (!open) return null

  return (
    <div
      className="flock-backdrop-in fixed inset-0 z-50 flex justify-end bg-black/25 dark:bg-black/50"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flock-drawer-in flex h-full w-full max-w-[580px] flex-col border-l border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.1] dark:bg-[#0D0D10]"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] px-4 py-3 dark:border-white/[0.07]">
          <div className="flex items-center gap-2.5">
            <CheckSquare className="h-4 w-4 text-neutral-800 dark:text-neutral-200" />
            <h2 className="text-sm font-semibold text-neutral-950 dark:text-neutral-100">
              Jobs
            </h2>
            <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400">
              {openCount} open
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="inline-flex rounded-lg bg-black/[0.045] p-0.5 dark:bg-white/[0.06]">
              <button
                type="button"
                onClick={() => setView('jobs')}
                className={`flock-press relative rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  view === 'jobs'
                    ? 'text-neutral-950 dark:text-neutral-100'
                    : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
                }`}
              >
                {view === 'jobs' && (
                  <motion.span
                    layoutId="jobs-view-pill"
                    transition={SPRING_SNAPPY}
                    className="pointer-events-none absolute inset-0 rounded-md bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-[#19191E]"
                  />
                )}
                <span className="relative z-10">Todo</span>
              </button>
              <button
                type="button"
                onClick={() => setView('sources')}
                className={`flock-press relative inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  view === 'sources'
                    ? 'text-neutral-950 dark:text-neutral-100'
                    : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
                }`}
              >
                {view === 'sources' && (
                  <motion.span
                    layoutId="jobs-view-pill"
                    transition={SPRING_SNAPPY}
                    className="pointer-events-none absolute inset-0 rounded-md bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-[#19191E]"
                  />
                )}
                <Plug className="relative z-10 h-3 w-3" />
                <span className="relative z-10">Providers</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void load()}
              className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
              title="Refresh jobs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
              title="Close (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Error banner */}
        {(bannerError || errors.length > 0) && (
          <div className="flex flex-col gap-1 border-b border-rose-500/20 bg-rose-500/[0.06] px-4 py-2 text-[11px] text-rose-700 dark:text-rose-300">
            {bannerError && (
              <div className="flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{bannerError}</span>
              </div>
            )}
            {errors.map((err) => (
              <div key={err.source_id} className="flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <strong>{err.source_name}:</strong> {err.message}
                </span>
              </div>
            ))}
          </div>
        )}

        {view === 'jobs' ? (
          <>
            {idleBots.length > 0 && (
              <div className="flex items-center justify-between gap-2 border-b border-black/[0.06] bg-[#FAFAFA] px-4 py-1.5 text-[11px] dark:border-white/[0.06] dark:bg-[#0F0F12]">
                <span className="text-neutral-500 dark:text-neutral-400">
                  Dispatch target
                </span>
                <select
                  value={dispatchTargetBotId}
                  onChange={(e) => setDispatchTargetBotId(e.target.value)}
                  className="max-w-[240px] truncate rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[11px] text-neutral-800 outline-none dark:border-white/[0.1] dark:bg-[#17171A] dark:text-neutral-200"
                  aria-label="Dispatch target"
                >
                  <option value="">New Worker Bot</option>
                  {idleBots.map((b) => (
                    <option key={b.id} value={b.id}>
                      Reuse: {b.name}
                      {b.node_id && b.node_id !== 'hub' ? ` (${b.node_id})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Quick-add Todo */}
            <form
              onSubmit={(e) => void handleAddJob(e)}
              className="flex shrink-0 flex-col gap-1.5 border-b border-black/[0.06] px-4 py-2.5 dark:border-white/[0.07]"
            >
              <div className="flex items-center gap-2">
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Add a todo / job and press Enter…"
                  className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-3 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:bg-white focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-100 dark:focus:border-white/30"
                />
                <button
                  type="button"
                  onClick={() => setShowNewDesc((v) => !v)}
                  title="Add description"
                  className={`flex h-7 items-center rounded-lg border px-2 text-[10.5px] transition-colors ${
                    showNewDesc
                      ? 'border-neutral-900/20 bg-black/[0.06] text-neutral-900 dark:border-white/20 dark:bg-white/[0.1] dark:text-white'
                      : 'border-black/[0.08] bg-white text-neutral-500 hover:bg-black/[0.03] dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-400'
                  }`}
                >
                  Details
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setNewPriority((p) =>
                      p === 'normal' ? 'high' : p === 'high' ? 'low' : 'normal'
                    )
                  }
                  title={`Priority: ${newPriority} (click to cycle)`}
                  className="flex h-7 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-2 text-[10.5px] font-medium capitalize text-neutral-600 hover:bg-black/[0.03] dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-300"
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DOT[newPriority]}`} />
                  {newPriority}
                </button>
                <button
                  type="submit"
                  disabled={!newTitle.trim() || busyId === 'create'}
                  className="flock-press inline-flex h-7 items-center gap-1 rounded-lg bg-neutral-950 px-2.5 text-[11px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>
              {showNewDesc && (
                <textarea
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  rows={2}
                  placeholder="Optional details / acceptance criteria…"
                  className="w-full resize-none rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-3 py-1.5 text-[11.5px] text-neutral-800 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:bg-white focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-200 dark:focus:border-white/30"
                />
              )}
            </form>

            {/* Search & Filters */}
            <div className="flex shrink-0 flex-col gap-1.5 border-b border-black/[0.05] px-4 py-2 text-[11px] dark:border-white/[0.06]">
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-neutral-400" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search title, description, labels…"
                    className="w-full rounded-md border border-black/[0.07] bg-[#FAFAFA] py-1 pl-7 pr-2 text-[11px] text-neutral-800 placeholder:text-neutral-400 focus:border-neutral-900/25 focus:bg-white focus:outline-none dark:border-white/[0.08] dark:bg-[#141418] dark:text-neutral-200"
                  />
                </div>
                <select
                  value={priorityFilter}
                  onChange={(e) =>
                    setPriorityFilter(e.target.value as 'all' | JobPriority)
                  }
                  aria-label="Filter by priority"
                  className="rounded-md border border-black/[0.08] bg-white px-2 py-1 text-[10.5px] text-neutral-600 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-300"
                >
                  <option value="all">All priorities</option>
                  <option value="high">High</option>
                  <option value="normal">Normal</option>
                  <option value="low">Low</option>
                </select>
                {sources.length > 1 && (
                  <select
                    value={sourceFilter}
                    onChange={(e) => setSourceFilter(e.target.value)}
                    aria-label="Filter by source"
                    className="rounded-md border border-black/[0.08] bg-white px-2 py-1 text-[10.5px] text-neutral-600 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-300"
                  >
                    <option value="all">All sources</option>
                    {sources.map((src) => (
                      <option key={src.id} value={src.id}>
                        {src.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="flex items-center gap-1">
                {(['all', 'todo', 'in_progress', 'done'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setStatusFilter(s)}
                    className={`flock-press relative inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors ${
                      statusFilter === s
                        ? 'font-medium text-neutral-950 dark:text-white'
                        : 'text-neutral-500 hover:bg-black/[0.04] dark:text-neutral-400 dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    {statusFilter === s && (
                      <motion.span
                        layoutId="jobs-status-pill"
                        transition={SPRING_SNAPPY}
                        className="pointer-events-none absolute inset-0 rounded-md bg-black/[0.07] dark:bg-white/[0.1]"
                      />
                    )}
                    <span className="relative z-10">
                      {s === 'all'
                        ? 'All'
                        : s === 'todo'
                          ? 'Todo'
                          : s === 'in_progress'
                            ? 'In progress'
                            : 'Done'}
                    </span>
                    <span className="relative z-10 font-mono text-[9.5px] opacity-65">
                      {statusCounts[s]}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Job list */}
            <div className="flex-1 overflow-y-auto px-3 py-2">
              {loading && jobs.length === 0 ? (
                <div className="flex items-center justify-center py-12 text-xs text-neutral-400">
                  <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                  Loading jobs…
                </div>
              ) : filteredJobs.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-14 text-center">
                  <CheckSquare className="mb-2 h-5 w-5 text-neutral-300 dark:text-neutral-700" />
                  <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    {searchQuery.trim()
                      ? 'No matching jobs'
                      : 'No jobs here yet'}
                  </p>
                  <p className="mt-1 text-[11px] text-neutral-400">
                    {searchQuery.trim()
                      ? 'Try clearing your search or filters.'
                      : 'Add a local todo above or connect an external platform in Providers.'}
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {filteredJobs.map((job) => {
                    const isDone = job.status === 'done'
                    const isBusy = busyId === job.id
                    const isExpanded = expandedJobId === job.id
                    const linkedBot = job.linked_bot_id
                      ? botById.get(job.linked_bot_id)
                      : undefined
                    return (
                      <div
                        key={job.id}
                        className={`group rounded-lg transition-colors ${
                          isExpanded
                            ? 'bg-black/[0.03] dark:bg-white/[0.04]'
                            : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.035]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2 px-2 py-2">
                          <div className="flex min-w-0 flex-1 items-start gap-2">
                            <button
                              type="button"
                              disabled={!job.writable || isBusy}
                              onClick={() => void handleToggleDone(job)}
                              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                                isDone
                                  ? 'border-neutral-900 bg-neutral-900 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-950'
                                  : 'border-black/[0.2] hover:border-neutral-900 dark:border-white/[0.25] dark:hover:border-white'
                              } ${!job.writable ? 'cursor-default opacity-60' : ''}`}
                              title={job.writable ? 'Toggle done' : 'External read-only item'}
                            >
                              {isDone ? (
                                <Check className="h-2.5 w-2.5 stroke-[3]" />
                              ) : job.status === 'in_progress' ? (
                                <Square className="h-2 w-2 fill-emerald-500 text-emerald-500" />
                              ) : null}
                            </button>

                            <div className="min-w-0 flex-1">
                              <button
                                type="button"
                                onClick={() => toggleExpandJob(job)}
                                className="flex w-full items-center gap-1.5 text-left"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-3 w-3 shrink-0 text-neutral-400" />
                                ) : (
                                  <ChevronRight className="h-3 w-3 shrink-0 text-neutral-400" />
                                )}
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${PRIORITY_DOT[job.priority]}`}
                                />
                                <span
                                  className={`truncate text-[12px] ${
                                    isDone
                                      ? 'text-neutral-400 line-through dark:text-neutral-500'
                                      : 'font-medium text-neutral-900 dark:text-neutral-100'
                                  }`}
                                >
                                  {job.title}
                                </span>
                              </button>

                              <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-4 text-[10px] text-neutral-400 dark:text-neutral-500">
                                <span className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono dark:bg-white/[0.06]">
                                  {job.source_name}
                                  {job.external_id ? ` ${job.external_id}` : ''}
                                </span>
                                {job.labels.slice(0, 3).map((label) => (
                                  <span
                                    key={label}
                                    className="rounded border border-black/[0.06] px-1.5 py-0.5 text-[9.5px] text-neutral-500 dark:border-white/[0.08] dark:text-neutral-400"
                                  >
                                    {label}
                                  </span>
                                ))}
                                {job.linked_bot_id && onSelectBot && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onSelectBot(job.linked_bot_id!)
                                      onClose()
                                    }}
                                    className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                                  >
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${statusDotClass(
                                        linkedBot?.status ?? 'idle'
                                      )}`}
                                    />
                                    <span>
                                      {linkedBot ? linkedBot.name : job.linked_bot_id.slice(0, 8)}
                                    </span>
                                    {linkedBot && (
                                      <span className="opacity-70">
                                        · {linkedBot.status}
                                      </span>
                                    )}
                                  </button>
                                )}
                                {job.url && (
                                  <a
                                    href={job.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-0.5 hover:text-neutral-700 dark:hover:text-neutral-300"
                                  >
                                    Open <ExternalLink className="h-2.5 w-2.5" />
                                  </a>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {job.status !== 'done' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDispatch(job)}
                                title={
                                  dispatchTargetBotId
                                    ? 'Dispatch to selected Worker Bot'
                                    : 'Dispatch to a new Worker Bot'
                                }
                                className="flock-press inline-flex h-6 items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 text-[10.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-950 hover:text-white disabled:opacity-40 dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-200 dark:hover:bg-neutral-100 dark:hover:text-neutral-950"
                              >
                                {isBusy ? (
                                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                ) : (
                                  <Play className="h-2.5 w-2.5" />
                                )}
                                Run
                              </button>
                            )}
                            {job.writable && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDeleteJob(job)}
                                title={
                                  confirmDeleteId === job.id
                                    ? 'Click again to confirm delete'
                                    : 'Delete job'
                                }
                                className={`flex h-6 items-center justify-center rounded-md px-1.5 text-[10px] font-medium transition-colors ${
                                  confirmDeleteId === job.id
                                    ? 'bg-rose-500 text-white'
                                    : 'text-neutral-400 opacity-0 hover:bg-rose-500/10 hover:text-rose-600 group-hover:opacity-100'
                                }`}
                              >
                                {confirmDeleteId === job.id ? (
                                  'Confirm'
                                ) : (
                                  <Trash2 className="h-3 w-3" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Expandable detail & inline editor */}
                        {isExpanded && (
                          <div className="flock-fade-up border-t border-black/[0.05] px-4 py-2.5 text-[11.5px] dark:border-white/[0.06]">
                            {job.writable ? (
                              <div className="flex flex-col gap-2">
                                <input
                                  value={editTitle}
                                  onChange={(e) => setEditTitle(e.target.value)}
                                  className="w-full rounded-md border border-black/[0.08] bg-white px-2.5 py-1 text-xs font-medium text-neutral-900 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-100"
                                />
                                <textarea
                                  value={editDescription}
                                  onChange={(e) => setEditDescription(e.target.value)}
                                  rows={3}
                                  placeholder="Description / acceptance criteria…"
                                  className="w-full resize-y rounded-md border border-black/[0.08] bg-white px-2.5 py-1.5 text-[11.5px] text-neutral-800 placeholder:text-neutral-400 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-200"
                                />
                                <input
                                  value={editLabels}
                                  onChange={(e) => setEditLabels(e.target.value)}
                                  placeholder="Labels (comma-separated, e.g. bug, ui)"
                                  className="w-full rounded-md border border-black/[0.08] bg-white px-2.5 py-1 text-[11px] text-neutral-700 placeholder:text-neutral-400 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-300"
                                />
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5">
                                    <select
                                      value={job.status}
                                      onChange={(e) =>
                                        void handleUpdateField(job, {
                                          status: e.target.value as JobStatus
                                        })
                                      }
                                      aria-label="Job status"
                                      className="rounded-md border border-black/[0.08] bg-white px-2 py-1 text-[10.5px] text-neutral-700 dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-200"
                                    >
                                      <option value="todo">Todo</option>
                                      <option value="in_progress">In progress</option>
                                      <option value="done">Done</option>
                                    </select>
                                    <select
                                      value={job.priority}
                                      onChange={(e) =>
                                        void handleUpdateField(job, {
                                          priority: e.target.value as JobPriority
                                        })
                                      }
                                      aria-label="Job priority"
                                      className="rounded-md border border-black/[0.08] bg-white px-2 py-1 text-[10.5px] text-neutral-700 dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-200"
                                    >
                                      <option value="low">Low</option>
                                      <option value="normal">Normal</option>
                                      <option value="high">High</option>
                                    </select>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setExpandedJobId(null)}
                                      className="rounded-md px-2 py-1 text-[11px] text-neutral-500 hover:bg-black/[0.05] dark:text-neutral-400"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      disabled={!editTitle.trim() || isBusy}
                                      onClick={() => void handleSaveEdit(job)}
                                      className="flock-press rounded-md bg-neutral-950 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950"
                                    >
                                      Save
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="whitespace-pre-wrap break-words text-neutral-600 dark:text-neutral-300">
                                {job.description || 'No description provided.'}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 overflow-y-auto px-4 py-3">
            {/* Existing sources */}
            <div className="mb-4">
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                Connected Sources
              </h3>
              <div className="flex flex-col gap-2">
                {sources.map((src) => (
                  <div
                    key={src.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-black/[0.07] bg-[#FAFAFA] px-3 py-2 dark:border-white/[0.08] dark:bg-[#141418]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-neutral-900 dark:text-neutral-100">
                          {src.name}
                        </span>
                        <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400">
                          {src.kind}
                        </span>
                      </div>
                      {!src.built_in && (
                        <div className="mt-0.5 truncate font-mono text-[10px] text-neutral-400">
                          {String(
                            (src.config as Record<string, unknown>)?.repo ??
                              (src.config as Record<string, unknown>)?.url ??
                              ''
                          )}
                        </div>
                      )}
                    </div>
                    {!src.built_in && (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void onUpdateJobSource(src.id, {
                              enabled: !src.enabled
                            }).then(() => load())
                          }
                          className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${
                            src.enabled
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-black/[0.06] text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400'
                          }`}
                        >
                          {src.enabled ? 'Enabled' : 'Paused'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void onDeleteJobSource(src.id).then(() => load())
                          }
                          className="rounded p-1 text-neutral-400 hover:bg-rose-500/10 hover:text-rose-600"
                          title="Remove source"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Add external source */}
            <form
              onSubmit={(e) => void handleAddSource(e)}
              className="mb-4 flex flex-col gap-2.5 rounded-xl border border-black/[0.08] bg-[#FAFAFA] p-3 dark:border-white/[0.08] dark:bg-[#141418]"
            >
              <div className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                Add External Source
              </div>
              <div className="flex gap-1.5">
                {(['github', 'webhook'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setSourceKind(k)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
                      sourceKind === k
                        ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
                        : 'border border-black/[0.08] bg-white text-neutral-600 dark:border-white/[0.1] dark:bg-[#19191E] dark:text-neutral-300'
                    }`}
                  >
                    {k === 'github' ? 'GitHub Issues' : 'HTTP JSON Feed'}
                  </button>
                ))}
              </div>
              <input
                value={sourceName}
                onChange={(e) => setSourceName(e.target.value)}
                placeholder="Display name (e.g. Flock Issues)"
                className="rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-xs text-neutral-900 focus:outline-none dark:border-white/[0.1] dark:bg-[#19191E] dark:text-neutral-100"
              />
              {sourceKind === 'github' ? (
                <input
                  value={sourceRepo}
                  onChange={(e) => setSourceRepo(e.target.value)}
                  placeholder="owner/repo (uses signed-in gh CLI)"
                  className="rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-900 focus:outline-none dark:border-white/[0.1] dark:bg-[#19191E] dark:text-neutral-100"
                />
              ) : (
                <>
                  <input
                    value={sourceUrl}
                    onChange={(e) => setSourceUrl(e.target.value)}
                    placeholder="https://example.com/jobs.json"
                    className="rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-900 focus:outline-none dark:border-white/[0.1] dark:bg-[#19191E] dark:text-neutral-100"
                  />
                  <input
                    value={sourceTokenEnv}
                    onChange={(e) => setSourceTokenEnv(e.target.value)}
                    placeholder="Optional env var name for Bearer token"
                    className="rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-900 focus:outline-none dark:border-white/[0.1] dark:bg-[#19191E] dark:text-neutral-100"
                  />
                </>
              )}
              <button
                type="submit"
                disabled={
                  !sourceName.trim() ||
                  busyId === 'add-source' ||
                  (sourceKind === 'github' ? !sourceRepo.trim() : !sourceUrl.trim())
                }
                className="flock-press inline-flex h-7 items-center justify-center rounded-lg bg-neutral-950 px-3 text-[11px] font-medium text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950"
              >
                {busyId === 'add-source' ? 'Connecting…' : 'Connect Source'}
              </button>
            </form>

            {/* Available plugin slots */}
            <div>
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                Provider Catalog
              </h3>
              <div className="grid grid-cols-1 gap-1.5">
                {providers.map((p) => (
                  <div
                    key={p.kind}
                    className="flex items-start justify-between gap-2 rounded-lg border border-black/[0.06] px-3 py-2 dark:border-white/[0.07]"
                  >
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-medium text-neutral-800 dark:text-neutral-200">
                        {p.name}
                        {!p.available && (
                          <span className="rounded bg-black/[0.05] px-1.5 py-0.5 text-[9.5px] font-normal text-neutral-500 dark:bg-white/[0.07] dark:text-neutral-400">
                            Slot ready
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                        {p.description}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
