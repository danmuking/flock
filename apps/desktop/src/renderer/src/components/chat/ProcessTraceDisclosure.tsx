import React, { useMemo, useState, useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Crosshair,
  FilePenLine,
  FileText,
  FolderOpen,
  GitFork,
  Globe,
  Loader2,
  Search,
  ShieldAlert,
  Terminal,
  Wrench,
  XCircle
} from 'lucide-react'
import { EASE_OUT_FAST } from '../../utils/motion'
import type { BotStatus, BotTimelineStep } from '../../types/protocol'

/**
 * Classifies whether a non-user step is a compact tool/activity trace (collapsible card)
 * versus a substantive AI response (rendered prominently in Markdown).
 */
export function isActivityStep(step: BotTimelineStep): boolean {
  if (
    step.kind === 'system' &&
    (/^(spawned worker bot|model switch rejected by acp:|acp_model_error:)/i.test(
      step.text.trim()
    ))
  ) {
    return false
  }
  if (
    step.kind === 'tool' ||
    step.kind === 'system' ||
    step.kind === 'approval' ||
    step.kind === 'guard'
  ) {
    return true
  }
  if (step.kind !== 'bot') return false
  const t = step.text.trim()
  if (t.includes('\n') || t.includes('```') || t.length > 140) return false
  return /^(Analyzing|Reading|Read |Editing|Edited|Running|Ran |Opened |Searching|Checking|Compiling|Building|Testing|Writing|Inspecting|Fetching)/i.test(
    t
  )
}

function parseToolStep(step: BotTimelineStep): {
  label: string
  target: string | null
  icon: React.ReactNode
} {
  if (step.kind === 'guard') {
    return {
      label: 'Guard',
      target: step.text,
      icon: <ShieldAlert className="h-3 w-3 shrink-0 text-rose-500" />
    }
  }
  const text = step.text.trim()
  const colonIdx = text.indexOf(':')
  const rawLabel =
    colonIdx > 0 && colonIdx <= 24 ? text.slice(0, colonIdx).trim() : ''
  const target =
    colonIdx > 0 && colonIdx <= 24 ? text.slice(colonIdx + 1).trim() : null
  const lower = (rawLabel || text).toLowerCase()

  if (
    lower.startsWith('shell') ||
    lower.startsWith('bash') ||
    lower.startsWith('ran') ||
    lower.startsWith('running')
  ) {
    return {
      label: rawLabel || 'Shell',
      target: target ?? text,
      icon: <Terminal className="h-3 w-3 shrink-0 text-neutral-500 dark:text-neutral-400" />
    }
  }
  if (lower.startsWith('read') || lower.startsWith('view')) {
    return {
      label: rawLabel || 'Read',
      target: target ?? text,
      icon: <FileText className="h-3 w-3 shrink-0 text-neutral-500 dark:text-neutral-400" />
    }
  }
  if (lower.startsWith('edit') || lower.startsWith('write')) {
    return {
      label: rawLabel || 'Edit',
      target: target ?? text,
      icon: <FilePenLine className="h-3 w-3 shrink-0 text-neutral-500 dark:text-neutral-400" />
    }
  }
  if (lower.startsWith('search') || lower.startsWith('grep')) {
    return {
      label: rawLabel || 'Search',
      target: target ?? text,
      icon: <Search className="h-3 w-3 shrink-0 text-neutral-500 dark:text-neutral-400" />
    }
  }
  if (lower.startsWith('list') || lower.startsWith('glob')) {
    return {
      label: rawLabel || 'List',
      target: target ?? text,
      icon: <FolderOpen className="h-3 w-3 shrink-0 text-neutral-500 dark:text-neutral-400" />
    }
  }
  if (lower.startsWith('task') || lower.startsWith('spawned worker')) {
    return {
      label: rawLabel || 'Task',
      target: target ?? text,
      icon: <GitFork className="h-3 w-3 shrink-0 text-neutral-500 dark:text-neutral-400" />
    }
  }
  if (lower.startsWith('web') || lower.startsWith('fetch') || lower.startsWith('opened')) {
    return {
      label: rawLabel || 'Web',
      target: target ?? text,
      icon: <Globe className="h-3 w-3 shrink-0 text-neutral-500 dark:text-neutral-400" />
    }
  }

  return {
    label: rawLabel || (step.kind === 'tool' ? 'Tool' : 'Activity'),
    target: target ?? text,
    icon: <Wrench className="h-3 w-3 shrink-0 text-neutral-400 dark:text-neutral-500" />
  }
}

