import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronRight,
  FilePenLine,
  FileText,
  FolderOpen,
  GitFork,
  Globe,
  Search,
  ShieldAlert,
  Terminal,
  Wrench
} from 'lucide-react'
import { highlightCode } from './codeHighlight'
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
      icon: <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-500" />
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
      icon: <Terminal className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400" />
    }
  }
  if (lower.startsWith('read') || lower.startsWith('view')) {
    return {
      label: rawLabel || 'Read',
      target: target ?? text,
      icon: <FileText className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
    }
  }
  if (lower.startsWith('edit') || lower.startsWith('write')) {
    return {
      label: rawLabel || 'Edit',
      target: target ?? text,
      icon: <FilePenLine className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400" />
    }
  }
  if (lower.startsWith('search') || lower.startsWith('grep')) {
    return {
      label: rawLabel || 'Search',
      target: target ?? text,
      icon: <Search className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
    }
  }
  if (lower.startsWith('list') || lower.startsWith('glob')) {
    return {
      label: rawLabel || 'List',
      target: target ?? text,
      icon: <FolderOpen className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
    }
  }
  if (lower.startsWith('task') || lower.startsWith('spawned worker')) {
    return {
      label: rawLabel || 'Task',
      target: target ?? text,
      icon: <GitFork className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
    }
  }
  if (lower.startsWith('web') || lower.startsWith('fetch') || lower.startsWith('opened')) {
    return {
      label: rawLabel || 'Web',
      target: target ?? text,
      icon: <Globe className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
    }
  }

  return {
    label: rawLabel || (step.kind === 'tool' ? 'Tool' : 'Activity'),
    target: target ?? text,
    icon: <Wrench className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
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

const INLINE_STATUS_TAG_RE = /\s*\[(?:in_progress|running|pending|completed|done)\]/gi
const IN_PROGRESS_TAG_RE = /\[(?:in_progress|running|pending)\]/i

const BARE_TOOL_NAME_RE = /^(?:bash|shell|edit|write|read|view|search|grep|glob|list|tool|activity|task|web)$/i

function stripStatusTags(text: string): string {
  return text.replace(INLINE_STATUS_TAG_RE, '').replace(/\s{2,}/g, ' ').trim()
}

function isBarePlaceholder(target: string): boolean {
  const cleaned = stripStatusTags(target)
  return cleaned.length === 0 || BARE_TOOL_NAME_RE.test(cleaned)
}

const LEADING_TOOL_PREFIX_RE =
  /^(?:edit(?:ed|ing)?|writ(?:e|ten|ing)|ran|run(?:ning)?|bash|shell|read(?:ing)?|view(?:ed|ing)?|search(?:ed|ing)?|grep|glob|list(?:ed|ing)?|tool|activity)\s*:?\s*/i

function hasMeaningfulDetail(rawDetail: string, verb: string, target: string): boolean {
  const cleaned = stripStatusTags(rawDetail)
  if (!cleaned || BARE_TOOL_NAME_RE.test(cleaned)) return false
  if (cleaned.includes('\n')) return true
  const normDetail = cleaned.toLowerCase()
  const normTarget = target.trim().toLowerCase()
  const normVerb = verb.trim().toLowerCase()
  if (normDetail === normTarget || normDetail === normVerb) return false
  if (normDetail === `${normVerb} ${normTarget}` || normDetail === `${normVerb}: ${normTarget}`) {
    return false
  }
  const strippedPrefix = cleaned.replace(LEADING_TOOL_PREFIX_RE, '').trim().toLowerCase()
  if (strippedPrefix === normTarget || strippedPrefix.length === 0) {
    return false
  }
  return cleaned.length > target.trim().length + 4
}

const SpinnerRing: React.FC<{ className?: string }> = ({ className = 'h-3 w-3' }) => (
  <svg
    className={`flock-spin-ring shrink-0 text-neutral-800 dark:text-neutral-200 ${className}`}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.6" />
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
  </svg>
)

const ThinkingEqBars: React.FC = () => (
  <span className="flock-eq-bars shrink-0 text-neutral-700 dark:text-neutral-300" aria-hidden="true">
    <span className="flock-eq-bar" />
    <span className="flock-eq-bar" />
    <span className="flock-eq-bar" />
  </span>
)

export function classifyTraceStep(step: BotTimelineStep): {
  category: TraceRowCategory
  verb: string
  target: string
  fullPath: string | null
  fileName: string | null
  lineRange: string | null
  added: number | null
  removed: number | null
  rawDetail: string
  isInProgress: boolean
} {
  const parsed = parseToolStep(step)
  const labelLower = parsed.label.toLowerCase()
  const isInProgress = IN_PROGRESS_TAG_RE.test(step.text)
  const raw = stripStatusTags(parsed.target ?? step.text)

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
      verb: 'Blocked',
      target: raw,
      fullPath: null,
      fileName: null,
      lineRange: null,
      added: null,
      removed: null,
      rawDetail: step.text,
      isInProgress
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
      verb: 'Read',
      target: fullPath ?? fileName ?? raw,
      fullPath,
      fileName,
      lineRange,
      added: null,
      removed: null,
      rawDetail: step.text,
      isInProgress
    }
  }
  if (labelLower.startsWith('edit') || labelLower.startsWith('write')) {
    return {
      category: 'edit',
      verb: 'Edited',
      target: fullPath ?? fileName ?? raw,
      fullPath,
      fileName,
      lineRange,
      added,
      removed,
      rawDetail: step.text,
      isInProgress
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
      fullPath: null,
      fileName: null,
      lineRange: null,
      added: null,
      removed: null,
      rawDetail: step.text,
      isInProgress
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
      verb: 'Ran',
      target: raw,
      fullPath: null,
      fileName: null,
      lineRange: null,
      added: null,
      removed: null,
      rawDetail: step.text,
      isInProgress
    }
  }
  return {
    category: 'other',
    verb: parsed.label,
    target: raw,
    fullPath,
    fileName,
    lineRange,
    added,
    removed,
    rawDetail: step.text,
    isInProgress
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

function summarizeExploreGroup(
  items: Array<{ meta: ReturnType<typeof classifyTraceStep> }>
): string {
  let readCount = 0
  let searchCount = 0
  let otherCount = 0
  for (const { meta } of items) {
    if (meta.category === 'read') readCount += 1
    else if (meta.category === 'search') searchCount += 1
    else otherCount += 1
  }
  const parts: string[] = []
  if (readCount > 0) {
    parts.push(`${readCount} ${readCount === 1 ? 'file' : 'files'}`)
  }
  if (searchCount > 0) {
    parts.push(`${searchCount} ${searchCount === 1 ? 'search' : 'searches'}`)
  }
  if (otherCount > 0) {
    parts.push(`${otherCount} ${otherCount === 1 ? 'step' : 'steps'}`)
  }
  if (parts.length === 0) return 'Explored workspace'
  return `Explored ${parts.join(', ')}`
}

function guessHighlightLang(rawDetail: string, fileName: string | null, category: TraceRowCategory): string {
  if (/^([+-]|@@ )/m.test(rawDetail)) return 'diff'
  if (category === 'command') return 'bash'
  const ext = fileName?.split('.').pop()?.toLowerCase()
  return ext || ''
}

const HighlightedTraceDetail: React.FC<{
  detail: string
  fileName: string | null
  category: TraceRowCategory
}> = React.memo(({ detail, fileName, category }) => {
  const highlighted = useMemo(() => {
    const lang = guessHighlightLang(detail, fileName, category)
    return highlightCode(detail, lang)
  }, [detail, fileName, category])

  return (
    <pre className="max-h-56 overflow-auto rounded-md border border-black/[0.06] bg-black/[0.015] px-2.5 py-2 font-mono text-[calc(var(--chat-code-size,12px)*0.92)] leading-[1.55] text-neutral-600 dark:border-white/[0.07] dark:bg-white/[0.02] dark:text-neutral-300">
      <code dangerouslySetInnerHTML={{ __html: highlighted.html }} />
    </pre>
  )
})
HighlightedTraceDetail.displayName = 'HighlightedTraceDetail'

export const ProcessTraceDisclosure: React.FC<{
  steps: BotTimelineStep[]
  isLive: boolean
}> = ({ steps, isLive }) => {
  // High-signal thoughts start open; low-signal explore & diff bars start collapsed by default
  const [thoughtOpen, setThoughtOpen] = useState(true)
  const [exploreOpen, setExploreOpen] = useState(false)
  const [expandedCardIds, setExpandedCardIds] = useState<Record<string, boolean>>({})
  const [settledFlash, setSettledFlash] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const prevLiveRef = useRef(isLive)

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

  // Tactile settle flash when a live trace finishes
  useEffect(() => {
    if (prevLiveRef.current && !isLive) {
      setSettledFlash(true)
      const t = window.setTimeout(() => setSettledFlash(false), 700)
      prevLiveRef.current = isLive
      return () => window.clearTimeout(t)
    }
    prevLiveRef.current = isLive
    return undefined
  }, [isLive])

  const thoughtSteps = useMemo(
    () => steps.filter((s) => s.kind === 'thinking'),
    [steps]
  )
  const toolSteps = useMemo(
    () => steps.filter((s) => s.kind !== 'thinking'),
    [steps]
  )

  const classifiedTools = useMemo(
    () => toolSteps.map((s) => ({ step: s, meta: classifyTraceStep(s) })),
    [toolSteps]
  )

  // Partition into low-signal (auto-collapsed) vs high-signal (visible inline, cards collapsed by default)
  const lowSignalTools = useMemo(
    () =>
      classifiedTools.filter(
        ({ meta }) =>
          meta.category === 'read' ||
          meta.category === 'search' ||
          meta.category === 'other'
      ),
    [classifiedTools]
  )
  const highSignalTools = useMemo(() => {
    const rawHigh = classifiedTools.filter(
      ({ meta }) =>
        meta.category === 'edit' ||
        meta.category === 'command' ||
        meta.category === 'guard'
    )

    // 1. Suppress bare placeholder steps (e.g. `Edit [in_progress]`) when a concrete step of
    //    the same category follows, or when settled with concrete siblings in the same group.
    const concreteCategories = new Set(
      rawHigh
        .filter(({ meta }) => !isBarePlaceholder(meta.target))
        .map(({ meta }) => meta.category)
    )

    const filtered = rawHigh.filter(({ step, meta }, idx) => {
      if (!isBarePlaceholder(meta.target)) return true
      const isRowLive = isLive && step.id === steps[steps.length - 1]?.id
      if (isRowLive) return true
      const next = rawHigh[idx + 1]
      if (next && next.meta.category === meta.category && !isBarePlaceholder(next.meta.target)) {
        return false
      }
      if (meta.category === 'edit' && concreteCategories.has('edit')) {
        return false
      }
      return true
    })

    // 2. Fold consecutive identical rows (same category + target + no distinct diff/detail)
    const folded: Array<{
      step: BotTimelineStep
      meta: ReturnType<typeof classifyTraceStep>
      count: number
      hasDetail: boolean
      cleanDetail: string
      displayTarget: string
    }> = []

    for (const item of filtered) {
      const bare = isBarePlaceholder(item.meta.target)
      const displayTarget = bare
        ? item.meta.category === 'command'
          ? 'shell command'
          : item.meta.category === 'edit'
            ? 'file'
            : item.meta.target
        : item.meta.target
      const cleanDetail = stripStatusTags(item.meta.rawDetail)
      const hasDetail = hasMeaningfulDetail(item.meta.rawDetail, item.meta.verb, item.meta.target)
      const prev = folded[folded.length - 1]
      const canFold =
        prev &&
        !hasDetail &&
        !prev.hasDetail &&
        prev.meta.category === item.meta.category &&
        prev.displayTarget === displayTarget &&
        prev.meta.added === null &&
        item.meta.added === null &&
        prev.meta.removed === null &&
        item.meta.removed === null

      if (canFold) {
        prev.count += 1
        prev.step = item.step
        prev.meta = item.meta
      } else {
        folded.push({
          step: item.step,
          meta: item.meta,
          count: 1,
          hasDetail,
          cleanDetail,
          displayTarget
        })
      }
    }

    return folded
  }, [classifiedTools, isLive, steps])

  const latest = steps[steps.length - 1]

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

  const exploreSummary = useMemo(
    () => summarizeExploreGroup(lowSignalTools),
    [lowSignalTools]
  )

  const isExploringLive =
    isLive &&
    lowSignalTools.length > 0 &&
    lowSignalTools[lowSignalTools.length - 1].step.id === latest?.id

  const isThinkingLive = isLive && latest?.kind === 'thinking'

  return (
    <div
      className={`min-w-0 flex flex-col gap-1.5 rounded-lg text-[var(--chat-trace-size,12px)] ${
        settledFlash ? 'flock-settle-flash' : ''
      }`}
    >
      {/* 1. Low-signal exploration (reads, searches, listings) — auto-collapsed by default */}
      {lowSignalTools.length > 0 && (
        <div className="min-w-0">
          <button
            type="button"
            data-trace-explore-toggle="1"
            aria-expanded={exploreOpen}
            onClick={() => setExploreOpen((v) => !v)}
            className="group inline-flex max-w-full items-center gap-1.5 rounded-md py-0.5 text-left text-neutral-500 transition-colors hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
          >
            {isExploringLive ? <SpinnerRing className="h-3 w-3" /> : null}
            <span className={`truncate ${isExploringLive ? 'flock-shimmer-text' : ''}`}>
              {isExploringLive
                ? `Exploring${durationLabel ? ` · ${durationLabel}` : '…'}`
                : `${exploreSummary}${durationLabel && thoughtSteps.length === 0 ? ` · ${durationLabel}` : ''}`}
            </span>
            <ChevronRight
              className={`flock-chevron-spin h-3 w-3 shrink-0 opacity-50 group-hover:opacity-100 ${
                exploreOpen ? 'is-open' : ''
              }`}
            />
          </button>

          <div
            className={`flock-smooth-drawer ${exploreOpen ? 'is-open' : ''}`}
            aria-hidden={!exploreOpen}
          >
            <div className="flock-smooth-drawer-inner">
              <div className="mt-1 flex flex-col gap-0.5 border-l border-black/[0.07] pl-2.5 dark:border-white/[0.09]">
                {lowSignalTools.map(({ step: s, meta }, idx) => {
                  const isRowLive = isLive && (s.id === latest?.id || meta.isInProgress)
                  return (
                    <div
                      key={s.id}
                      style={{ animationDelay: `${Math.min(idx * 24, 140)}ms` }}
                      className="flock-step-enter flex min-w-0 items-center gap-2 px-1 py-0.5 leading-5 text-neutral-500 dark:text-neutral-400"
                    >
                      {isRowLive ? (
                        <SpinnerRing className="h-3 w-3" />
                      ) : meta.category === 'search' ? (
                        <Search className="h-3 w-3 shrink-0 text-neutral-400/75 dark:text-neutral-500" />
                      ) : (
                        <FileText className="h-3 w-3 shrink-0 text-neutral-400/75 dark:text-neutral-500" />
                      )}
                      <span
                        className={`shrink-0 text-[11.5px] ${
                          isRowLive
                            ? 'font-medium text-neutral-800 dark:text-neutral-200'
                            : 'text-neutral-400 dark:text-neutral-500'
                        }`}
                      >
                        {meta.verb}
                      </span>
                      <span
                        className={`truncate font-mono text-[11px] ${
                          isRowLive
                            ? 'flock-shimmer-text text-neutral-800 dark:text-neutral-200'
                            : 'text-neutral-500 dark:text-neutral-400'
                        }`}
                      >
                        {meta.target}
                      </span>
                      {meta.lineRange && (
                        <span className="shrink-0 font-mono text-[10.5px] text-neutral-400/75 dark:text-neutral-500">
                          {meta.lineRange}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. Effective reasoning (thinking steps) — visible inline with subtle left rail & live flow */}
      {thoughtSteps.length > 0 && (
        <div className="min-w-0">
          <button
            type="button"
            data-trace-thought-toggle="1"
            aria-expanded={thoughtOpen}
            onClick={() => setThoughtOpen((v) => !v)}
            className="group inline-flex max-w-full items-center gap-1.5 rounded-md py-0.5 text-left text-neutral-500 transition-colors hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
          >
            {isThinkingLive && <ThinkingEqBars />}
            <span className={`truncate ${isThinkingLive ? 'flock-shimmer-text' : ''}`}>
              {isThinkingLive
                ? `Thinking${durationLabel ? ` · ${durationLabel}` : '…'}`
                : durationLabel
                  ? `Thought for ${durationLabel}`
                  : 'Thought process'}
            </span>
            <ChevronRight
              className={`flock-chevron-spin h-3 w-3 shrink-0 opacity-50 group-hover:opacity-100 ${
                thoughtOpen ? 'is-open' : ''
              }`}
            />
          </button>

          <div
            className={`flock-smooth-drawer ${thoughtOpen ? 'is-open' : ''}`}
            aria-hidden={!thoughtOpen}
          >
            <div className="flock-smooth-drawer-inner">
              <div
                className={`flock-thinking-rail mt-1 flex flex-col gap-1.5 ${
                  isThinkingLive ? 'is-live' : ''
                }`}
              >
                {thoughtSteps.map((s, idx) => (
                  <p
                    key={s.id}
                    style={{ animationDelay: `${Math.min(idx * 30, 120)}ms` }}
                    className="flock-step-enter min-w-0 whitespace-pre-wrap break-words leading-[1.55] text-neutral-500 [overflow-wrap:anywhere] dark:text-neutral-400"
                  >
                    {s.text}
                  </p>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. High-signal action trace — borderless, single-icon, whisper-light rail */}
      {highSignalTools.length > 0 && (
        <div className="flex min-w-0 flex-col gap-0.5 border-l border-black/[0.07] pl-2.5 dark:border-white/[0.09]">
          {highSignalTools.map(({ step: s, meta, count, hasDetail, cleanDetail, displayTarget }, idx) => {
            const isCardOpen = hasDetail && Boolean(expandedCardIds[s.id])
            const isRowLive = isLive && (s.id === latest?.id || meta.isInProgress)
            const isGuard = meta.category === 'guard'
            const isEdit = meta.category === 'edit'

            const rowContent = (
              <div className="flex min-w-0 items-center gap-2">
                {isRowLive ? (
                  <SpinnerRing className="h-3 w-3" />
                ) : isGuard ? (
                  <ShieldAlert className="h-3 w-3 shrink-0 text-rose-500" />
                ) : isEdit ? (
                  <FilePenLine className="h-3 w-3 shrink-0 text-neutral-400/75 dark:text-neutral-500" />
                ) : (
                  <Terminal className="h-3 w-3 shrink-0 text-neutral-400/75 dark:text-neutral-500" />
                )}

                <span
                  className={`shrink-0 text-[11.5px] ${
                    isGuard
                      ? 'font-medium text-rose-600 dark:text-rose-400'
                      : isRowLive
                        ? 'font-medium text-neutral-900 dark:text-neutral-100'
                        : 'text-neutral-400 dark:text-neutral-500'
                  }`}
                >
                  {meta.verb}
                </span>

                <span
                  className={`truncate font-mono text-[11px] ${
                    isGuard
                      ? 'text-rose-700 dark:text-rose-300'
                      : isRowLive
                        ? 'flock-shimmer-text text-neutral-900 dark:text-neutral-100'
                        : 'text-neutral-500 dark:text-neutral-400'
                  }`}
                >
                  {displayTarget}
                </span>

                {count > 1 && (
                  <span className="shrink-0 font-mono text-[10.5px] text-neutral-400/80 dark:text-neutral-500">
                    ×{count}
                  </span>
                )}

                {isEdit && (meta.added !== null || meta.removed !== null) && (
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] tabular-nums">
                    <span className="text-emerald-600/85 dark:text-emerald-400/85">
                      +{meta.added ?? 0}
                    </span>
                    <span className="text-rose-500/85 dark:text-rose-400/85">
                      -{meta.removed ?? 0}
                    </span>
                  </span>
                )}
              </div>
            )

            return (
              <div
                key={s.id}
                data-trace-card={meta.category}
                style={{ animationDelay: `${Math.min(idx * 28, 140)}ms` }}
                className="flock-step-enter min-w-0"
              >
                {hasDetail ? (
                  <>
                    <button
                      type="button"
                      aria-expanded={isCardOpen}
                      onClick={() =>
                        setExpandedCardIds((prev) => ({
                          ...prev,
                          [s.id]: !prev[s.id]
                        }))
                      }
                      className={`group flex w-full min-w-0 items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left transition-colors ${
                        isGuard
                          ? 'text-rose-700 hover:bg-rose-500/[0.06] dark:text-rose-300'
                          : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.045]'
                      }`}
                    >
                      {rowContent}
                      <ChevronRight
                        className={`flock-chevron-spin h-3 w-3 shrink-0 text-neutral-400 transition-opacity ${
                          isCardOpen
                            ? 'is-open opacity-75'
                            : 'opacity-0 group-hover:opacity-60'
                        }`}
                      />
                    </button>

                    <div
                      className={`flock-smooth-drawer ${isCardOpen ? 'is-open' : ''}`}
                      aria-hidden={!isCardOpen}
                    >
                      <div className="flock-smooth-drawer-inner">
                        {isCardOpen && (
                          <div className="my-1 ml-5">
                            <HighlightedTraceDetail
                              detail={cleanDetail}
                              fileName={meta.fileName}
                              category={meta.category}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <div
                    className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-md px-1.5 py-1 ${
                      isGuard ? 'text-rose-700 dark:text-rose-300' : ''
                    }`}
                  >
                    {rowContent}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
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
    <div className="flock-fade-up flex items-center gap-2 py-0.5 text-[var(--chat-trace-size,12px)] text-neutral-500 dark:text-neutral-400">
      {status === 'thinking' ? (
        <ThinkingEqBars />
      ) : (
        <SpinnerRing className="h-3 w-3" />
      )}
      <span className="flock-shimmer-text">{label}</span>
      {elapsedSec > 0 && (
        <span className="font-mono text-[0.85em] tabular-nums opacity-65">
          {elapsedSec}s
        </span>
      )}
    </div>
  )
}
