import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderGit2,
  Globe,
  History,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shield,
  SkipForward,
  Terminal,
  Trash2,
  X
} from 'lucide-react'
import type {
  AgentRuntime,
  CreateRoutineRequest,
  Routine,
  RoutineRun,
  RuntimeInfo,
  SandboxMode,
  ScheduleKind,
  UpdateRoutineRequest
} from '../types/protocol'
import type { FlockSettings } from '../hooks/useSettings'
import { getModelsForRuntime } from '../utils/models'

interface RoutinesDrawerProps {
  open: boolean
  runtimes: RuntimeInfo[]
  settings: FlockSettings
  onClose: () => void
  onSelectBot: (botId: string) => void
  onFetchRoutines: () => Promise<Routine[]>
  onCreateRoutine: (req: CreateRoutineRequest) => Promise<Routine>
  onUpdateRoutine: (id: string, req: UpdateRoutineRequest) => Promise<Routine>
  onToggleRoutine: (id: string, enabled: boolean) => Promise<Routine>
  onRunRoutineNow: (
    id: string
  ) => Promise<{ ok: boolean; bot_id?: string | null; run?: RoutineRun }>
  onFetchRoutineRuns: (id: string) => Promise<RoutineRun[]>
  onDeleteRoutine: (id: string) => Promise<void>
}