export function formatTraceDuration(totalSec: number): string {
  if (totalSec <= 0) return ''
  if (totalSec < 60) return `${totalSec}s`
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60)
    return `${hrs}h ${mins % 60}m`
  }
  return secs > 0 && mins < 5 ? `${mins}m ${secs}s` : `${mins}m`
}

export function getFileTypeBadge(fileName: string): { label: string; className: string } | null {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  switch (ext) {
    case 'rs':
      return {
        label: 'R',
        className: 'bg-orange-500/12 text-orange-600 dark:bg-orange-500/20 dark:text-orange-300'
      }
    case 'ts':
    case 'tsx':
      return {
        label: 'TS',
        className: 'bg-sky-500/12 text-sky-600 dark:bg-sky-500/20 dark:text-sky-300'
      }
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return {
        label: 'JS',
        className: 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
      }
    case 'py':
      return {
        label: 'PY',
        className: 'bg-blue-500/12 text-blue-600 dark:bg-blue-500/20 dark:text-blue-300'
      }
    case 'go':
      return {
        label: 'GO',
        className: 'bg-cyan-500/12 text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-300'
      }
    case 'md':
    case 'mdx':
      return {
        label: 'M',
        className: 'bg-neutral-500/12 text-neutral-600 dark:bg-white/[0.1] dark:text-neutral-300'
      }
    case 'json':
    case 'toml':
    case 'yaml':
    case 'yml':
      return {
        label: '{}',
        className: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
      }
    case 'css':
    case 'scss':
      return {
        label: '#',
        className: 'bg-violet-500/12 text-violet-600 dark:bg-violet-500/20 dark:text-violet-300'
      }
    case 'html':
    case 'htm':
    case 'svg':
      return {
        label: '<>',
        className: 'bg-rose-500/12 text-rose-600 dark:bg-rose-500/20 dark:text-rose-300'
      }
    default:
      return null
  }
}

type TraceRowCategory = 'read' | 'edit' | 'command' | 'search' | 'guard' | 'other'

