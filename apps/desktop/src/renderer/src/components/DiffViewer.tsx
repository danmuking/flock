import React, { useMemo, useState } from 'react'
import { Check, MessageSquarePlus, Send, X } from 'lucide-react'
import type { DiffCommentRequest } from '../types/protocol'

interface DiffViewerProps {
  unifiedDiff: string
  onSubmitComment: (req: DiffCommentRequest) => Promise<void>
}

interface ParsedDiffLine {
  key: string
  filePath: string
  lineNumber: number
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'context'
  text: string
}

function parseUnifiedDiff(diff: string): ParsedDiffLine[] {
  const lines = diff.split('\n')
  const out: ParsedDiffLine[] = []
  let currentFile = 'unknown'
  let newLineNum = 0

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (raw.startsWith('+++ b/')) {
      currentFile = raw.slice(6).trim()
      out.push({
        key: `${i}`,
        filePath: currentFile,
        lineNumber: 0,
        kind: 'meta',
        text: raw
      })
    } else if (
      raw.startsWith('diff --git') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ')
    ) {
      out.push({
        key: `${i}`,
        filePath: currentFile,
        lineNumber: 0,
        kind: 'meta',
        text: raw
      })
    } else if (raw.startsWith('@@')) {
      const m = raw.match(/\+(\d+)/)
      newLineNum = m ? Number(m[1]) : 1
      out.push({
        key: `${i}`,
        filePath: currentFile,
        lineNumber: newLineNum,
        kind: 'hunk',
        text: raw
      })
    } else if (raw.startsWith('+')) {
      out.push({
        key: `${i}`,
        filePath: currentFile,
        lineNumber: newLineNum,
        kind: 'add',
        text: raw
      })
      newLineNum += 1
    } else if (raw.startsWith('-')) {
      out.push({
        key: `${i}`,
        filePath: currentFile,
        lineNumber: newLineNum,
        kind: 'del',
        text: raw
      })
    } else {
      out.push({
        key: `${i}`,
        filePath: currentFile,
        lineNumber: newLineNum,
        kind: 'context',
        text: raw
      })
      if (newLineNum > 0) newLineNum += 1
    }
  }
  return out
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  unifiedDiff,
  onSubmitComment
}) => {
  const parsed = useMemo(() => parseUnifiedDiff(unifiedDiff), [unifiedDiff])
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sentKeys, setSentKeys] = useState<Record<string, boolean>>({})

  const handleSend = async (e: React.FormEvent, line: ParsedDiffLine) => {
    e.preventDefault()
    if (!draft.trim() || sending) return
    setSending(true)
    try {
      await onSubmitComment({
        file_path: line.filePath,
        line_number: Math.max(1, line.lineNumber),
        line_content: line.text.replace(/^[+-]/, ''),
        comment: draft.trim()
      })
      setSentKeys((prev) => ({ ...prev, [line.key]: true }))
      setDraft('')
      setActiveKey(null)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="max-h-96 overflow-auto rounded-xl border border-zinc-200 bg-white font-mono text-[11px] leading-relaxed dark:border-white/10 dark:bg-zinc-900/80">
      {parsed.map((line) => {
        const commentable =
          line.kind === 'add' || line.kind === 'del' || line.kind === 'context'
        const isCommenting = activeKey === line.key

        const rowBg =
          line.kind === 'add'
            ? 'bg-emerald-50/90 text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200'
            : line.kind === 'del'
              ? 'bg-rose-50/90 text-rose-900 dark:bg-rose-500/10 dark:text-rose-200'
              : line.kind === 'hunk'
                ? 'bg-indigo-50/70 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300'
                : line.kind === 'meta'
                  ? 'bg-zinc-100/80 text-zinc-500 dark:bg-white/5 dark:text-zinc-400'
                  : 'text-zinc-700 dark:text-zinc-300'

        return (
          <div key={line.key}>
            <div
              className={`group flex items-start gap-2 px-2 py-0.5 ${rowBg}`}
            >
              <span className="w-7 shrink-0 select-none text-right text-[10px] text-zinc-400 dark:text-zinc-600">
                {commentable && line.lineNumber > 0 ? line.lineNumber : ''}
              </span>

              {commentable ? (
                <button
                  type="button"
                  onClick={() => {
                    setActiveKey(isCommenting ? null : line.key)
                    setDraft('')
                  }}
                  className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded bg-indigo-600 text-white opacity-0 transition-opacity hover:bg-indigo-500 group-hover:opacity-100"
                  title="Comment on this line to send directly to Bot"
                >
                  <MessageSquarePlus className="h-2.5 w-2.5" />
                </button>
              ) : (
                <span className="w-4 shrink-0" />
              )}

              <span className="flex-1 whitespace-pre-wrap break-all">
                {line.text || ' '}
              </span>

              {sentKeys[line.key] && (
                <span className="flex shrink-0 items-center gap-0.5 rounded bg-emerald-100 px-1.5 py-0.5 font-sans text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                  <Check className="h-2.5 w-2.5" />
                  Sent
                </span>
              )}
            </div>

            {isCommenting && (
              <form
                onSubmit={(e) => void handleSend(e, line)}
                className="flex items-center gap-1.5 border-y border-indigo-200 bg-indigo-50/70 px-3 py-2 font-sans dark:border-indigo-500/30 dark:bg-indigo-950/40"
              >
                <input
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={`Ask Bot to change ${line.filePath}:${line.lineNumber}…`}
                  className="flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-indigo-400 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                />
                <button
                  type="submit"
                  disabled={!draft.trim() || sending}
                  className="flex h-7 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  <Send className="h-3 w-3" />
                  Send
                </button>
                <button
                  type="button"
                  onClick={() => setActiveKey(null)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 dark:hover:bg-white/10"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </form>
            )}
          </div>
        )
      })}
    </div>
  )
}
