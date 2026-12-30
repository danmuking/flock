import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Check,
  CheckSquare,
  ExternalLink,
  Loader2,
  Play,
  Plug,
  Plus,
  RefreshCw,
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
  }) => Promise<JobItem>
  onUpdateJob: (
    id: string,
    req: { status?: JobStatus; priority?: JobPriority; title?: string }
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
  const [sourceFilter, setSourceFilter] = useState<string>('all')
  const [dispatchTargetBotId, setDispatchTargetBotId] = useState<string>('')
  const [newTitle, setNewTitle] = useState('')
  const [newPriority, setNewPriority] = useState<JobPriority>('normal')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [bannerError, setBannerError] = useState<string | null>(null)

  const idleBots = useMemo(
    () =>
      availableBots.filter(
        (b) => b.status !== 'thinking' && b.status !== 'coding' && b.status !== 'inspecting_ui'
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

  const filteredJobs = useMemo(() => {
    return jobs.filter((j) => {
      if (statusFilter !== 'all' && j.status !== statusFilter) return false
      if (sourceFilter !== 'all' && j.source_id !== sourceFilter) return false
      return true
    })
  }, [jobs, statusFilter, sourceFilter])

  const openCount = useMemo(
    () => jobs.filter((j) => j.status !== 'done').length,
    [jobs]
  )

  const handleAddJob = async (e: React.FormEvent) => {
    e.preventDefault()
    const title = newTitle.trim()
    if (!title) return
    setBusyId('create')
    setBannerError(null)
    try {
      const created = await onCreateJob({ title, priority: newPriority })
      setJobs((prev) => [created, ...prev])
      setNewTitle('')
      setNewPriority('normal')
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to create job')
    } finally {
      setBusyId(null)
    }
  }

  const handleToggleDone = async (job: JobItem) => {
    if (!job.writable) return
    const nextStatus: JobStatus = job.status === 'done' ? 'todo' : 'done'
    setBusyId(job.id)
    try {
      const updated = await onUpdateJob(job.id, { status: nextStatus })
      setJobs((prev) => prev.map((x) => (x.id === job.id ? updated : x)))
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to update job')
    } finally {
      setBusyId(null)
    }
  }

  const handleDeleteJob = async (job: JobItem) => {
    if (!job.writable) return
    setBusyId(job.id)
    try {
      await onDeleteJob(job.id)
      setJobs((prev) => prev.filter((x) => x.id !== job.id))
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
      className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px] dark:bg-black/50"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flock-pop-in flex h-full w-full max-w-[540px] flex-col border-l border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.1] dark:bg-[#0D0D10]"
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
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  view === 'jobs'
                    ? 'bg-white text-neutral-950 shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-[#19191E] dark:text-neutral-100'
                    : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
                }`}
              >
                Todo
              </button>
              <button
                type="button"
                onClick={() => setView('sources')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  view === 'sources'
                    ? 'bg-white text-neutral-950 shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-[#19191E] dark:text-neutral-100'
                    : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
                }`}
              >
                <Plug className="h-3 w-3" />
                Providers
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
              title="Close"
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
                  className="max-w-[220px] truncate rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[11px] text-neutral-800 outline-none dark:border-white/[0.1] dark:bg-[#17171A] dark:text-neutral-200"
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
              className="flex shrink-0 items-center gap-2 border-b border-black/[0.06] px-4 py-2.5 dark:border-white/[0.07]"
            >
              <input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Add a todo / job and press Enter…"
                className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-3 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:bg-white focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-100 dark:focus:border-white/30"
              />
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
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-neutral-950 px-2.5 text-[11px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </form>

            {/* Filter strip */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.05] px-4 py-1.5 text-[11px] dark:border-white/[0.06]">
              <div className="flex items-center gap-1">
                {(['all', 'todo', 'in_progress', 'done'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setStatusFilter(s)}
                    className={`rounded-md px-2 py-0.5 transition-colors ${
                      statusFilter === s
                        ? 'bg-black/[0.07] font-medium text-neutral-950 dark:bg-white/[0.1] dark:text-white'
                        : 'text-neutral-500 hover:bg-black/[0.04] dark:text-neutral-400 dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    {s === 'all'
                      ? 'All'
                      : s === 'todo'
                        ? 'Todo'
                        : s === 'in_progress'
                          ? 'In progress'
                          : 'Done'}
                  </button>
                ))}
              </div>
              {sources.length > 1 && (
                <select
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  className="rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[10.5px] text-neutral-600 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-300"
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
                    No jobs here yet
                  </p>
                  <p className="mt-1 text-[11px] text-neutral-400">
                    Add a local todo above or connect an external platform in Providers.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {filteredJobs.map((job) => {
                    const isDone = job.status === 'done'
                    const isBusy = busyId === job.id
                    return (
                      <div
                        key={job.id}
                        className="group flex items-start justify-between gap-2 rounded-lg px-2 py-2 transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                      >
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
                            <div className="flex items-center gap-1.5">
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
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-neutral-400 dark:text-neutral-500">
                              <span className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono dark:bg-white/[0.06]">
                                {job.source_name}
                                {job.external_id ? ` ${job.external_id}` : ''}
                              </span>
                              {job.linked_bot_id && onSelectBot && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onSelectBot(job.linked_bot_id!)
                                    onClose()
                                  }}
                                  className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                                >
                                  bot:{job.linked_bot_id.slice(0, 8)}
                                </button>
                              )}
                              {job.labels.slice(0, 3).map((lbl) => (
                                <span
                                  key={lbl}
                                  className="rounded bg-black/[0.04] px-1.5 py-0.5 dark:bg-white/[0.05]"
                                >
                                  {lbl}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
                          {job.url && (
                            <a
                              href={job.url}
                              target="_blank"
                              rel="noreferrer"
                              className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                              title="Open external link"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDispatch(job)}
                            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-950 dark:hover:bg-white/[0.08] dark:hover:text-white"
                            title="Dispatch to a new Worker Bot"
                          >
                            <Play className="h-3 w-3" />
                          </button>
                          {job.writable && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteJob(job)}
                              className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.06] hover:text-rose-500 dark:hover:bg-white/[0.08]"
                              title="Delete job"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </>
        ) : (
          /* Pluggable Providers view */
          <div className="flex-1 overflow-y-auto px-4 py-3">
            <div className="flex flex-col gap-4">
              <section className="flex flex-col gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                  Connected Sources
                </h3>
                <div className="flex flex-col gap-1.5">
                  {sources.map((src) => (
                    <div
                      key={src.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-black/[0.07] bg-[#FAFAFA] px-3 py-2.5 dark:border-white/[0.08] dark:bg-white/[0.02]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs font-medium text-neutral-900 dark:text-neutral-100">
                          <span className="truncate">{src.name}</span>
                          <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400">
                            {src.kind}
                          </span>
                        </div>
                        {src.built_in && (
                          <div className="text-[10.5px] text-neutral-400">
                            Built-in SQLite Todo storage
                          </div>
                        )}
                      </div>
                      {!src.built_in && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              void onUpdateJobSource(src.id, {
                                enabled: !src.enabled
                              }).then(() => load())
                            }}
                            className={`relative h-5 w-9 rounded-full transition-colors ${
                              src.enabled
                                ? 'bg-neutral-950 dark:bg-neutral-100'
                                : 'bg-neutral-300 dark:bg-neutral-700'
                            }`}
                          >
                            <span
                              className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform dark:bg-neutral-950 ${
                                src.enabled ? 'translate-x-4' : 'translate-x-0'
                              }`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void onDeleteJobSource(src.id).then(() => load())
                            }}
                            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.06] hover:text-rose-500 dark:hover:bg-white/[0.08]"
                            title="Remove source"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              <section className="flex flex-col gap-2 border-t border-black/[0.06] pt-3 dark:border-white/[0.07]">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                  Add External Provider
                </h3>
                <form
                  onSubmit={(e) => void handleAddSource(e)}
                  className="flex flex-col gap-2 rounded-xl border border-black/[0.07] bg-white p-3 dark:border-white/[0.08] dark:bg-[#111115]"
                >
                  <div className="flex gap-1.5">
                    {(['github', 'webhook'] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setSourceKind(k)}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          sourceKind === k
                            ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
                            : 'bg-black/[0.04] text-neutral-600 dark:bg-white/[0.06] dark:text-neutral-300'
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
                    className="rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-2.5 py-1.5 text-xs focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-100"
                  />
                  {sourceKind === 'github' ? (
                    <input
                      value={sourceRepo}
                      onChange={(e) => setSourceRepo(e.target.value)}
                      placeholder="owner/repo (uses signed-in gh CLI)"
                      className="rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-2.5 py-1.5 font-mono text-[11px] focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-100"
                    />
                  ) : (
                    <>
                      <input
                        value={sourceUrl}
                        onChange={(e) => setSourceUrl(e.target.value)}
                        placeholder="https://example.com/jobs.json"
                        className="rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-2.5 py-1.5 font-mono text-[11px] focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-100"
                      />
                      <input
                        value={sourceTokenEnv}
                        onChange={(e) => setSourceTokenEnv(e.target.value)}
                        placeholder="Optional Bearer token env var name"
                        className="rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-2.5 py-1.5 font-mono text-[11px] focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-100"
                      />
                    </>
                  )}
                  <button
                    type="submit"
                    disabled={
                      !sourceName.trim() ||
                      (sourceKind === 'github'
                        ? !sourceRepo.trim()
                        : !sourceUrl.trim()) ||
                      busyId === 'add-source'
                    }
                    className="mt-0.5 inline-flex items-center justify-center gap-1 rounded-lg bg-neutral-950 px-3 py-1.5 text-[11.5px] font-medium text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Connect Provider
                  </button>
                </form>
              </section>

              <section className="flex flex-col gap-1.5 border-t border-black/[0.06] pt-3 dark:border-white/[0.07]">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                  Provider Catalog
                </h3>
                {providers.map((p) => (
                  <div
                    key={p.kind}
                    className="flex items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-[11px]"
                  >
                    <div>
                      <div className="font-medium text-neutral-800 dark:text-neutral-200">
                        {p.name}
                      </div>
                      <div className="text-[10.5px] text-neutral-500 dark:text-neutral-400">
                        {p.description}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                        p.available
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'bg-black/[0.04] text-neutral-400 dark:bg-white/[0.06]'
                      }`}
                    >
                      {p.available ? 'Ready' : 'Soon'}
                    </span>
                  </div>
                ))}
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