export function classifyTraceStep(step: BotTimelineStep): {
  category: TraceRowCategory
  verb: string
  target: string
  fileName: string | null
  lineRange: string | null
  added: number | null
  removed: number | null
  rawDetail: string
} {
  const parsed = parseToolStep(step)
  const labelLower = parsed.label.toLowerCase()
  const raw = (parsed.target ?? step.text).trim()

  // Extract optional diff counts like `+6 -0` or `(+12, -3)`
  const diffMatch = raw.match(/\+(\d+)\s*[-,/\s]*-(\d+)/)
  const added = diffMatch ? Number(diffMatch[1]) : null
  const removed = diffMatch ? Number(diffMatch[2]) : null

  // Extract optional line range like `#L1-90` or `:10-40`
  const lineMatch = raw.match(/(?:#L|L)(\d+(?:-\d+)?)|:(\d+(?:-\d+)?)\b/)
  const lineRange = lineMatch ? `#L${lineMatch[1] || lineMatch[2]}` : null

  // Extract filename from path-like tokens
  const pathMatch = raw.match(
    /(?:^|[\s"'`(])((?:[\w./-]+\/)?[\w.-]+\.(?:rs|tsx?|jsx?|mjs|cjs|py|go|md|mdx|json|toml|ya?ml|css|scss|html?|svg|sh|sql))/i
  )
  const fullPath = pathMatch ? pathMatch[1] : null
  const fileName = fullPath ? fullPath.split('/').pop() ?? fullPath : null

  if (step.kind === 'guard') {
    return {
      category: 'guard',
      verb: '已拦截',
      target: raw,
      fileName: null,
      lineRange: null,
      added: null,
      removed: null,
      rawDetail: step.text
    }
  }
  if (
    labelLower.startsWith('read') ||
    labelLower.startsWith('view') ||
    labelLower.startsWith('analyz') ||
    labelLower.startsWith('inspect')
  ) {
    return {
      category: 'read',
      verb: '已分析',
      target: fileName ?? raw,
      fileName,
      lineRange,
      added: null,
      removed: null,
      rawDetail: step.text
    }
  }
  if (labelLower.startsWith('edit') || labelLower.startsWith('write')) {
    return {
      category: 'edit',
      verb: '已编辑',
      target: fileName ?? raw,
      fileName,
      lineRange,
      added,
      removed,
      rawDetail: step.text
    }
  }
  if (
    labelLower.startsWith('search') ||
    labelLower.startsWith('grep') ||
    labelLower.startsWith('list') ||
    labelLower.startsWith('glob')
  ) {
    return {
      category: 'search',
      verb: parsed.label,
      target: raw,
      fileName: null,
      lineRange: null,
      added: null,
      removed: null,
      rawDetail: step.text
    }
  }
  if (
    labelLower.startsWith('shell') ||
    labelLower.startsWith('bash') ||
    labelLower.startsWith('ran') ||
    labelLower.startsWith('running')
  ) {
    return {
      category: 'command',
      verb: '运行命令',
      target: raw,
      fileName: null,
      lineRange: null,
      added: null,
      removed: null,
      rawDetail: step.text
    }
  }
  return {
    category: 'other',
    verb: parsed.label,
    target: raw,
    fileName,
    lineRange,
    added,
    removed,
    rawDetail: step.text
  }
}

export function summarizeActionCategories(categories: TraceRowCategory[]): string {
  const seen = new Set(categories)
  const parts: string[] = []
  if (seen.has('read') || seen.has('search')) parts.push('Explored files')
  if (seen.has('command')) parts.push('ran commands')
  if (seen.has('edit')) parts.push('edited files')
  if (seen.has('guard')) parts.push('blocked action')
  if (parts.length === 0) return 'Worked through steps'
  const joined = parts.join(', ')
  return joined.charAt(0).toUpperCase() + joined.slice(1)
}

export const ProcessTraceDisclosure: React.FC<{
  steps: BotTimelineStep[]
  isLive: boolean
}> = ({ steps, isLive }) => {
  const [expanded, setExpanded] = useState(false)
  const [detailsExpanded, setDetailsExpanded] = useState(true)
  const [expandedRowIds, setExpandedRowIds] = useState<Record<string, boolean>>({})
  const [elapsedSec, setElapsedSec] = useState(0)

  useEffect(() => {
    if (!isLive) {
      setElapsedSec(0)
      return
    }
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [isLive])

  const thoughtSteps = steps.filter((s) => s.kind === 'thinking')
  const toolSteps = steps.filter((s) => s.kind !== 'thinking')
  const hasGuard = steps.some((s) => s.kind === 'guard')
  const latest = steps[steps.length - 1]

  const classifiedTools = useMemo(
    () => toolSteps.map((s) => ({ step: s, meta: classifyTraceStep(s) })),
    [toolSteps]
  )

  const durationLabel = useMemo(() => {
    if (isLive) return formatTraceDuration(elapsedSec)
    if (steps.length < 2) return ''
    const firstMs = Date.parse(steps[0].timestamp)
    const lastMs = Date.parse(steps[steps.length - 1].timestamp)
    if (!Number.isFinite(firstMs) || !Number.isFinite(lastMs) || lastMs <= firstMs) {
      return ''
    }
    return formatTraceDuration(Math.max(1, Math.round((lastMs - firstMs) / 1000)))
  }, [isLive, elapsedSec, steps])

  const groupSummary = useMemo(
    () => summarizeActionCategories(classifiedTools.map((c) => c.meta.category)),
    [classifiedTools]
  )

  let headerText: string
  if (isLive) {
    if (latest.kind === 'thinking') {
      headerText = durationLabel ? `思考中 ${durationLabel}` : '思考中…'
    } else {
      headerText = durationLabel ? `工作中 ${durationLabel}` : '工作中…'
    }
  } else if (hasGuard) {
    headerText =
      steps.length === 1 ? '已拦截操作' : `已工作${durationLabel ? ` ${durationLabel}` : ''} · 1 项已拦截`
  } else if (toolSteps.length > 0) {
    headerText = durationLabel ? `已工作 ${durationLabel}` : `已工作 · ${toolSteps.length} 步`
  } else {
    headerText =
      thoughtSteps.length > 1
        ? `思考过程 (${thoughtSteps.length})`
        : '思考过程'
  }

  return (
    <div className="ml-10 min-w-0 -my-1">
      {/* Top quiet header: 已工作 3m ⌄ */}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className={`group inline-flex max-w-full items-center gap-1 rounded-md py-0.5 text-left text-[12.5px] transition-colors ${
          hasGuard
            ? 'text-rose-600 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300'
            : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
        }`}
      >
        {isLive && !hasGuard ? (
          <Loader2 className="mr-0.5 h-3 w-3 shrink-0 animate-spin text-emerald-500" />
        ) : hasGuard ? (
          <ShieldAlert className="mr-0.5 h-3 w-3 shrink-0 text-rose-500" />
        ) : null}
        <span className="truncate font-normal">{headerText}</span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" />
        )}
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="trace-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={EASE_OUT_FAST}
            className="overflow-hidden"
          >
            <div className="mt-1 flex flex-col gap-1 pl-3">
          {/* Optional thinking paragraphs */}
          {thoughtSteps.map((s) => (
            <div
              key={s.id}
              className="flex min-w-0 items-start gap-2 py-0.5 text-[12px] text-neutral-500 dark:text-neutral-400"
            >
              <Brain className="mt-1 h-3 w-3 shrink-0 opacity-50" />
              <p className="min-w-0 flex-1 whitespace-pre-wrap break-words leading-relaxed [overflow-wrap:anywhere]">
                {s.text}
              </p>
            </div>
          ))}

          {/* Nested semantic action group */}
          {classifiedTools.length > 0 && (
            <div className="flex flex-col gap-0.5">
              <button
                type="button"
                aria-expanded={detailsExpanded}
                onClick={() => setDetailsExpanded((v) => !v)}
                className="group inline-flex w-fit max-w-full items-center gap-1 py-0.5 text-left text-[12px] text-neutral-500 transition-colors hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200"
              >
                <span className="truncate">{groupSummary}</span>
                {detailsExpanded ? (
                  <ChevronDown className="h-3 w-3 shrink-0 opacity-55 transition-opacity group-hover:opacity-100" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 opacity-55 transition-opacity group-hover:opacity-100" />
                )}
              </button>

              {detailsExpanded && (
                <div className="mt-0.5 flex flex-col gap-1 pl-2.5">
                  {classifiedTools.map(({ step: s, meta }, idx) => {
                    const isRowLive = isLive && s.id === latest.id && idx === classifiedTools.length - 1
                    const badge = meta.fileName ? getFileTypeBadge(meta.fileName) : null
                    const isRowOpen = Boolean(expandedRowIds[s.id])
                    const isExpandable =
                      meta.category === 'command' ||
                      meta.category === 'search' ||
                      meta.rawDetail.length > 64

                    if (meta.category === 'read' || meta.category === 'edit') {
                      return (
                        <div
                          key={s.id}
                          className="flex min-w-0 items-center gap-1.5 py-0.5 text-[12px] leading-5"
                        >
                          {isRowLive ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-emerald-500" />
                          ) : (
                            <span className="shrink-0 text-neutral-400 dark:text-neutral-500">
                              {meta.verb}
                            </span>
                          )}
                          {badge && (
                            <span
                              className={`inline-flex h-4 min-w-[16px] shrink-0 items-center justify-center rounded px-1 font-mono text-[9px] font-semibold leading-none ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          )}
                          <span className="truncate font-normal text-neutral-700 dark:text-neutral-200">
                            {meta.target}
                          </span>
                          {meta.lineRange && meta.category === 'read' && (
                            <span className="shrink-0 font-mono text-[11px] text-neutral-400 dark:text-neutral-500">
                              {meta.lineRange}
                            </span>
                          )}
                          {meta.category === 'edit' &&
                            (meta.added !== null || meta.removed !== null) && (
                              <span className="ml-0.5 inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
                                <span className="text-emerald-600 dark:text-emerald-400">
                                  +{meta.added ?? 0}
                                </span>
                                <span className="text-rose-500 dark:text-rose-400">
                                  -{meta.removed ?? 0}
                                </span>
                              </span>
                            )}
                        </div>
                      )
                    }

                    return (
                      <div key={s.id} className="flex min-w-0 flex-col">
                        <button
                          type="button"
                          onClick={() => {
                            if (!isExpandable) return
                            setExpandedRowIds((prev) => ({
                              ...prev,
                              [s.id]: !prev[s.id]
                            }))
                          }}
                          className={`group flex min-w-0 items-center gap-1.5 py-0.5 text-left text-[12px] leading-5 ${
                            isExpandable ? 'cursor-pointer' : 'cursor-default'
                          }`}
                        >
                          {isRowLive && (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-emerald-500" />
                          )}
                          <span
                            className={`truncate ${
                              meta.category === 'guard'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-neutral-600 group-hover:text-neutral-950 dark:text-neutral-300 dark:group-hover:text-white'
                            }`}
                          >
                            {meta.category === 'command' && meta.target.length <= 68
                              ? meta.target
                              : meta.verb !== meta.target
                                ? `${meta.verb}: ${meta.target}`
                                : meta.target}
                          </span>
                          {isExpandable && (
                            isRowOpen ? (
                              <ChevronDown className="h-3 w-3 shrink-0 text-neutral-400" />
                            ) : (
                              <ChevronRight className="h-3 w-3 shrink-0 text-neutral-400 opacity-60 group-hover:opacity-100" />
                            )
                          )}
                        </button>
                        {isRowOpen && (
                          <pre className="mt-1 max-h-40 overflow-auto rounded-lg bg-black/[0.03] px-2.5 py-2 font-mono text-[10.5px] leading-relaxed text-neutral-600 dark:bg-white/[0.04] dark:text-neutral-300">
                            {meta.rawDetail}
                          </pre>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export const LiveStatusIndicator: React.FC<{
  status: BotStatus
}> = ({ status }) => {
  const [elapsedSec, setElapsedSec] = useState(0)

  useEffect(() => {
    setElapsedSec(0)
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [status])

  const label =
    status === 'coding'
      ? 'Working…'
      : status === 'inspecting_ui'
        ? 'Inspecting UI…'
        : 'Thinking…'

  return (
    <div className="flock-fade-up ml-10 flex items-center gap-2 py-0.5 text-[12px] text-neutral-400 dark:text-neutral-500">
      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-emerald-500" />
      <span className="flock-shimmer-text">{label}</span>
      {elapsedSec > 0 && (
        <span className="font-mono text-[10px] opacity-70">{elapsedSec}s</span>
      )}
    </div>
  )
}
