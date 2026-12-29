import React, { useEffect, useMemo, useState } from 'react'
import { marked } from 'marked'
import { MermaidDiagram } from './MermaidDiagram'
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerUpLeft,
  Crosshair,
  FilePenLine,
  FileText,
  FolderOpen,
  GitFork,
  Globe,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  RotateCcw,
  Search,
  ShieldAlert,
  Terminal,
  User,
  Wrench,
  X,
  XCircle
} from 'lucide-react'
import type {
  BotCheckpoint,
  BotStatus,
  BotTimelineStep,
  StepAttachment
} from '../types/protocol'

function sanitizeHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<(iframe|object|embed|form)[\s\S]*?>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(iframe|object|embed|meta|base)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/href\s*=\s*(['"])\s*javascript:[^'"]*\1/gi, 'href="#"')
    .replace(/src\s*=\s*(['"])\s*javascript:[^'"]*\1/gi, '')
}

interface MarkdownBlock {
  type: 'prose' | 'code'
  content: string
  lang?: string
}

/**
 * Splits a Markdown string into prose segments and fenced code blocks so each code block
 * gets its own crisp header bar + 1-click Copy button (Orca / Cursor style).
 */
function splitMarkdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g
  let lastIdx = 0
  let match: RegExpExecArray | null

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      const prose = text.slice(lastIdx, match.index).trim()
      if (prose) blocks.push({ type: 'prose', content: prose })
    }
    blocks.push({
      type: 'code',
      lang: match[1] || 'text',
      content: match[2].replace(/\n$/, '')
    })
    lastIdx = match.index + match[0].length
  }

  if (lastIdx < text.length) {
    const rest = text.slice(lastIdx).trim()
    if (rest) blocks.push({ type: 'prose', content: rest })
  }

  return blocks
}

const CopyableCodeBlock: React.FC<{ code: string; lang?: string }> = ({
  code,
  lang
}) => {
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="my-2 min-w-0 max-w-full overflow-hidden rounded-xl border border-black/[0.07] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#0F0F12]">
      <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-1 text-[10px] text-neutral-400 dark:border-white/[0.06] dark:text-neutral-500">
        <span className="font-mono uppercase tracking-wider">
          {lang || 'code'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
        >
          {copied ? (
            <>
              <Check className="h-2.5 w-2.5 text-emerald-500" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-2.5 w-2.5" />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="max-w-full overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-neutral-800 dark:text-neutral-200">
        <code>{code}</code>
      </pre>
    </div>
  )
}

const ARTIFACT_EXT_RE =
  /\.(md|mdx|ts|tsx|js|jsx|mjs|cjs|rs|py|go|java|c|cpp|h|hpp|json|jsonc|yaml|yml|toml|html|htm|css|scss|svg|png|jpg|jpeg|webp|gif|pdf|csv|tsv|txt|sh|bash|zsh|sql|xml|log)(?::\d+(?::\d+)?)?(?:#L\d+(?:-L?\d+)?)?$/i

function looksLikeArtifactTarget(raw: string): boolean {
  const t = raw.trim()
  if (!t || t.length > 260 || /\s/.test(t)) return false
  if (/^https?:\/\//i.test(t) || /^file:\/\//i.test(t) || t.startsWith('~/')) return true
  if (ARTIFACT_EXT_RE.test(t)) return true
  // Relative path with slash and a filename dot (e.g. src/app.config)
  if (/^(?:\.?\.?\/)?[\w@.-]+(?:\/[\w@.-]+)+(?::\d+)?$/.test(t) && t.includes('.')) {
    return true
  }
  return false
}

function annotateArtifactCodeHtml(html: string): string {
  // Only annotate inline <code>...</code> (skip <pre><code>...</code></pre>)
  return html.replace(/<code(?![^>]*class=)([^>]*)>([^<]+)<\/code>/gi, (full, attrs, inner) => {
    const decoded = inner
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .trim()
    if (!looksLikeArtifactTarget(decoded)) return full
    const escapedAttr = decoded.replace(/"/g, '&quot;')
    return `<code${attrs} data-artifact-target="${escapedAttr}" class="cursor-pointer underline decoration-dotted decoration-neutral-400 underline-offset-2 transition-colors hover:text-neutral-950 hover:decoration-solid dark:decoration-neutral-500 dark:hover:text-white" title="Open ${escapedAttr} in Preview / Code">${inner}</code>`
  })
}

const MARKDOWN_HTML_CACHE_MAX = 512
const MARKDOWN_HTML_CACHE_MAX_BYTES = 8 * 1024 * 1024
const markdownHtmlCache = new Map<string, string>()
let markdownHtmlCacheBytes = 0

function renderCachedMarkdownHtml(content: string, annotateArtifacts: boolean): string {
  const key = `${annotateArtifacts ? '1' : '0'}:${content}`
  const hit = markdownHtmlCache.get(key)
  if (hit !== undefined) {
    // Refresh insertion order for LRU behavior
    markdownHtmlCache.delete(key)
    markdownHtmlCache.set(key, hit)
    return hit
  }
  const rawHtml = marked.parse(content, { gfm: true, breaks: true })
  const safe = sanitizeHtml(typeof rawHtml === 'string' ? rawHtml : '')
  const rendered = annotateArtifacts ? annotateArtifactCodeHtml(safe) : safe
  const entryBytes = (key.length + rendered.length) * 2
  markdownHtmlCache.set(key, rendered)
  markdownHtmlCacheBytes += entryBytes
  while (
    markdownHtmlCache.size > MARKDOWN_HTML_CACHE_MAX ||
    (markdownHtmlCacheBytes > MARKDOWN_HTML_CACHE_MAX_BYTES && markdownHtmlCache.size > 1)
  ) {
    const oldest = markdownHtmlCache.entries().next().value
    if (!oldest) break
    const [oldestKey, oldestVal] = oldest
    markdownHtmlCache.delete(oldestKey)
    markdownHtmlCacheBytes -= (oldestKey.length + oldestVal.length) * 2
  }
  return rendered
}

const MarkdownContent: React.FC<{
  text: string
  onOpenArtifact?: (target: string) => void
}> = React.memo(({ text, onOpenArtifact }) => {
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text])
  const annotateArtifacts = Boolean(onOpenArtifact)

  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onOpenArtifact) return
    const targetEl = e.target as HTMLElement | null
    if (!targetEl) return
    const anchor = targetEl.closest('a[href]') as HTMLAnchorElement | null
    if (anchor) {
      const href = anchor.getAttribute('href')?.trim()
      if (href && href !== '#') {
        e.preventDefault()
        onOpenArtifact(href)
      }
      return
    }
    const codeEl = targetEl.closest(
      'code[data-artifact-target]'
    ) as HTMLElement | null
    if (codeEl && !codeEl.closest('pre')) {
      const target = codeEl.getAttribute('data-artifact-target')?.trim()
      if (target) {
        e.preventDefault()
        onOpenArtifact(target)
      }
    }
  }

  if (blocks.length === 0) {
    return (
      <p className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {text}
      </p>
    )
  }

  return (
    <div
      onClick={handleContainerClick}
      className="flex min-w-0 max-w-full flex-col gap-1"
    >
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          if ((block.lang ?? '').trim().toLowerCase() === 'mermaid') {
            return <MermaidDiagram key={idx} code={block.content} />
          }
          return (
            <CopyableCodeBlock
              key={idx}
              code={block.content}
              lang={block.lang}
            />
          )
        }
        const annotated = renderCachedMarkdownHtml(block.content, annotateArtifacts)
        return (
          <div
            key={idx}
            className="min-w-0 max-w-full break-words text-[13px] leading-relaxed text-neutral-800 [overflow-wrap:anywhere] dark:text-neutral-200 [&_a]:break-all [&_a]:cursor-pointer [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-neutral-300 [&_blockquote]:pl-3 [&_blockquote]:text-neutral-500 dark:[&_blockquote]:border-neutral-700 dark:[&_blockquote]:text-neutral-400 [&_code]:break-all [&_code]:rounded [&_code]:bg-black/[0.055] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11.5px] dark:[&_code]:bg-white/[0.09] [&_h1]:mb-1.5 [&_h1]:mt-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mb-1 [&_h2]:mt-2 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:mb-1 [&_h3]:mt-1.5 [&_h3]:text-[13px] [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_p]:my-1.5 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_table]:my-2 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:border-collapse [&_table]:text-xs [&_td]:border [&_td]:border-black/[0.08] [&_td]:px-2 [&_td]:py-1 dark:[&_td]:border-white/[0.08] [&_th]:border [&_th]:border-black/[0.08] [&_th]:bg-[#FAFAFA] [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold dark:[&_th]:border-white/[0.08] dark:[&_th]:bg-[#0F0F12] [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5"
            dangerouslySetInnerHTML={{ __html: annotated }}
          />
        )
      })}
    </div>
  )
})
MarkdownContent.displayName = 'MarkdownContent'

