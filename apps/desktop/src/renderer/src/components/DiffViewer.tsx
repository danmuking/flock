import React, { useCallback, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  ExternalLink,
  FileCode2,
  MessageSquarePlus,
  Rows3,
  Send,
  X
} from 'lucide-react'
import type { DiffCommentRequest } from '../types/protocol'
import { SPRING_SNAPPY } from '../utils/motion'
import { highlightCode } from './chat/codeHighlight'

interface DiffViewerProps {
  unifiedDiff: string
  onSubmitComment: (req: DiffCommentRequest) => Promise<void>
  onOpenFile?: (filePath: string) => void
}

interface DiffLine {
  key: string
  filePath: string
  oldLine: number | null
  newLine: number | null
  kind: 'hunk' | 'add' | 'del' | 'context'
  /** Line content WITHOUT leading '+', '-', or ' ' marker */
  content: string
  /** Highlighted changed substring range for paired del/add lines */
  inlineRange?: [number, number]
}

interface SplitRow {
  key: string
  hunkText?: string
  left?: DiffLine
  right?: DiffLine
}

interface DiffFile {
  path: string
  additions: number
  deletions: number
  lines: DiffLine[]
}

function inferLangFromPath(path: string): string {
  const base = path.split('/').pop()?.toLowerCase() ?? ''
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile'
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot + 1) : ''
}

function computeWordDiffRanges(
  oldText: string,
  newText: string
): { oldRange?: [number, number]; newRange?: [number, number] } {
  if (!oldText && !newText) return {}
  let prefix = 0
  const minLen = Math.min(oldText.length, newText.length)
  while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < minLen - prefix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) ===
      newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix += 1
  }
  const oldEnd = oldText.length - suffix
  const newEnd = newText.length - suffix
  return {
    oldRange: oldEnd > prefix ? [prefix, oldEnd] : undefined,
    newRange: newEnd > prefix ? [prefix, newEnd] : undefined
  }
}

function parseUnifiedDiffFiles(diff: string): DiffFile[] {
  const rawLines = diff.split('\n')
  const files: DiffFile[] = []
  let current: DiffFile | null = null
  let oldLineNum = 0
  let newLineNum = 0

  const ensureFile = (path: string) => {
    if (!current || current.path !== path) {
      current = { path, additions: 0, deletions: 0, lines: [] }
      files.push(current)
    }
    return current
  }

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]
    if (raw.startsWith('diff --git ')) {
      const m = raw.match(/diff --git a\/.+ b\/(.+)$/)
      const path = m ? m[1].trim() : 'unknown'
      current = { path, additions: 0, deletions: 0, lines: [] }
      files.push(current)
      oldLineNum = 0
      newLineNum = 0
      continue
    }
    if (raw.startsWith('+++ b/')) {
      const path = raw.slice(6).trim()
      if (!current) {
        ensureFile(path)
      } else {
        current.path = path
      }
      continue
    }
    if (
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('new file mode ') ||
      raw.startsWith('deleted file mode ') ||
      raw.startsWith('similarity index ') ||
      raw.startsWith('rename from ') ||
      raw.startsWith('rename to ')
    ) {
      continue
    }
    if (raw.startsWith('@@')) {
      const file = current ?? ensureFile('unknown')
      const m = raw.match(/@@\s*-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s*@@/)
      if (m) {
        oldLineNum = Number(m[1])
        newLineNum = Number(m[2])
      }
      file.lines.push({
        key: `${i}`,
        filePath: file.path,
        oldLine: null,
        newLine: null,
        kind: 'hunk',
        content: raw
      })
      continue
    }
    if (!current) continue
    if (raw.startsWith('+')) {
      current.additions += 1
      current.lines.push({
        key: `${i}`,
        filePath: current.path,
        oldLine: null,
        newLine: newLineNum > 0 ? newLineNum : null,
        kind: 'add',
        content: raw.slice(1)
      })
      if (newLineNum > 0) newLineNum += 1
    } else if (raw.startsWith('-')) {
      current.deletions += 1
      current.lines.push({
        key: `${i}`,
        filePath: current.path,
        oldLine: oldLineNum > 0 ? oldLineNum : null,
        newLine: null,
        kind: 'del',
        content: raw.slice(1)
      })
      if (oldLineNum > 0) oldLineNum += 1
    } else if (raw.startsWith('\\')) {
      // "\ No newline at end of file" — skip noise
      continue
    } else {
      const content = raw.startsWith(' ') ? raw.slice(1) : raw
      if (raw === '' && i === rawLines.length - 1) continue
      current.lines.push({
        key: `${i}`,
        filePath: current.path,
        oldLine: oldLineNum > 0 ? oldLineNum : null,
        newLine: newLineNum > 0 ? newLineNum : null,
        kind: 'context',
        content
      })
      if (oldLineNum > 0) oldLineNum += 1
      if (newLineNum > 0) newLineNum += 1
    }
  }

  // Pair consecutive del/add runs to attach subtle inline word-diff ranges
  for (const file of files) {
    let idx = 0
    while (idx < file.lines.length) {
      if (file.lines[idx].kind !== 'del') {
        idx += 1
        continue
      }
      const delStart = idx
      while (idx < file.lines.length && file.lines[idx].kind === 'del') idx += 1
      const addStart = idx
      while (idx < file.lines.length && file.lines[idx].kind === 'add') idx += 1
      const delCount = addStart - delStart
      const addCount = idx - addStart
      const pairs = Math.min(delCount, addCount)
      for (let p = 0; p < pairs; p++) {
        const dLine = file.lines[delStart + p]
        const aLine = file.lines[addStart + p]
        const { oldRange, newRange } = computeWordDiffRanges(
          dLine.content,
          aLine.content
        )
        dLine.inlineRange = oldRange
        aLine.inlineRange = newRange
      }
    }
  }

  return files
}

function buildSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.kind === 'hunk') {
      rows.push({ key: line.key, hunkText: line.content })
      i += 1
    } else if (line.kind === 'context') {
      rows.push({ key: line.key, left: line, right: line })
      i += 1
    } else if (line.kind === 'del') {
      const dels: DiffLine[] = []
      while (i < lines.length && lines[i].kind === 'del') {
        dels.push(lines[i])
        i += 1
      }
      const adds: DiffLine[] = []
      while (i < lines.length && lines[i].kind === 'add') {
        adds.push(lines[i])
        i += 1
      }
      const maxLen = Math.max(dels.length, adds.length)
      for (let j = 0; j < maxLen; j++) {
        const left = dels[j]
        const right = adds[j]
        rows.push({
          key: `${left?.key ?? 'x'}:${right?.key ?? 'x'}`,
          left,
          right
        })
      }
    } else {
      rows.push({ key: line.key, right: line })
      i += 1
    }
  }
  return rows
}

function renderInlineContent(
  line: DiffLine,
  lang: string
): React.ReactNode {
  const text = line.content
  if (!text) return ' '
  if (line.inlineRange) {
    const [start, end] = line.inlineRange
    const markClass =
      line.kind === 'add'
        ? 'rounded-[2px] bg-emerald-500/25 dark:bg-emerald-400/25'
        : 'rounded-[2px] bg-rose-500/25 dark:bg-rose-400/25'
    return (
      <>
        {text.slice(0, start)}
        <mark className={`${markClass} text-inherit`}>
          {text.slice(start, end)}
        </mark>
        {text.slice(end)}
      </>
    )
  }
  if (lang && text.length <= 400) {
    const html = highlightCode(text, lang).html
    return <span dangerouslySetInnerHTML={{ __html: html }} />
  }
  return text
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  unifiedDiff,
  onSubmitComment,
  onOpenFile
}) => {
  const files = useMemo(() => parseUnifiedDiffFiles(unifiedDiff), [unifiedDiff])
  const [viewMode, setViewMode] = useState<'unified' | 'split'>('unified')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sentKeys, setSentKeys] = useState<Record<string, boolean>>({})
  const [copiedPath, setCopiedPath] = useState<string | null>(null)

  const totalAdditions = useMemo(
    () => files.reduce((sum, f) => sum + f.additions, 0),
    [files]
  )
  const totalDeletions = useMemo(
    () => files.reduce((sum, f) => sum + f.deletions, 0),
    [files]
  )

  const allCollapsed =
    files.length > 0 && files.every((f) => Boolean(collapsed[f.path]))

  const handleToggleAll = () => {
    if (allCollapsed) {
      setCollapsed({})
    } else {
      const next: Record<string, boolean> = {}
      for (const f of files) next[f.path] = true
      setCollapsed(next)
    }
  }

  const handleCopyPath = useCallback((path: string) => {
    void navigator.clipboard?.writeText(path)
    setCopiedPath(path)
    window.setTimeout(() => {
      setCopiedPath((cur) => (cur === path ? null : cur))
    }, 1400)
  }, [])

  const handleSend = async (e: React.FormEvent, line: DiffLine) => {
    e.preventDefault()
    if (!draft.trim() || sending) return
    setSending(true)
    try {
      await onSubmitComment({
        file_path: line.filePath,
        line_number: Math.max(1, line.newLine ?? line.oldLine ?? 1),
        line_content: line.content,
        comment: draft.trim()
      })
      setSentKeys((prev) => ({ ...prev, [line.key]: true }))
      setDraft('')
      setActiveKey(null)
    } finally {
      setSending(false)
    }
  }

  const renderCommentForm = (line: DiffLine) => (
    <form
      onSubmit={(e) => void handleSend(e, line)}
      className="flock-fade-up flex items-center gap-1.5 border-y border-black/[0.08] bg-[#FAFAFA] px-3 py-2 font-sans dark:border-white/[0.1] dark:bg-[#141418]"
    >
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={`Ask Bot to change ${line.filePath}:${line.newLine ?? line.oldLine ?? 1}…`}
        className="flex-1 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.12] dark:bg-[#0D0D10] dark:text-neutral-100 dark:focus:border-white/30"
      />
      <button
        type="submit"
        disabled={!draft.trim() || sending}
        className="flock-press flex h-7 items-center gap-1 rounded-lg bg-neutral-950 px-2.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
      >
        <Send className="h-3 w-3" />
        Send
      </button>
      <button
        type="button"
        onClick={() => setActiveKey(null)}
        className="flock-press flex h-7 w-7 items-center justify-center rounded-lg text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-800 dark:hover:bg-white/[0.1] dark:hover:text-neutral-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </form>
  )

  return (
    <div className="flex flex-col gap-2.5">
      {/* Compact Toolbar: Summary + Expand/Collapse All + Unified/Split toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2 font-mono text-[10.5px] text-neutral-500 dark:text-neutral-400">
          <span>
            {files.length} {files.length === 1 ? 'file' : 'files'}
          </span>
          <span className="text-emerald-600 dark:text-emerald-400">
            +{totalAdditions}
          </span>
          <span className="text-rose-600 dark:text-rose-400">
            -{totalDeletions}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {files.length > 1 && (
            <button
              type="button"
              onClick={handleToggleAll}
              className="flock-press rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[10.5px] text-neutral-600 transition-colors hover:bg-black/[0.03] hover:text-neutral-950 dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-300 dark:hover:bg-white/[0.06]"
            >
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
          )}
          <div className="inline-flex rounded-md bg-black/[0.045] p-0.5 dark:bg-white/[0.06]">
            {(
              [
                { id: 'unified', label: 'Unified', icon: Rows3 },
                { id: 'split', label: 'Split', icon: Columns2 }
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = viewMode === id
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setViewMode(id)}
                  className={`flock-press relative inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                    active
                      ? 'text-neutral-950 dark:text-neutral-100'
                      : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="diff-view-mode-pill"
                      transition={SPRING_SNAPPY}
                      className="pointer-events-none absolute inset-0 rounded bg-white shadow-2xs dark:bg-[#1E1E24]"
                    />
                  )}
                  <Icon className="relative z-10 h-3 w-3" />
                  <span className="relative z-10">{label}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* Per-file diff cards */}
      {files.map((file) => {
        const isCollapsed = Boolean(collapsed[file.path])
        const lang = inferLangFromPath(file.path)
        const splitRows =
          viewMode === 'split' && !isCollapsed
            ? buildSplitRows(file.lines)
            : []

        return (
          <div
            key={file.path}
            className="overflow-hidden rounded-xl border border-black/[0.08] bg-white dark:border-white/[0.09] dark:bg-[#0B0B0E]"
          >
            {/* Sticky file header */}
            <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-black/[0.06] bg-[#FAFAFA]/95 px-2.5 py-1.5 text-[11px] backdrop-blur-sm dark:border-white/[0.07] dark:bg-[#121216]/95">
              <button
                type="button"
                onClick={() =>
                  setCollapsed((prev) => ({
                    ...prev,
                    [file.path]: !prev[file.path]
                  }))
                }
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                )}
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                <span className="truncate font-mono text-[11px] font-medium text-neutral-900 dark:text-neutral-100">
                  {file.path}
                </span>
              </button>

              <div className="flex shrink-0 items-center gap-1.5">
                <span className="font-mono text-[10px]">
                  <span className="text-emerald-600 dark:text-emerald-400">
                    +{file.additions}
                  </span>{' '}
                  <span className="text-rose-600 dark:text-rose-400">
                    -{file.deletions}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => handleCopyPath(file.path)}
                  title={copiedPath === file.path ? 'Copied path' : 'Copy path'}
                  className="flock-press flex h-5 w-5 items-center justify-center rounded text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-800 dark:hover:bg-white/[0.1] dark:hover:text-neutral-100"
                >
                  {copiedPath === file.path ? (
                    <Check className="flock-copy-pop h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
                {onOpenFile && (
                  <button
                    type="button"
                    onClick={() => onOpenFile(file.path)}
                    title={`Open ${file.path}`}
                    className="flock-press flex h-5 w-5 items-center justify-center rounded text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-800 dark:hover:bg-white/[0.1] dark:hover:text-neutral-100"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Body */}
            {!isCollapsed && (
              <div className="overflow-x-auto font-mono text-[11px] leading-[1.6]">
                {viewMode === 'unified' ? (
                  file.lines.map((line) => {
                    const commentable = line.kind !== 'hunk'
                    const isCommenting = activeKey === line.key
                    const rowBg =
                      line.kind === 'add'
                        ? 'bg-emerald-500/[0.08] text-neutral-900 dark:bg-emerald-500/[0.1] dark:text-neutral-100'
                        : line.kind === 'del'
                          ? 'bg-rose-500/[0.08] text-neutral-900 dark:bg-rose-500/[0.1] dark:text-neutral-100'
                          : line.kind === 'hunk'
                            ? 'bg-black/[0.03] text-neutral-500 dark:bg-white/[0.04] dark:text-neutral-400'
                            : 'text-neutral-700 dark:text-neutral-300'
                    const sign =
                      line.kind === 'add'
                        ? '+'
                        : line.kind === 'del'
                          ? '-'
                          : line.kind === 'hunk'
                            ? ''
                            : ' '
                    const signColor =
                      line.kind === 'add'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : line.kind === 'del'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-transparent'

                    return (
                      <div key={line.key}>
                        <div
                          className={`group flex min-w-max items-start gap-1.5 px-2 py-0.25 ${rowBg}`}
                        >
                          <span className="w-7 shrink-0 select-none text-right text-[10px] text-neutral-400 dark:text-neutral-600">
                            {line.oldLine ?? ''}
                          </span>
                          <span className="w-7 shrink-0 select-none text-right text-[10px] text-neutral-400 dark:text-neutral-600">
                            {line.newLine ?? ''}
                          </span>
                          {commentable ? (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveKey(isCommenting ? null : line.key)
                                setDraft('')
                              }}
                              className="flock-press mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded bg-neutral-900 text-white opacity-0 transition-opacity hover:bg-neutral-700 group-hover:opacity-100 dark:bg-neutral-100 dark:text-neutral-950"
                              title="Comment on this line to send directly to Bot"
                            >
                              <MessageSquarePlus className="h-2.5 w-2.5" />
                            </button>
                          ) : (
                            <span className="w-4 shrink-0" />
                          )}
                          {sign && (
                            <span
                              className={`w-2.5 shrink-0 select-none ${signColor}`}
                            >
                              {sign}
                            </span>
                          )}
                          <span className="whitespace-pre pr-3">
                            {line.kind === 'hunk'
                              ? line.content
                              : renderInlineContent(line, lang)}
                          </span>
                          {sentKeys[line.key] && (
                            <span className="ml-auto flex shrink-0 items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.25 font-sans text-[9.5px] font-medium text-emerald-700 dark:text-emerald-300">
                              <Check className="h-2.5 w-2.5" />
                              Sent
                            </span>
                          )}
                        </div>
                        {isCommenting && renderCommentForm(line)}
                      </div>
                    )
                  })
                ) : (
                  <div className="min-w-[640px]">
                    {splitRows.map((row) => {
                      if (row.hunkText) {
                        return (
                          <div
                            key={row.key}
                            className="bg-black/[0.03] px-3 py-0.5 text-[10.5px] text-neutral-500 dark:bg-white/[0.04] dark:text-neutral-400"
                          >
                            {row.hunkText}
                          </div>
                        )
                      }
                      const left = row.left
                      const right = row.right
                      const activeLine =
                        (left && activeKey === left.key && left) ||
                        (right && activeKey === right.key && right) ||
                        null
                      return (
                        <div key={row.key}>
                          <div className="grid grid-cols-2 divide-x divide-black/[0.06] dark:divide-white/[0.07]">
                            {/* Left (old) */}
                            <div
                              className={`group flex items-start gap-1.5 px-2 py-0.25 ${
                                left?.kind === 'del'
                                  ? 'bg-rose-500/[0.08] text-neutral-900 dark:bg-rose-500/[0.1] dark:text-neutral-100'
                                  : !left
                                    ? 'bg-black/[0.015] dark:bg-white/[0.015]'
                                    : 'text-neutral-700 dark:text-neutral-300'
                              }`}
                            >
                              <span className="w-7 shrink-0 select-none text-right text-[10px] text-neutral-400 dark:text-neutral-600">
                                {left?.oldLine ?? ''}
                              </span>
                              <span className="flex-1 whitespace-pre-wrap break-all pr-1">
                                {left ? renderInlineContent(left, lang) : ' '}
                              </span>
                            </div>
                            {/* Right (new) */}
                            <div
                              className={`group flex items-start gap-1.5 px-2 py-0.25 ${
                                right?.kind === 'add'
                                  ? 'bg-emerald-500/[0.08] text-neutral-900 dark:bg-emerald-500/[0.1] dark:text-neutral-100'
                                  : !right
                                    ? 'bg-black/[0.015] dark:bg-white/[0.015]'
                                    : 'text-neutral-700 dark:text-neutral-300'
                              }`}
                            >
                              <span className="w-7 shrink-0 select-none text-right text-[10px] text-neutral-400 dark:text-neutral-600">
                                {right?.newLine ?? ''}
                              </span>
                              {right && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveKey(
                                      activeKey === right.key ? null : right.key
                                    )
                                    setDraft('')
                                  }}
                                  className="flock-press mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded bg-neutral-900 text-white opacity-0 transition-opacity hover:bg-neutral-700 group-hover:opacity-100 dark:bg-neutral-100 dark:text-neutral-950"
                                  title="Comment on this line to send directly to Bot"
                                >
                                  <MessageSquarePlus className="h-2.5 w-2.5" />
                                </button>
                              )}
                              <span className="flex-1 whitespace-pre-wrap break-all pr-1">
                                {right ? renderInlineContent(right, lang) : ' '}
                              </span>
                            </div>
                          </div>
                          {activeLine && renderCommentForm(activeLine)}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