const SCHEDULE_MODES: { id: ScheduleKind; label: string }[] = [
  { id: 'interval', label: 'Interval' },
  { id: 'hourly', label: 'Hourly' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekdays', label: 'Weekdays' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'once', label: 'Once' },
  { id: 'cron', label: 'Cron' }
]

const INTERVAL_PRESETS = [
  { label: '15m', minutes: 15 },
  { label: '30m', minutes: 30 },
  { label: '1h', minutes: 60 },
  { label: '6h', minutes: 360 },
  { label: '24h', minutes: 1440 }
]

const WEEKDAYS = [
  { num: 1, short: 'Mon' },
  { num: 2, short: 'Tue' },
  { num: 3, short: 'Wed' },
  { num: 4, short: 'Thu' },
  { num: 5, short: 'Fri' },
  { num: 6, short: 'Sat' },
  { num: 0, short: 'Sun' }
]

const FALLBACK_RUNTIMES: { id: AgentRuntime; label: string }[] = [
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'codebuddy', label: 'CodeBuddy' },
  { id: 'cursor_cli', label: 'Cursor CLI' },
  { id: 'claude_code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'gemini_cli', label: 'Gemini CLI' },
  { id: 'open_code', label: 'OpenCode' },
  { id: 'aider', label: 'Aider' },
  { id: 'shell', label: 'Shell' }
]

const STARTER_TEMPLATES: {
  name: string
  goal: string
  schedule_kind: ScheduleKind
  time: string
  precheck_cmd?: string
}[] = [
  {
    name: 'Nightly-Test-Fix',
    goal: 'Run the test suite, inspect any failures, fix root causes, and summarize the changes.',
    schedule_kind: 'daily',
    time: '02:00'
  },
  {
    name: 'Weekday-PR-Triage',
    goal: 'Review open pull requests and recent commits, flag risks, and propose targeted fixes.',
    schedule_kind: 'weekdays',
    time: '09:00',
    precheck_cmd: 'git fetch --quiet && test -n "$(git status --porcelain)" || true'
  },
  {
    name: 'Hourly-Build-Watch',
    goal: 'Check project build health and lint warnings, and resolve any regressions.',
    schedule_kind: 'hourly',
    time: '00:15'
  }
]

function localTzOffsetMinutes(): number {
  return -new Date().getTimezoneOffset()
}

function formatTzLabel(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const h = Math.floor(abs / 60)
  const m = abs % 60
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function toLocalDatetimeInput(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date(Date.now() + 60 * 60 * 1000)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function parseCronTime(expr?: string | null): { time: string; minute: number; days: number[] } {
  const fallback = { time: '09:00', minute: 0, days: [1, 3, 5] }
  if (!expr) return fallback
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return fallback
  const min = Number.parseInt(parts[0], 10)
  const hr = Number.parseInt(parts[1], 10)
  const validMin = Number.isFinite(min) && min >= 0 && min <= 59 ? min : 0
  const validHr = Number.isFinite(hr) && hr >= 0 && hr <= 23 ? hr : 9
  let days = [1, 3, 5]
  if (parts[4] && parts[4] !== '*' && parts[4] !== '1-5') {
    const parsed = parts[4]
      .split(',')
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n) && n >= 0 && n <= 6)
    if (parsed.length > 0) days = parsed
  }
  return {
    time: `${pad2(validHr)}:${pad2(validMin)}`,
    minute: validMin,
    days
  }
}

function buildCronForMode(
  kind: ScheduleKind,
  time: string,
  hourlyMinute: number,
  weeklyDays: number[],
  rawCron: string
): string | undefined {
  const [hStr, mStr] = time.split(':')
  const hh = Math.min(23, Math.max(0, Number.parseInt(hStr || '9', 10) || 0))
  const mm = Math.min(59, Math.max(0, Number.parseInt(mStr || '0', 10) || 0))
  switch (kind) {
    case 'hourly':
      return `${Math.min(59, Math.max(0, hourlyMinute))} * * * *`
    case 'daily':
      return `${mm} ${hh} * * *`
    case 'weekdays':
      return `${mm} ${hh} * * 1-5`
    case 'weekly': {
      const sorted = (weeklyDays.length > 0 ? weeklyDays : [1]).slice().sort()
      return `${mm} ${hh} * * ${sorted.join(',')}`
    }
    case 'cron':
      return rawCron.trim()
    default:
      return undefined
  }
}

function formatScheduleLabel(r: Routine): string {
  switch (r.schedule_kind) {
    case 'hourly': {
      const { minute } = parseCronTime(r.cron_expr)
      return `Hourly at :${pad2(minute)}`
    }
    case 'daily': {
      const { time } = parseCronTime(r.cron_expr)
      return `Daily at ${time}`
    }
    case 'weekdays': {
      const { time } = parseCronTime(r.cron_expr)
      return `Weekdays at ${time}`
    }
    case 'weekly': {
      const { time, days } = parseCronTime(r.cron_expr)
      const names = days
        .map((d) => WEEKDAYS.find((w) => w.num === d)?.short ?? String(d))
        .join(', ')
      return `${names} at ${time}`
    }
    case 'once':
      return r.run_at
        ? `Once · ${new Date(r.run_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
        : 'Once'
    case 'cron':
      return `Cron · ${r.cron_expr || '* * * * *'}`
    case 'interval':
    default:
      if (r.interval_minutes >= 1440 && r.interval_minutes % 1440 === 0) {
        return `Every ${r.interval_minutes / 1440}d`
      }
      if (r.interval_minutes >= 60 && r.interval_minutes % 60 === 0) {
        return `Every ${r.interval_minutes / 60}h`
      }
      return `Every ${r.interval_minutes}m`
  }
}

function folderBasename(p: string): string {
  const cleaned = p.replace(/[\\/]+$/, '')
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] || p
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export const RoutinesDrawer: React.FC<RoutinesDrawerProps> = ({
  open,
  runtimes,
  settings,
  onClose,
  onSelectBot,
  onFetchRoutines,
  onCreateRoutine,
  onUpdateRoutine,
  onToggleRoutine,
  onRunRoutineNow,
  onFetchRoutineRuns,
  onDeleteRoutine
}) => {
  const [routines, setRoutines] = useState<Routine[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [runs, setRuns] = useState<RoutineRun[]>([])
  const [loadingRuns, setLoadingRuns] = useState(false)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused'>('all')
  const [runningId, setRunningId] = useState<string | null>(null)

  // Editor mode: null = list/inspector view, 'new' = create, Routine = edit existing
  const [editing, setEditing] = useState<'new' | Routine | null>(null)

  // Editor form state
  const [name, setName] = useState('')
  const [goal, setGoal] = useState('')
  const [runtime, setRuntime] = useState<AgentRuntime>(settings.defaultRuntime)
  const [model, setModel] = useState(settings.defaultModel || '')
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>(settings.defaultSandboxMode)
  const [repoPath, setRepoPath] = useState('')
  const [scheduleKind, setScheduleKind] = useState<ScheduleKind>('daily')
  const [intervalMinutes, setIntervalMinutes] = useState(60)
  const [hourlyMinute, setHourlyMinute] = useState(0)
  const [timeOfDay, setTimeOfDay] = useState('09:00')
  const [weeklyDays, setWeeklyDays] = useState<number[]>([1, 3, 5])
  const [onceDateTime, setOnceDateTime] = useState(() => toLocalDatetimeInput())
  const [rawCron, setRawCron] = useState('0 9 * * 1-5')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [precheckCmd, setPrecheckCmd] = useState('')
  const [precheckTimeout, setPrecheckTimeout] = useState(60)
  const [previewUrl, setPreviewUrl] = useState('')
  const [startEnabled, setStartEnabled] = useState(true)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  const loadRoutines = useCallback(async () => {
    const list = await onFetchRoutines()
    setRoutines(list)
    setSelectedId((prev) => {
      if (prev && list.some((r) => r.id === prev)) return prev
      return list[0]?.id ?? null
    })
  }, [onFetchRoutines])

  const loadRuns = useCallback(
    async (id: string) => {
      setLoadingRuns(true)
      try {
        const list = await onFetchRoutineRuns(id)
        setRuns(list)
      } finally {
        setLoadingRuns(false)
      }
    },
    [onFetchRoutineRuns]
  )

  useEffect(() => {
    if (open) {
      setEditing(null)
      setFormError(null)
      void loadRoutines()
    }
  }, [open, loadRoutines])

  useEffect(() => {
    if (!open || !selectedId || editing !== null) return
    void loadRuns(selectedId)
  }, [open, selectedId, editing, loadRuns])

  const filteredRoutines = useMemo(() => {
    const q = search.trim().toLowerCase()
    return routines.filter((r) => {
      if (statusFilter === 'active' && !r.enabled) return false
      if (statusFilter === 'paused' && r.enabled) return false
      if (!q) return true
      return (
        r.name.toLowerCase().includes(q) ||
        r.goal.toLowerCase().includes(q) ||
        r.repo_path.toLowerCase().includes(q)
      )
    })
  }, [routines, search, statusFilter])

  const selectedRoutine = useMemo(
    () => routines.find((r) => r.id === selectedId) ?? null,
    [routines, selectedId]
  )

  const installedRuntimes = useMemo(
    () => runtimes.filter((r) => r.installed),
    [runtimes]
  )
  const availableRuntimes = useMemo(
    () => runtimes.filter((r) => !r.installed),
    [runtimes]
  )

  const openCreateForm = (template?: (typeof STARTER_TEMPLATES)[number]) => {
    setFormError(null)
    setName(template?.name ?? '')
    setGoal(template?.goal ?? '')
    setRuntime(settings.defaultRuntime)
    setModel(settings.defaultModel || '')
    setSandboxMode(settings.defaultSandboxMode)
    setRepoPath(
      settings.defaultRepoPath ||
        window.localStorage.getItem('flock:last_repo_path') ||
        ''
    )
    setScheduleKind(template?.schedule_kind ?? 'daily')
    setIntervalMinutes(60)
    setHourlyMinute(template?.time ? Number.parseInt(template.time.split(':')[1] || '0', 10) : 0)
    setTimeOfDay(template?.time ?? '09:00')
    setWeeklyDays([1, 3, 5])
    setOnceDateTime(toLocalDatetimeInput())
    setRawCron('0 9 * * 1-5')
    setPrecheckCmd(template?.precheck_cmd ?? '')
    setPrecheckTimeout(60)
    setPreviewUrl('')
    setStartEnabled(true)
    setShowAdvanced(Boolean(template?.precheck_cmd))
    setEditing('new')
  }

  const openEditForm = (r: Routine) => {
    setFormError(null)
    setName(r.name)
    setGoal(r.goal)
    setRuntime(r.runtime)
    setModel(r.model || '')
    setSandboxMode(r.sandbox_mode)
    setRepoPath(r.repo_path)
    setScheduleKind(r.schedule_kind || 'interval')
    setIntervalMinutes(r.interval_minutes || 60)
    const parsed = parseCronTime(r.cron_expr)
    setHourlyMinute(parsed.minute)
    setTimeOfDay(parsed.time)
    setWeeklyDays(parsed.days)
    setOnceDateTime(toLocalDatetimeInput(r.run_at))
    setRawCron(r.cron_expr || '0 9 * * 1-5')
    setPrecheckCmd(r.precheck_cmd || '')
    setPrecheckTimeout(r.precheck_timeout_secs || 60)
    setPreviewUrl(r.preview_url || '')
    setStartEnabled(r.enabled)
    setShowAdvanced(Boolean(r.precheck_cmd || r.preview_url))
    setEditing(r)
  }

  const handleBrowseFolder = async () => {
    if (!window.flockNative?.pickDirectory) return
    const chosen = await window.flockNative.pickDirectory()
    if (chosen) setRepoPath(chosen)
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setFormError('Please enter a name for this automation.')
      return
    }
    if (!goal.trim()) {
      setFormError('Please enter a prompt/goal for the Bot to execute.')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      const cronExpr = buildCronForMode(
        scheduleKind,
        timeOfDay,
        hourlyMinute,
        weeklyDays,
        rawCron
      )
      let runAtIso: string | undefined
      if (scheduleKind === 'once') {
        const d = new Date(onceDateTime)
        if (Number.isNaN(d.getTime())) {
          setFormError('Please choose a valid date & time for the one-off run.')
          setSaving(false)
          return
        }
        runAtIso = d.toISOString()
      }

      const payload: CreateRoutineRequest = {
        name: name.trim(),
        goal: goal.trim(),
        runtime,
        model: runtime === 'shell' ? undefined : model.trim() || undefined,
        sandbox_mode: sandboxMode,
        repo_path: repoPath.trim() || undefined,
        preview_url: previewUrl.trim() || undefined,
        schedule_kind: scheduleKind,
        cron_expr: cronExpr,
        interval_minutes: Math.max(1, intervalMinutes),
        run_at: runAtIso,
        timezone_offset_minutes: localTzOffsetMinutes(),
        precheck_cmd: precheckCmd.trim() || undefined,
        precheck_timeout_secs: Math.max(5, Math.min(600, precheckTimeout || 60)),
        enabled: startEnabled
      }

      if (editing === 'new') {
        const created = await onCreateRoutine(payload)
        await loadRoutines()
        setSelectedId(created.id)
      } else if (editing) {
        const updated = await onUpdateRoutine(editing.id, {
          ...payload,
          model: runtime === 'shell' ? '' : model.trim(),
          precheck_cmd: precheckCmd.trim(),
          preview_url: previewUrl.trim()
        })
        await loadRoutines()
        setSelectedId(updated.id)
      }
      setEditing(null)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save automation')
    } finally {
      setSaving(false)
    }
  }

  const handleRunNow = async (id: string) => {
    setRunningId(id)
    try {
      await onRunRoutineNow(id)
      await loadRoutines()
      if (selectedId === id) {
        await loadRuns(id)
      }
    } finally {
      setRunningId(null)
    }
  }

  const toggleWeekday = (day: number) => {
    setWeeklyDays((prev) =>
      prev.includes(day)
        ? prev.length > 1
          ? prev.filter((d) => d !== day)
          : prev
        : [...prev, day]
    )
  }

  if (!open) return null

  const activeCount = routines.filter((r) => r.enabled).length
  const tzLabel = formatTzLabel(localTzOffsetMinutes())

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px] dark:bg-black/65"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[640px] max-h-[88vh] w-full max-w-[960px] flex-col overflow-hidden rounded-2xl border border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.08] dark:bg-[#09090B]"
      >
        {/* Top Modal Header */}
        <div className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-black/[0.06] bg-[#FAFAFA] px-5 dark:border-white/[0.06] dark:bg-[#0F0F12]">
          <div className="flex items-center gap-2.5">
            {editing !== null ? (
              <button
                type="button"
                onClick={() => {
                  setEditing(null)
                  setFormError(null)
                }}
                className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-white/[0.06] dark:hover:text-neutral-50"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back
              </button>
            ) : (
              <div className="flex h-6 w-6 items-center justify-center rounded-md bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950">
                <Clock className="h-3.5 w-3.5" />
              </div>
            )}
            <h2 className="text-sm font-semibold tracking-tight text-neutral-950 dark:text-neutral-50">
              {editing === 'new'
                ? 'New Automation'
                : editing
                  ? `Edit · ${editing.name}`
                  : 'Automations'}
            </h2>
            {editing === null && (
              <span className="rounded-md bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-white/[0.06] dark:text-neutral-400">
                {activeCount}/{routines.length} active
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {editing === null && (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-neutral-400" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search automations..."
                    className="h-7 w-44 rounded-lg border border-black/[0.08] bg-white pl-7 pr-2.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/30 focus:outline-none dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-100 dark:focus:border-white/25"
                  />
                </div>

                <div className="flex items-center rounded-lg border border-black/[0.07] bg-white p-0.5 text-[11px] dark:border-white/[0.07] dark:bg-[#141417]">
                  {(['all', 'active', 'paused'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setStatusFilter(f)}
                      className={`rounded-md px-2 py-0.5 capitalize transition-colors ${
                        statusFilter === f
                          ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                          : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => openCreateForm()}
                  className="flex h-7 items-center gap-1 rounded-lg bg-neutral-950 px-2.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New Automation
                </button>
              </>
            )}

            <button
              type="button"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              title="Close (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* BODY: Editor View OR Split List + Inspector */}
        {editing !== null ? (
          <form
            onSubmit={(e) => void handleSave(e)}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
              {/* Name + Prompt */}
              <div className="grid grid-cols-1 gap-4">
                <div>
                  <label className="mb-1.5 block text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                    Automation Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Nightly-QA, Weekday-PR-Triage"
                    className="w-full rounded-lg border border-black/[0.09] bg-white px-3 py-2 text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/40 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100 dark:focus:border-white/30"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                    Prompt / Instructions <span className="text-rose-500">*</span>
                  </label>
                  <textarea
                    rows={3}
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    placeholder="Describe what the Bot should check, build, or fix each time this automation runs..."
                    className="w-full resize-none rounded-lg border border-black/[0.09] bg-white px-3 py-2 text-xs leading-relaxed text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/40 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100 dark:focus:border-white/30"
                  />
                </div>
              </div>

              {/* Schedule Builder */}
              <div className="rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-4 dark:border-white/[0.07] dark:bg-[#0F0F12]">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-neutral-800 dark:text-neutral-200">
                    Schedule Trigger
                  </span>
                  <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
                    Local timezone ({tzLabel})
                  </span>
                </div>

                <div className="mb-3 flex flex-wrap gap-1">
                  {SCHEDULE_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setScheduleKind(m.id)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                        scheduleKind === m.id
                          ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
                          : 'border border-black/[0.07] bg-white text-neutral-600 hover:text-neutral-950 dark:border-white/[0.07] dark:bg-[#141417] dark:text-neutral-400 dark:hover:text-neutral-100'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {scheduleKind === 'interval' && (
                  <div className="flex flex-wrap items-center gap-2">
                    {INTERVAL_PRESETS.map((p) => (
                      <button
                        key={p.minutes}
                        type="button"
                        onClick={() => setIntervalMinutes(p.minutes)}
                        className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                          intervalMinutes === p.minutes
                            ? 'bg-neutral-900/10 font-medium text-neutral-950 dark:bg-white/15 dark:text-neutral-50'
                            : 'text-neutral-500 hover:bg-black/[0.04] dark:text-neutral-400 dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        Every {p.label}
                      </button>
                    ))}
                    <div className="ml-auto flex items-center gap-1.5 text-xs text-neutral-500">
                      <span>Custom:</span>
                      <input
                        type="number"
                        min={1}
                        max={43200}
                        value={intervalMinutes}
                        onChange={(e) =>
                          setIntervalMinutes(Math.max(1, Number(e.target.value) || 1))
                        }
                        className="w-16 rounded-md border border-black/[0.09] bg-white px-2 py-1 text-right font-mono text-xs text-neutral-900 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                      />
                      <span>min</span>
                    </div>
                  </div>
                )}

                {scheduleKind === 'hourly' && (
                  <div className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300">
                    <span>Run every hour at minute</span>
                    <select
                      value={hourlyMinute}
                      onChange={(e) => setHourlyMinute(Number(e.target.value))}
                      className="rounded-md border border-black/[0.09] bg-white px-2.5 py-1 font-mono text-xs text-neutral-900 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                    >
                      {[0, 5, 10, 15, 20, 30, 45].map((m) => (
                        <option key={m} value={m}>
                          :{pad2(m)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {(scheduleKind === 'daily' ||
                  scheduleKind === 'weekdays' ||
                  scheduleKind === 'weekly') && (
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300">
                      <span>At</span>
                      <input
                        type="time"
                        value={timeOfDay}
                        onChange={(e) => setTimeOfDay(e.target.value)}
                        className="rounded-md border border-black/[0.09] bg-white px-2.5 py-1 font-mono text-xs text-neutral-900 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                      />
                    </div>
                    {scheduleKind === 'weekly' && (
                      <div className="flex items-center gap-1">
                        {WEEKDAYS.map((d) => {
                          const active = weeklyDays.includes(d.num)
                          return (
                            <button
                              key={d.num}
                              type="button"
                              onClick={() => toggleWeekday(d.num)}
                              className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                                active
                                  ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
                                  : 'border border-black/[0.08] bg-white text-neutral-500 hover:text-neutral-900 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-400'
                              }`}
                            >
                              {d.short}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}

                {scheduleKind === 'once' && (
                  <div className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300">
                    <span>Run once at</span>
                    <input
                      type="datetime-local"
                      value={onceDateTime}
                      onChange={(e) => setOnceDateTime(e.target.value)}
                      className="rounded-md border border-black/[0.09] bg-white px-2.5 py-1 font-mono text-xs text-neutral-900 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                    />
                    <span className="text-[11px] text-neutral-400">
                      (auto-pauses after firing)
                    </span>
                  </div>
                )}

                {scheduleKind === 'cron' && (
                  <div className="flex flex-col gap-1.5">
                    <input
                      value={rawCron}
                      onChange={(e) => setRawCron(e.target.value)}
                      placeholder="0 9 * * 1-5"
                      className="w-full rounded-md border border-black/[0.09] bg-white px-3 py-1.5 font-mono text-xs text-neutral-950 focus:border-neutral-900/40 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                    />
                    <span className="text-[10px] text-neutral-400">
                      5-field crontab: minute hour day-of-month month day-of-week (e.g.{' '}
                      <code>0 9 * * 1-5</code> for weekdays at 09:00)
                    </span>
                  </div>
                )}
              </div>

              {/* Workspace, Agent & Model */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                    <FolderGit2 className="h-3 w-3" />
                    Project Folder
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      value={repoPath}
                      onChange={(e) => setRepoPath(e.target.value)}
                      placeholder="/path/to/repository"
                      className="min-w-0 flex-1 rounded-lg border border-black/[0.09] bg-white px-3 py-2 font-mono text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/40 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                    />
                    {window.flockNative?.pickDirectory && (
                      <button
                        type="button"
                        onClick={() => void handleBrowseFolder()}
                        className="shrink-0 rounded-lg border border-black/[0.09] bg-white px-2.5 py-2 text-xs font-medium text-neutral-700 hover:bg-black/[0.03] dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-300 dark:hover:bg-white/[0.06]"
                      >
                        Browse
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                    Agent Runtime
                  </label>
                  <select
                    value={runtime}
                    onChange={(e) => {
                      const nextRt = e.target.value as AgentRuntime
                      setRuntime(nextRt)
                      const nextModels = getModelsForRuntime(nextRt, runtimes)
                      if (model && !nextModels.includes(model)) {
                        setModel('')
                      }
                    }}
                    className="w-full rounded-lg border border-black/[0.09] bg-white px-3 py-2 text-xs text-neutral-950 focus:border-neutral-900/40 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                  >
                    {runtimes.length > 0 ? (
                      <>
                        {installedRuntimes.length > 0 && (
                          <optgroup label="Installed">
                            {installedRuntimes.map((rt) => (
                              <option key={rt.id} value={rt.id}>
                                {rt.label}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {availableRuntimes.length > 0 && (
                          <optgroup label="Not Installed">
                            {availableRuntimes.map((rt) => (
                              <option key={rt.id} value={rt.id}>
                                {rt.label} (not installed)
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </>
                    ) : (
                      FALLBACK_RUNTIMES.map((rt) => (
                        <option key={rt.id} value={rt.id}>
                          {rt.label}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                    Model
                  </label>
                  {runtime === 'shell' ? (
                    <div className="flex h-[34px] items-center rounded-lg border border-black/[0.06] bg-[#FAFAFA] px-3 text-xs text-neutral-400 dark:border-white/[0.06] dark:bg-[#141417] dark:text-neutral-500">
                      N/A
                    </div>
                  ) : (
                    <select
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      className="w-full rounded-lg border border-black/[0.09] bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus:border-neutral-900/40 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                    >
                      <option value="">Default (CLI Auto)</option>
                      {model &&
                        !getModelsForRuntime(runtime, runtimes).includes(
                          model
                        ) && <option value={model}>{model}</option>}
                      {getModelsForRuntime(runtime, runtimes).map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              {/* Sandbox + Enabled Toggles */}
              <div className="flex flex-wrap items-center gap-6">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-neutral-700 dark:text-neutral-300">
                  <input
                    type="checkbox"
                    checked={sandboxMode === 'strict'}
                    onChange={(e) =>
                      setSandboxMode(e.target.checked ? 'strict' : 'standard')
                    }
                    className="h-3.5 w-3.5 rounded accent-neutral-950 dark:accent-neutral-100"
                  />
                  <Shield className="h-3.5 w-3.5 text-neutral-400" />
                  Strict OS Sandbox
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-xs text-neutral-700 dark:text-neutral-300">
                  <input
                    type="checkbox"
                    checked={startEnabled}
                    onChange={(e) => setStartEnabled(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-neutral-950 dark:accent-neutral-100"
                  />
                  Enabled immediately
                </label>
              </div>

              {/* Advanced: Precheck Command + Preview URL */}
              <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-neutral-700 hover:text-neutral-950 dark:text-neutral-300 dark:hover:text-neutral-50"
                >
                  <span className="flex items-center gap-1.5">
                    {showAdvanced ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    Advanced · Precheck Guard &amp; Preview URL
                  </span>
                  {precheckCmd.trim() && (
                    <span className="rounded bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400">
                      precheck set
                    </span>
                  )}
                </button>

                {showAdvanced && (
                  <div className="space-y-4 border-t border-black/[0.06] p-4 dark:border-white/[0.06]">
                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <label className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                          <Terminal className="h-3 w-3" />
                          Precheck Shell Command (Optional)
                        </label>
                        <div className="flex items-center gap-1.5 text-[11px] text-neutral-500">
                          <span>Timeout</span>
                          <input
                            type="number"
                            min={5}
                            max={600}
                            value={precheckTimeout}
                            onChange={(e) =>
                              setPrecheckTimeout(
                                Math.max(5, Number(e.target.value) || 60)
                              )
                            }
                            className="w-14 rounded border border-black/[0.09] bg-white px-1.5 py-0.5 text-right font-mono text-[11px] text-neutral-900 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                          />
                          <span>s</span>
                        </div>
                      </div>
                      <input
                        value={precheckCmd}
                        onChange={(e) => setPrecheckCmd(e.target.value)}
                        placeholder="e.g. git fetch && test $(git rev-list HEAD..@{u} --count) -gt 0"
                        className="w-full rounded-lg border border-black/[0.09] bg-white px-3 py-2 font-mono text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/40 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                      />
                      <p className="mt-1 text-[10px] text-neutral-400 dark:text-neutral-500">
                        Runs before scheduled triggers. Exit code 0 continues; non-zero
                        skips the run and records <code>skipped_precheck</code>. Manual
                        Run Now bypasses precheck.
                      </p>
                    </div>

                    <div>
                      <label className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                        <Globe className="h-3 w-3" />
                        Live Preview URL (Optional)
                      </label>
                      <input
                        value={previewUrl}
                        onChange={(e) => setPreviewUrl(e.target.value)}
                        placeholder="http://localhost:3000"
                        className="w-full rounded-lg border border-black/[0.09] bg-white px-3 py-2 font-mono text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/40 focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100"
                      />
                    </div>
                  </div>
                )}
              </div>

              {formError && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-black/[0.06] bg-[#FAFAFA] px-6 py-3 dark:border-white/[0.06] dark:bg-[#0F0F12]">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-neutral-600 hover:bg-black/[0.05] dark:text-neutral-400 dark:hover:bg-white/[0.06]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-neutral-950 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
              >
                {saving
                  ? 'Saving…'
                  : editing === 'new'
                    ? 'Create Automation'
                    : 'Save Changes'}
              </button>
            </div>
          </form>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* LEFT LIST PANE */}
            <div className="flex w-[54%] flex-col border-r border-black/[0.06] dark:border-white/[0.06]">
              <div className="flex-1 overflow-y-auto p-3">
                {routines.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                    <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-black/[0.08] bg-[#FAFAFA] text-neutral-600 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-300">
                      <Clock className="h-4 w-4" />
                    </div>
                    <p className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                      No scheduled automations yet
                    </p>
                    <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                      Schedule Bots on cron, daily/weekday presets, or one-off timers
                      with optional shell prechecks and full run history.
                    </p>

                    <div className="mt-5 flex w-full max-w-sm flex-col gap-1.5 text-left">
                      <span className="px-1 text-[10px] font-medium uppercase tracking-wider text-neutral-400">
                        Quick Templates
                      </span>
                      {STARTER_TEMPLATES.map((tpl) => (
                        <button
                          key={tpl.name}
                          type="button"
                          onClick={() => openCreateForm(tpl)}
                          className="flex items-center justify-between rounded-lg border border-black/[0.07] bg-[#FAFAFA] px-3 py-2 text-left transition-colors hover:border-black/[0.15] hover:bg-black/[0.03] dark:border-white/[0.07] dark:bg-[#0F0F12] dark:hover:border-white/[0.16] dark:hover:bg-white/[0.04]"
                        >
                          <div className="min-w-0 pr-2">
                            <div className="truncate text-xs font-medium text-neutral-900 dark:text-neutral-100">
                              {tpl.name}
                            </div>
                            <div className="truncate text-[10px] text-neutral-500 dark:text-neutral-400">
                              {tpl.goal}
                            </div>
                          </div>
                          <Plus className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : filteredRoutines.length === 0 ? (
                  <div className="py-12 text-center text-xs text-neutral-400">
                    No automations match your filter.
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {filteredRoutines.map((r) => {
                      const isSelected = r.id === selectedId
                      const isRunning = runningId === r.id
                      return (
                        <div
                          key={r.id}
                          onClick={() => setSelectedId(r.id)}
                          className={`group flex cursor-pointer flex-col gap-1.5 rounded-xl border p-3 transition-colors ${
                            isSelected
                              ? 'border-black/[0.14] bg-[#FAFAFA] dark:border-white/[0.14] dark:bg-[#141417]'
                              : 'border-black/[0.05] bg-white hover:border-black/[0.1] hover:bg-[#FAFAFA]/60 dark:border-white/[0.05] dark:bg-[#09090B] dark:hover:border-white/[0.1] dark:hover:bg-[#0F0F12]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <button
                                type="button"
                                role="switch"
                                aria-checked={r.enabled}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void onToggleRoutine(r.id, !r.enabled).then(() =>
                                    loadRoutines()
                                  )
                                }}
                                className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                                  r.enabled
                                    ? 'bg-neutral-950 dark:bg-neutral-100'
                                    : 'bg-neutral-200 dark:bg-neutral-700'
                                }`}
                                title={r.enabled ? 'Pause automation' : 'Enable automation'}
                              >
                                <span
                                  className={`inline-block h-3 w-3 transform rounded-full transition-transform ${
                                    r.enabled
                                      ? 'translate-x-3.5 bg-white dark:bg-neutral-950'
                                      : 'translate-x-0.5 bg-white dark:bg-neutral-300'
                                  }`}
                                />
                              </button>
                              <span
                                className={`truncate text-xs font-medium ${
                                  r.enabled
                                    ? 'text-neutral-950 dark:text-neutral-50'
                                    : 'text-neutral-400 dark:text-neutral-500'
                                }`}
                              >
                                {r.name}
                              </span>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                disabled={isRunning}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleRunNow(r.id)
                                }}
                                className="flex h-6 items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 text-[11px] font-medium text-neutral-700 transition-colors hover:bg-neutral-950 hover:text-white disabled:opacity-40 dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-200 dark:hover:bg-neutral-100 dark:hover:text-neutral-950"
                                title="Run now (bypasses precheck)"
                              >
                                <Play className="h-2.5 w-2.5" />
                                {isRunning ? '…' : 'Run'}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  openEditForm(r)
                                }}
                                className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 opacity-0 transition-opacity hover:bg-black/[0.06] hover:text-neutral-900 group-hover:opacity-100 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                                title="Edit automation"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void onDeleteRoutine(r.id).then(() => loadRoutines())
                                }}
                                className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 opacity-0 transition-opacity hover:bg-black/[0.06] hover:text-rose-500 group-hover:opacity-100 dark:hover:bg-white/[0.08] dark:hover:text-rose-400"
                                title="Delete automation"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          <p className="line-clamp-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                            {r.goal}
                          </p>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-neutral-400 dark:text-neutral-500">
                            <div className="flex items-center gap-2">
                              <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-medium text-neutral-600 dark:bg-white/[0.07] dark:text-neutral-300">
                                {formatScheduleLabel(r)}
                              </span>
                              <span className="uppercase tracking-wide">
                                {r.runtime.replace('_', ' ')}
                              </span>
                              {r.model && (
                                <span className="font-mono text-neutral-500 dark:text-neutral-400">
                                  {r.model}
                                </span>
                              )}
                              <span className="truncate font-mono">
                                {folderBasename(r.repo_path)}
                              </span>
                              {r.precheck_cmd && (
                                <span
                                  className="inline-flex items-center gap-0.5 text-neutral-500 dark:text-neutral-400"
                                  title={`Precheck: ${r.precheck_cmd}`}
                                >
                                  <Terminal className="h-2.5 w-2.5" />
                                  guard
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              {r.last_run_status === 'dispatched' && (
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" title="Last run dispatched" />
                              )}
                              {r.last_run_status === 'skipped_precheck' && (
                                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title="Last run skipped by precheck" />
                              )}
                              {r.last_run_status === 'failed' && (
                                <span className="h-1.5 w-1.5 rounded-full bg-rose-500" title="Last run failed" />
                              )}
                              <span>
                                {r.enabled
                                  ? `Next ${formatTimestamp(r.next_run_at)}`
                                  : 'Paused'}
                              </span>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT DETAIL & RUN HISTORY INSPECTOR */}
            <div className="flex w-[46%] flex-col bg-[#FAFAFA]/50 dark:bg-[#0F0F12]/50">
              {selectedRoutine ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {/* Detail Summary */}
                  <div className="shrink-0 space-y-3 border-b border-black/[0.06] p-4 dark:border-white/[0.06]">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate text-sm font-semibold text-neutral-950 dark:text-neutral-50">
                            {selectedRoutine.name}
                          </h3>
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                              selectedRoutine.enabled
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                : 'bg-black/[0.06] text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400'
                            }`}
                          >
                            {selectedRoutine.enabled ? 'Active' : 'Paused'}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                          {formatScheduleLabel(selectedRoutine)}
                          {selectedRoutine.cron_expr
                            ? ` · ${selectedRoutine.cron_expr}`
                            : ''}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditForm(selectedRoutine)}
                          className="rounded-lg border border-black/[0.08] bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 hover:bg-black/[0.03] dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={runningId === selectedRoutine.id}
                          onClick={() => void handleRunNow(selectedRoutine.id)}
                          className="flex items-center gap-1 rounded-lg bg-neutral-950 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                          title="Trigger immediately (bypasses precheck)"
                        >
                          <Play className="h-2.5 w-2.5" />
                          Run Now
                        </button>
                      </div>
                    </div>

                    <div className="rounded-lg border border-black/[0.06] bg-white p-2.5 text-xs leading-relaxed text-neutral-700 dark:border-white/[0.06] dark:bg-[#09090B] dark:text-neutral-300">
                      {selectedRoutine.goal}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div className="rounded-lg bg-black/[0.03] px-2.5 py-1.5 dark:bg-white/[0.03]">
                        <div className="text-[10px] text-neutral-400">Workspace</div>
                        <div
                          className="truncate font-mono text-neutral-800 dark:text-neutral-200"
                          title={selectedRoutine.repo_path}
                        >
                          {folderBasename(selectedRoutine.repo_path)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-black/[0.03] px-2.5 py-1.5 dark:bg-white/[0.03]">
                        <div className="text-[10px] text-neutral-400">Next Run</div>
                        <div className="truncate text-neutral-800 dark:text-neutral-200">
                          {selectedRoutine.enabled
                            ? formatTimestamp(selectedRoutine.next_run_at)
                            : 'Paused'}
                        </div>
                      </div>
                    </div>

                    {selectedRoutine.precheck_cmd && (
                      <div className="rounded-lg border border-black/[0.06] bg-white px-2.5 py-1.5 dark:border-white/[0.06] dark:bg-[#09090B]">
                        <div className="flex items-center justify-between text-[10px] text-neutral-400">
                          <span className="flex items-center gap-1">
                            <Terminal className="h-2.5 w-2.5" />
                            Precheck Command
                          </span>
                          <span>{selectedRoutine.precheck_timeout_secs}s timeout</span>
                        </div>
                        <code className="mt-0.5 block truncate font-mono text-[11px] text-neutral-700 dark:text-neutral-300">
                          {selectedRoutine.precheck_cmd}
                        </code>
                      </div>
                    )}
                  </div>

                  {/* Run History Timeline */}
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div className="flex shrink-0 items-center justify-between px-4 py-2.5">
                      <span className="flex items-center gap-1.5 text-[11px] font-semibold text-neutral-700 dark:text-neutral-300">
                        <History className="h-3.5 w-3.5 text-neutral-400" />
                        Run History
                      </span>
                      <button
                        type="button"
                        onClick={() => void loadRuns(selectedRoutine.id)}
                        className="rounded p-1 text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-800 dark:hover:bg-white/[0.06] dark:hover:text-neutral-200"
                        title="Refresh history"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${loadingRuns ? 'animate-spin' : ''}`}
                        />
                      </button>
                    </div>

                    <div className="flex-1 overflow-y-auto px-4 pb-4">
                      {runs.length === 0 ? (
                        <p className="py-6 text-center text-[11px] text-neutral-400 dark:text-neutral-500">
                          No runs recorded yet. Click Run Now to test immediately.
                        </p>
                      ) : (
                        <div className="flex flex-col gap-2">
                          {runs.map((run) => (
                            <div
                              key={run.id}
                              className="rounded-lg border border-black/[0.06] bg-white p-2.5 dark:border-white/[0.06] dark:bg-[#09090B]"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  {run.status === 'dispatched' && (
                                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                                  )}
                                  {run.status === 'skipped_precheck' && (
                                    <SkipForward className="h-3.5 w-3.5 text-amber-500" />
                                  )}
                                  {run.status === 'failed' && (
                                    <AlertCircle className="h-3.5 w-3.5 text-rose-500" />
                                  )}
                                  <span className="text-[11px] font-medium text-neutral-900 dark:text-neutral-100">
                                    {run.status === 'dispatched'
                                      ? 'Dispatched'
                                      : run.status === 'skipped_precheck'
                                        ? 'Skipped (precheck)'
                                        : 'Failed'}
                                  </span>
                                  <span className="rounded bg-black/[0.05] px-1 py-0.5 text-[9px] uppercase text-neutral-500 dark:bg-white/[0.07] dark:text-neutral-400">
                                    {run.trigger_source}
                                  </span>
                                </div>

                                <span className="text-[10px] text-neutral-400">
                                  {formatTimestamp(run.started_at)}
                                </span>
                              </div>

                              {run.bot_id && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onSelectBot(run.bot_id!)
                                    onClose()
                                  }}
                                  className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-neutral-700 hover:text-neutral-950 hover:underline dark:text-neutral-300 dark:hover:text-neutral-50"
                                >
                                  Open Bot workspace
                                  <ArrowUpRight className="h-3 w-3" />
                                </button>
                              )}

                              {(run.precheck_output || run.error_message) && (
                                <pre className="mt-1.5 max-h-20 overflow-auto rounded bg-black/[0.03] px-2 py-1 font-mono text-[10px] text-neutral-600 dark:bg-white/[0.04] dark:text-neutral-400">
                                  {run.error_message || run.precheck_output}
                                </pre>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex h-full items-center justify-center px-6 text-center text-xs text-neutral-400 dark:text-neutral-500">
                  Select an automation to inspect its schedule, precheck, and run
                  history.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