/**
 * Classifies whether a non-user step is a compact tool/activity trace (collapsible card)
 * versus a substantive AI response (rendered prominently in Markdown).
 */
function isActivityStep(step: BotTimelineStep): boolean {
  if (
    step.kind === 'system' &&
    /^spawned worker bot\b/i.test(step.text.trim())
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

function formatTraceDuration(totalSec: number): string {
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

function getFileTypeBadge(fileName: string): { label: string; className: string } | null {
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

function classifyTraceStep(step: BotTimelineStep): {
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

function summarizeActionCategories(categories: TraceRowCategory[]): string {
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

const ProcessTraceDisclosure: React.FC<{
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

      {expanded && (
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
      )}
    </div>
  )
}

const LiveStatusIndicator: React.FC<{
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
    <div className="ml-10 flex items-center gap-2 py-0.5 text-[12px] text-neutral-400 dark:text-neutral-500">
      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-emerald-500" />
      <span>{label}</span>
      {elapsedSec > 0 && (
        <span className="font-mono text-[10px] opacity-70">{elapsedSec}s</span>
      )}
    </div>
  )
}

interface ParsedMailEntry {
  kind: 'worker_done' | 'question' | 'escalation' | 'reply' | 'message'
  outcome?: 'succeeded' | 'failed'
  sender: string
  senderBotId?: string
  msgId?: string
  subject: string
  body: string
  filesModified: string[]
}

function parseOrchestrationMailText(raw: string): ParsedMailEntry[] | null {
  const trimmed = raw.trim()
  const isCoalesced = trimmed.startsWith('=== ORCHESTRATION MAILBOX')
  const segments = isCoalesced
    ? trimmed
        .split(/\n--- \[\d+\/\d+\] /)
        .slice(1)
        .map((seg) => seg.replace(/\s*---\s*$/, '').trim())
    : [trimmed]

  const parsed: ParsedMailEntry[] = []
  for (const seg of segments) {
    const lines = seg.split('\n')
    const first = lines[0]?.trim() ?? ''

    let kind: ParsedMailEntry['kind'] | null = null
    let outcome: 'succeeded' | 'failed' | undefined
    let sender = ''
    let msgId: string | undefined
    let subject = ''

    const doneMatch = first.match(
      /^\[WORKER_DONE \((succeeded|failed)\) FROM ([^\]]+)\]:\s*(.*)$/
    )
    const askMatch = first.match(
      /^\[(QUESTION|ESCALATION) FROM ([^|\]]+)\s*\|\s*msg_id=([^\]]+)\]:\s*(.*)$/
    )
    const replyMatch = first.match(/^\[REPLY FROM ([^\]]+)\]:\s*(.*)$/)

    if (doneMatch) {
      kind = 'worker_done'
      outcome = doneMatch[1] as 'succeeded' | 'failed'
      sender = doneMatch[2].trim()
      subject = doneMatch[3].trim()
    } else if (askMatch) {
      kind = askMatch[1] === 'ESCALATION' ? 'escalation' : 'question'
      sender = askMatch[2].trim()
      msgId = askMatch[3].trim()
      subject = askMatch[4].trim()
    } else if (replyMatch) {
      kind = 'reply'
      sender = replyMatch[1].trim()
      subject = replyMatch[2].trim()
    }

    if (!kind) continue

    const idInSender = sender.match(/\(([a-zA-Z0-9_-]{6,})\)\s*$/)
    const senderBotId = idInSender ? idInSender[1] : undefined
    const cleanSender = idInSender
      ? sender.replace(/\s*\([a-zA-Z0-9_-]{6,}\)\s*$/, '').trim()
      : sender

    const bodyLines: string[] = []
    let filesModified: string[] = []
    for (const line of lines.slice(1)) {
      if (line.startsWith('Files modified:')) {
        filesModified = line
          .replace(/^Files modified:\s*/, '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      } else if (line.startsWith('Reply to wake this worker:')) {
        continue
      } else {
        bodyLines.push(line)
      }
    }

    parsed.push({
      kind,
      outcome,
      sender: cleanSender,
      senderBotId,
      msgId,
      subject,
      body: bodyLines.join('\n').trim(),
      filesModified
    })
  }

  return parsed.length > 0 ? parsed : null
}

const OrchestrationMailCard: React.FC<{
  entries: ParsedMailEntry[]
  timestamp: string
  onReplyOrchestration?: (replyToId: string, body: string) => Promise<void>
  onInspectBotDiff?: (botId: string) => void
  onOpenArtifact?: (target: string) => void
}> = ({
  entries,
  timestamp,
  onReplyOrchestration,
  onInspectBotDiff,
  onOpenArtifact
}) => {
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({})
  const [replyingId, setReplyingId] = useState<string | null>(null)
  const [repliedIds, setRepliedIds] = useState<Record<string, boolean>>({})

  const handleSendReply = async (msgId: string) => {
    const text = (replyDrafts[msgId] ?? '').trim()
    if (!text || !onReplyOrchestration) return
    setReplyingId(msgId)
    try {
      await onReplyOrchestration(msgId, text)
      setRepliedIds((prev) => ({ ...prev, [msgId]: true }))
      setReplyDrafts((prev) => ({ ...prev, [msgId]: '' }))
    } finally {
      setReplyingId(null)
    }
  }

  const primary = entries[0]
  const hasFailed = entries.some(
    (e) => e.outcome === 'failed' || e.kind === 'escalation'
  )
  const hasQuestion = entries.some((e) => e.kind === 'question')
  const isAllDone = entries.every((e) => e.kind === 'worker_done')

  const avatarCls = hasFailed
    ? 'border-rose-300/80 bg-rose-50 text-rose-600 dark:border-rose-500/35 dark:bg-rose-500/15 dark:text-rose-400'
    : hasQuestion
      ? 'border-amber-300/80 bg-amber-50 text-amber-600 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-300'
      : isAllDone
        ? 'border-emerald-300/80 bg-emerald-50 text-emerald-600 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-400'
        : 'border-black/[0.08] bg-[#FAFAFA] text-neutral-600 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300'

  const accentBorder = hasFailed
    ? 'border-l-2 border-l-rose-500/75'
    : hasQuestion
      ? 'border-l-2 border-l-amber-500/75'
      : isAllDone
        ? 'border-l-2 border-l-emerald-500/75'
        : ''

  return (
    <div className="flex min-w-0 items-start gap-3">
      <div
        className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border ${avatarCls}`}
      >
        {hasFailed ? (
          <XCircle className="h-3.5 w-3.5" />
        ) : hasQuestion ? (
          <MessageSquare className="h-3.5 w-3.5" />
        ) : isAllDone ? (
          <CheckCircle2 className="h-3.5 w-3.5" />
        ) : (
          <GitFork className="h-3.5 w-3.5" />
        )}
      </div>
      <div
        className={`min-w-0 flex-1 space-y-2.5 overflow-hidden rounded-2xl border border-black/[0.09] bg-[#FAFAFA] px-4 py-3 text-sm dark:border-white/[0.1] dark:bg-[#141417] ${accentBorder}`}
      >
        <div className="flex items-center justify-between gap-2 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
          <span
            className={
              hasFailed
                ? 'text-rose-600 dark:text-rose-400'
                : hasQuestion
                  ? 'text-amber-700 dark:text-amber-300'
                  : isAllDone
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-neutral-600 dark:text-neutral-300'
            }
          >
            {entries.length > 1
              ? `← Orchestration Mailbox · ${entries.length} Updates`
              : primary.kind === 'worker_done'
                ? hasFailed
                  ? '← Worker Failed'
                  : '← Worker Completed'
                : primary.kind === 'question'
                  ? '← Worker Question'
                  : primary.kind === 'escalation'
                    ? '← Worker Escalation'
                    : '← Coordinator Reply'}
          </span>
          <span className="font-mono font-normal">
            {new Date(timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit'
            })}
          </span>
        </div>

        <div className="space-y-2.5">
          {entries.map((entry, idx) => {
            const isFailed =
              entry.outcome === 'failed' || entry.kind === 'escalation'
            const isQuestion =
              entry.kind === 'question' || entry.kind === 'escalation'
            const msgId = entry.msgId
            const alreadyReplied = msgId ? repliedIds[msgId] : false

            return (
              <div
                key={`${entry.msgId ?? entry.sender}-${idx}`}
                className="rounded-xl border border-black/[0.07] bg-white px-3.5 py-2.5 dark:border-white/[0.08] dark:bg-[#0F0F12]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                      {entry.sender}
                    </span>
                    {entry.kind === 'worker_done' && entry.outcome && (
                      <span
                        className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                          entry.outcome === 'succeeded'
                            ? 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                            : 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                        }`}
                      >
                        {entry.outcome}
                      </span>
                    )}
                    {isQuestion && (
                      <span
                        className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                          isFailed
                            ? 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                            : 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                        }`}
                      >
                        {entry.kind}
                      </span>
                    )}
                  </div>

                  {entry.kind === 'worker_done' &&
                    entry.senderBotId &&
                    onInspectBotDiff && (
                      <button
                        type="button"
                        onClick={() => onInspectBotDiff(entry.senderBotId!)}
                        className="rounded-md border border-black/[0.08] px-2 py-0.5 text-[10px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.04] hover:text-neutral-950 dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.06]"
                      >
                        Inspect Diff
                      </button>
                    )}
                </div>

                {entry.subject && (
                  <p className="mt-1 text-xs font-medium text-neutral-800 dark:text-neutral-200">
                    {entry.subject}
                  </p>
                )}

                {entry.body && (
                  <div className="mt-1.5 text-xs text-neutral-600 dark:text-neutral-400">
                    <MarkdownContent
                      text={entry.body}
                      onOpenArtifact={onOpenArtifact}
                    />
                  </div>
                )}

                {entry.filesModified.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {entry.filesModified.map((f) =>
                      onOpenArtifact ? (
                        <button
                          key={f}
                          type="button"
                          onClick={() => onOpenArtifact(f)}
                          className="cursor-pointer rounded bg-black/[0.045] px-1.5 py-0.5 font-mono text-[10px] text-neutral-600 underline decoration-dotted underline-offset-2 transition-colors hover:bg-black/[0.08] hover:text-neutral-950 hover:decoration-solid dark:bg-white/[0.07] dark:text-neutral-300 dark:hover:bg-white/[0.12] dark:hover:text-white"
                          title={`Open ${f} in Code / Preview`}
                        >
                          {f}
                        </button>
                      ) : (
                        <span
                          key={f}
                          className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono text-[10px] text-neutral-600 dark:bg-white/[0.07] dark:text-neutral-300"
                        >
                          {f}
                        </span>
                      )
                    )}
                  </div>
                )}

                {isQuestion && msgId && onReplyOrchestration && (
                  <div className="mt-2.5 border-t border-black/[0.06] pt-2 dark:border-white/[0.07]">
                    {alreadyReplied ? (
                      <div className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                        <Check className="h-3 w-3" />
                        Reply sent — worker woken
                      </div>
                    ) : (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault()
                          void handleSendReply(msgId)
                        }}
                        className="flex items-center gap-1.5"
                      >
                        <input
                          value={replyDrafts[msgId] ?? ''}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({
                              ...prev,
                              [msgId]: e.target.value
                            }))
                          }
                          placeholder={`Reply to ${entry.sender}…`}
                          className="min-w-0 flex-1 rounded-lg border border-black/[0.09] bg-[#FAFAFA] px-2.5 py-1 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:bg-white focus:outline-none dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-100"
                        />
                        <button
                          type="submit"
                          disabled={
                            replyingId === msgId ||
                            !(replyDrafts[msgId] ?? '').trim()
                          }
                          className="shrink-0 rounded-lg bg-neutral-950 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                        >
                          {replyingId === msgId ? 'Sending…' : 'Reply'}
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

interface ChatMessageStreamProps {
  botName: string
  botStatus: BotStatus
  botSummary: string
  steps: BotTimelineStep[]
  stepsTotal?: number
  stepsHasMore?: boolean
  loadingOlderSteps?: boolean
  olderStepsError?: boolean
  onLoadOlderSteps?: () => Promise<void>
  onFetchStep?: (stepId: string) => Promise<BotTimelineStep | null>
  streamingThought?: string | null
  streamingReply?: string | null
  checkpoints: BotCheckpoint[]
  rewindingId: string | null
  onRewindCheckpoint: (checkpointId: string) => Promise<void>
  onReplyOrchestration?: (replyToId: string, body: string) => Promise<void>
  onReplyToStep?: (step: BotTimelineStep) => void
  onJumpToStep?: (stepId: string) => void
  highlightedStepId?: string | null
  onInspectBotDiff?: (botId: string) => void
  onOpenArtifact?: (target: string) => void
}

export const ChatMessageStream: React.FC<ChatMessageStreamProps> = React.memo(({
  botName,
  botStatus,
  steps,
  stepsTotal,
  stepsHasMore,
  loadingOlderSteps,
  olderStepsError,
  onLoadOlderSteps,
  onFetchStep,
  streamingThought,
  streamingReply,
  checkpoints,
  rewindingId,
  onRewindCheckpoint,
  onReplyOrchestration,
  onReplyToStep,
  onJumpToStep,
  highlightedStepId,
  onInspectBotDiff,
  onOpenArtifact
}) => {
  const [confirmRewindId, setConfirmRewindId] = useState<string | null>(null)
  const [lightboxAtt, setLightboxAtt] = useState<StepAttachment | null>(null)
  const [hydratingLightbox, setHydratingLightbox] = useState(false)

  const handleOpenAttachment = (stepId: string, att: StepAttachment) => {
    setLightboxAtt(att)
    if (!att.data_url && onFetchStep) {
      setHydratingLightbox(true)
      void onFetchStep(stepId)
        .then((fullStep) => {
          const fullAtt = fullStep?.attachments?.find((a) => a.id === att.id)
          if (fullAtt?.data_url) {
            setLightboxAtt((curr) =>
              curr && curr.id === att.id ? fullAtt : curr
            )
          }
        })
        .finally(() => setHydratingLightbox(false))
    } else {
      setHydratingLightbox(false)
    }
  }

  const isActive =
    botStatus === 'thinking' ||
    botStatus === 'coding' ||
    botStatus === 'inspecting_ui'

  const checkpointByStepId = useMemo(() => {
    const map = new Map<string, BotCheckpoint>()
    for (const c of checkpoints) {
      map.set(c.step_id, c)
    }
    return map
  }, [checkpoints])

  // Merge consecutive thinking + tool/activity steps into a single quiet inline disclosure
  const renderedItems = useMemo(() => {
    const out: Array<
      | { type: 'step'; step: BotTimelineStep }
      | { type: 'trace_group'; steps: BotTimelineStep[] }
    > = []

    for (const step of steps) {
      if (step.kind === 'thinking' || isActivityStep(step)) {
        const prev = out[out.length - 1]
        if (prev && prev.type === 'trace_group') {
          prev.steps.push(step)
        } else {
          out.push({ type: 'trace_group', steps: [step] })
        }
      } else {
        out.push({ type: 'step', step })
      }
    }
    return out
  }, [steps])

  const lastItemIsTrace =
    renderedItems.length > 0 &&
    renderedItems[renderedItems.length - 1].type === 'trace_group'

  const remainingOlderCount =
    typeof stepsTotal === 'number' && stepsTotal > steps.length
      ? stepsTotal - steps.length
      : null

  return (
    <>
      {stepsHasMore && loadingOlderSteps && (
        <div className="flex justify-center py-1 text-[11px] text-neutral-400 dark:text-neutral-500">
          <span className="inline-flex items-center gap-1.5">
            <Loader2 className="h-3 w-3 animate-spin" />
            Loading earlier messages…
          </span>
        </div>
      )}

      {stepsHasMore && olderStepsError && !loadingOlderSteps && onLoadOlderSteps && (
        <div className="flex justify-center py-1">
          <button
            type="button"
            onClick={() => void onLoadOlderSteps()}
            className="inline-flex items-center gap-1.5 rounded-full border border-rose-200/80 bg-rose-50/80 px-3 py-1 text-[11px] font-medium text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20"
          >
            <RotateCcw className="h-3 w-3" />
            Retry loading earlier messages
            {remainingOlderCount ? ` (${remainingOlderCount} more)` : ''}
          </button>
        </div>
      )}

      {renderedItems.map((item, idx) => {
        const isLastItem = idx === renderedItems.length - 1

        if (item.type === 'trace_group') {
          return (
            <ProcessTraceDisclosure
              key={item.steps[0].id}
              steps={item.steps}
              isLive={isActive && isLastItem}
            />
          )
        }

        const step = item.step

        // User message bubble + attached images + inline Rewind checkpoint button
        if (step.kind === 'user') {
          const ckpt = checkpointByStepId.get(step.id)
          const isConfirming = ckpt && confirmRewindId === ckpt.id
          const isRewinding = ckpt && rewindingId === ckpt.id

          const isHighlighted = highlightedStepId === step.id

          return (
            <div
              key={step.id}
              data-step-id={step.id}
              style={
                !isLastItem
                  ? { contentVisibility: 'auto', containIntrinsicSize: '0 72px' }
                  : undefined
              }
              className={`group flex min-w-0 flex-col items-end gap-1 rounded-2xl transition-all duration-300 ${
                isHighlighted
                  ? 'ring-2 ring-neutral-900/25 ring-offset-2 ring-offset-white dark:ring-white/30 dark:ring-offset-[#09090B]'
                  : ''
              }`}
            >
              {step.reply_to && (
                <button
                  type="button"
                  onClick={() => onJumpToStep?.(step.reply_to!.step_id)}
                  title="Jump to quoted message"
                  className="flex max-w-[78%] min-w-0 items-start gap-1.5 rounded-lg border border-black/[0.06] border-l-2 border-l-neutral-400 bg-[#FAFAFA] px-2.5 py-1 text-left text-[11px] text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:border-white/[0.08] dark:border-l-neutral-500 dark:bg-[#141417] dark:text-neutral-400 dark:hover:bg-[#1C1C20] dark:hover:text-neutral-200"
                >
                  <CornerUpLeft className="mt-0.5 h-3 w-3 shrink-0 opacity-70" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-neutral-700 dark:text-neutral-300">
                      {step.reply_to.author_label}
                    </div>
                    <div className="line-clamp-2 break-words [overflow-wrap:anywhere]">
                      {step.reply_to.excerpt}
                    </div>
                  </div>
                </button>
              )}

              <div className="flex max-w-[84%] min-w-0 flex-col gap-2 overflow-hidden rounded-2xl rounded-tr-sm bg-neutral-950 px-4 py-2.5 text-sm text-white shadow-xs selection:bg-white/30 selection:text-white dark:bg-neutral-100 dark:text-neutral-950 dark:selection:bg-neutral-900/25 dark:selection:text-neutral-950">
                {step.attachments && step.attachments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {step.attachments.map((att) => (
                      <button
                        key={att.id}
                        type="button"
                        onClick={() => handleOpenAttachment(step.id, att)}
                        className="group/img relative overflow-hidden rounded-lg border border-white/15 bg-white/10 dark:border-black/15 dark:bg-black/10"
                        title={`View ${att.filename}`}
                      >
                        {att.data_url ? (
                          <img
                            src={att.data_url}
                            alt={att.filename}
                            className="h-16 w-20 object-cover transition-transform group-hover/img:scale-105"
                          />
                        ) : (
                          <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px]">
                            <ImageIcon className="h-3.5 w-3.5 opacity-80" />
                            <span className="max-w-[140px] truncate font-mono">
                              {att.filename}
                            </span>
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex min-w-0 items-start gap-2.5">
                  <p className="min-w-0 whitespace-pre-wrap break-words leading-relaxed [overflow-wrap:anywhere]">
                    {step.text}
                  </p>
                  <User className="mt-0.5 h-4 w-4 shrink-0 opacity-70" />
                </div>
              </div>

              {/* Per-turn Reply & Checkpoint Rewind triggers */}
              {(ckpt || onReplyToStep) && (
                <div className="flex items-center gap-1.5 px-1">
                  {onReplyToStep && (
                    <button
                      type="button"
                      onClick={() => onReplyToStep(step)}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-neutral-400 opacity-0 transition-all hover:bg-black/[0.05] hover:text-neutral-800 group-hover:opacity-100 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                      title="Quote & reply to this message"
                    >
                      <CornerUpLeft className="h-2.5 w-2.5" />
                      Reply
                    </button>
                  )}
                  {ckpt && (
                    isConfirming ? (
                      <div className="flex items-center gap-1.5 rounded-lg border border-amber-300/80 bg-amber-50 px-2 py-0.5 text-[10px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200">
                        <span>Restore workspace &amp; chat to before this turn?</span>
                        <button
                          type="button"
                          disabled={!!isRewinding}
                          onClick={() => {
                            void onRewindCheckpoint(ckpt.id).finally(() =>
                              setConfirmRewindId(null)
                            )
                          }}
                          className="rounded bg-neutral-950 px-1.5 py-0.5 font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-950"
                        >
                          {isRewinding ? 'Rewinding…' : 'Rewind'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRewindId(null)}
                          className="rounded px-1 py-0.5 text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRewindId(ckpt.id)}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-neutral-400 opacity-0 transition-all hover:bg-black/[0.05] hover:text-neutral-800 group-hover:opacity-100 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                        title={`Checkpoint ${ckpt.commit_sha.slice(0, 7)} — Rewind workspace to before this turn`}
                      >
                        <RotateCcw className="h-2.5 w-2.5" />
                        Rewind
                      </button>
                    )
                  )}
                </div>
              )}
            </div>
          )
        }

        // Structured Orchestration Mailbox Cards (worker_done / question / escalation / reply)
        if (step.kind === 'handoff') {
          const parsedMail = parseOrchestrationMailText(step.text)
          if (parsedMail) {
            return (
              <OrchestrationMailCard
                key={step.id}
                entries={parsedMail}
                timestamp={step.timestamp}
                onReplyOrchestration={onReplyOrchestration}
                onInspectBotDiff={onInspectBotDiff}
                onOpenArtifact={onOpenArtifact}
              />
            )
          }
        }

        const isAnnotation = step.kind === 'annotation'
        const isHandoff = step.kind === 'handoff'
        const isDispatch =
          (isHandoff || step.kind === 'system') &&
          /^(spawned worker|delegated|dispatched)/i.test(step.text.trim())
        const isOutboundCard = isHandoff || isDispatch
        const isError = step.kind === 'error'

        const isHighlighted = highlightedStepId === step.id

        return (
          <div
            key={step.id}
            data-step-id={step.id}
            style={
              !isLastItem
                ? { contentVisibility: 'auto', containIntrinsicSize: '0 96px' }
                : undefined
            }
            className={`group flex min-w-0 items-start gap-3 rounded-2xl transition-all duration-300 ${
              isHighlighted
                ? 'ring-2 ring-neutral-900/25 ring-offset-2 ring-offset-white dark:ring-white/30 dark:ring-offset-[#09090B]'
                : ''
            }`}
          >
            <div
              className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border ${
                isError
                  ? 'border-rose-200/80 bg-rose-50 text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-400'
                  : isOutboundCard
                    ? 'border-dashed border-black/[0.18] bg-[#FAFAFA] text-neutral-600 dark:border-white/[0.2] dark:bg-[#141417] dark:text-neutral-300'
                    : 'border-black/[0.08] bg-[#FAFAFA] text-neutral-600 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300'
              }`}
            >
              {isError ? (
                <AlertTriangle className="h-3.5 w-3.5" />
              ) : isAnnotation ? (
                <Crosshair className="h-3.5 w-3.5" />
              ) : isOutboundCard ? (
                <ArrowUpRight className="h-3.5 w-3.5" />
              ) : (
                <Bot className="h-3.5 w-3.5" />
              )}
            </div>
            <div
              className={`min-w-0 flex-1 overflow-hidden rounded-2xl border px-4 py-3 text-sm leading-relaxed ${
                isError
                  ? 'border-rose-200/80 bg-rose-50/70 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-100'
                  : isOutboundCard
                    ? 'border-dashed border-black/[0.14] bg-[#FAFAFA]/80 text-neutral-700 dark:border-white/[0.16] dark:bg-[#121216] dark:text-neutral-200'
                    : isAnnotation
                      ? 'border-black/[0.1] bg-[#FAFAFA] text-neutral-800 dark:border-white/[0.12] dark:bg-[#141417] dark:text-neutral-100'
                      : 'border-black/[0.07] bg-white text-neutral-800 shadow-2xs dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-200'
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                <span
                  className={
                    isError
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-neutral-600 dark:text-neutral-300'
                  }
                >
                  {isError
                    ? 'Error'
                    : isAnnotation
                      ? 'Visual / Diff Feedback'
                      : isDispatch
                        ? 'Dispatched Worker →'
                        : isHandoff
                          ? 'Task Handoff →'
                          : botName}
                </span>
                <div className="flex items-center gap-2">
                  {onReplyToStep && (
                    <button
                      type="button"
                      onClick={() => onReplyToStep(step)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium normal-case tracking-normal text-neutral-400 opacity-0 transition-all hover:bg-black/[0.05] hover:text-neutral-800 group-hover:opacity-100 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                      title="Quote & reply to this message"
                    >
                      <CornerUpLeft className="h-2.5 w-2.5" />
                      Reply
                    </button>
                  )}
                  <span className="font-mono font-normal">
                    {new Date(step.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit'
                    })}
                  </span>
                </div>
              </div>

              <MarkdownContent
                text={step.text}
                onOpenArtifact={onOpenArtifact}
              />
            </div>
          </div>
        )
      })}

      {/* Resumable Live Streaming Draft (survives tab switches and WS reconnects) */}
      {isActive && streamingThought && streamingThought.trim() && (
        <div className="ml-10 flex min-w-0 items-start gap-2 border-l border-black/[0.08] pl-3 text-[11.5px] text-neutral-500 dark:border-white/[0.08] dark:text-neutral-400">
          <Brain className="mt-0.5 h-3 w-3 shrink-0 animate-pulse text-emerald-500" />
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words italic leading-relaxed [overflow-wrap:anywhere]">
            {streamingThought}
          </p>
        </div>
      )}

      {isActive && streamingReply && streamingReply.trim() && (
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-black/[0.08] bg-[#FAFAFA] text-neutral-600 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300">
            <Bot className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 flex-1 overflow-hidden rounded-2xl border border-black/[0.07] bg-white px-4 py-3 text-sm leading-relaxed text-neutral-800 shadow-2xs dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-200">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
              <span className="flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
                {botName}
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              </span>
              <span className="font-mono font-normal">Streaming</span>
            </div>
            <MarkdownContent
              text={streamingReply}
              onOpenArtifact={onOpenArtifact}
            />
          </div>
        </div>
      )}

      {/* Live Generating / Thinking Indicator (avoid duplicating when last trace row or draft is already live) */}
      {isActive &&
        !lastItemIsTrace &&
        !streamingThought?.trim() &&
        !streamingReply?.trim() && <LiveStatusIndicator status={botStatus} />}

      {/* Image Lightbox Modal */}
      {lightboxAtt && (
        <div
          onClick={() => setLightboxAtt(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[85vh] max-w-4xl overflow-hidden rounded-2xl border border-white/15 bg-[#0F0F12] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-2 text-xs text-neutral-300">
              <span className="truncate font-mono">{lightboxAtt.filename}</span>
              <button
                type="button"
                onClick={() => setLightboxAtt(null)}
                className="rounded-md p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {lightboxAtt.data_url ? (
              <img
                src={lightboxAtt.data_url}
                alt={lightboxAtt.filename}
                className="max-h-[78vh] max-w-full object-contain"
              />
            ) : hydratingLightbox ? (
              <div className="flex items-center gap-2 p-8 text-xs text-neutral-300">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading full image…
              </div>
            ) : (
              <div className="p-6 font-mono text-xs text-neutral-400">
                {lightboxAtt.path}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
})
ChatMessageStream.displayName = 'ChatMessageStream'
