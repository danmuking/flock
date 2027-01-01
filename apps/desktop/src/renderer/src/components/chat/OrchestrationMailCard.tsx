import React, { useState } from 'react'
import { MarkdownContent } from './MarkdownContent'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  GitFork,
  MessageSquare,
  X
} from 'lucide-react'

export interface ParsedMailEntry {
  kind: 'worker_done' | 'question' | 'escalation' | 'reply' | 'message'
  outcome?: 'succeeded' | 'failed'
  sender: string
  senderBotId?: string
  msgId?: string
  subject: string
  body: string
  filesModified: string[]
}

export function parseOrchestrationMailText(raw: string): ParsedMailEntry[] | null {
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

function isLongReportBody(body: string): boolean {
  return body.length > 420 || body.split('\n').length > 6
}

function formatArtifactLabel(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : filePath
}

export const OrchestrationMailCard: React.FC<{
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
  const [expandedEntries, setExpandedEntries] = useState<Record<string, boolean>>({})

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
  const isSingle = entries.length === 1
  const hasFailed = entries.some(
    (e) => e.outcome === 'failed' || e.kind === 'escalation'
  )
  const hasQuestion = entries.some((e) => e.kind === 'question')
  const isAllDone = entries.every((e) => e.kind === 'worker_done')

  const nodeCls = hasFailed
    ? 'bg-rose-500/15 text-rose-600 dark:bg-rose-500/20 dark:text-rose-400'
    : hasQuestion
      ? 'bg-amber-500/15 text-amber-600 dark:bg-amber-500/20 dark:text-amber-300'
      : isAllDone
        ? 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400'
        : 'bg-black/[0.06] text-neutral-600 dark:bg-white/[0.1] dark:text-neutral-300'

  const statusTextCls = hasFailed
    ? 'text-rose-600 dark:text-rose-400'
    : hasQuestion
      ? 'text-amber-700 dark:text-amber-300'
      : isAllDone
        ? 'text-emerald-700 dark:text-emerald-400'
        : 'text-neutral-600 dark:text-neutral-300'

  const headerStatusLabel = !isSingle
    ? hasFailed
      ? `${entries.length} updates · attention needed`
      : `${entries.length} updates`
    : primary.kind === 'worker_done'
      ? primary.outcome === 'failed'
        ? 'failed'
        : 'succeeded'
      : primary.kind === 'question'
        ? 'question'
        : primary.kind === 'escalation'
          ? 'escalation'
          : 'reply'

  const formattedTime = new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })

  return (
    <div
      className="relative min-w-0 pl-8"
      data-orchestration-timeline="1"
    >
      {/* Quiet 1px neutral hairline timeline rail */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute bottom-1 left-[9.5px] top-6 w-px bg-black/[0.09] dark:bg-white/[0.1]"
      />

      {/* Compact circular semantic status node */}
      <div
        className={`absolute left-0 top-0.5 flex h-5 w-5 items-center justify-center rounded-full ${nodeCls}`}
      >
        {hasFailed ? (
          <X className="h-3 w-3" strokeWidth={2.25} />
        ) : hasQuestion ? (
          <MessageSquare className="h-2.5 w-2.5" strokeWidth={2.25} />
        ) : isAllDone ? (
          <Check className="h-3 w-3" strokeWidth={2.4} />
        ) : (
          <GitFork className="h-2.5 w-2.5" strokeWidth={2.25} />
        )}
      </div>

      {/* Floating timeline header row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          <span className="truncate font-mono font-medium text-neutral-900 dark:text-neutral-100">
            {isSingle ? primary.sender : `Orchestration · ${entries.length} bots`}
          </span>
          <span className="text-neutral-300 dark:text-neutral-600">·</span>
          <span className={`text-[11px] font-medium ${statusTextCls}`}>
            {headerStatusLabel}
          </span>
          <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
            {formattedTime}
          </span>
        </div>

        {isSingle &&
          primary.kind === 'worker_done' &&
          primary.senderBotId &&
          onInspectBotDiff && (
            <button
              type="button"
              onClick={() => onInspectBotDiff(primary.senderBotId!)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[11px] font-medium text-neutral-600 transition-colors hover:border-black/[0.16] hover:text-neutral-950 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300 dark:hover:border-white/[0.2] dark:hover:text-white"
            >
              <GitFork className="h-3 w-3" />
              <span>Inspect Diff</span>
            </button>
          )}
      </div>

      {/* Quiet indented content surfaces */}
      <div className="space-y-2.5">
        {entries.map((entry, idx) => {
          const entryKey = `${entry.msgId ?? entry.sender}-${idx}`
          const isFailed =
            entry.outcome === 'failed' || entry.kind === 'escalation'
          const isQuestion =
            entry.kind === 'question' || entry.kind === 'escalation'
          const msgId = entry.msgId
          const alreadyReplied = msgId ? repliedIds[msgId] : false
          const canCollapse = !isQuestion && isLongReportBody(entry.body)
          const isExpanded = !!expandedEntries[entryKey]

          return (
            <div
              key={entryKey}
              className="min-w-0 overflow-hidden rounded-xl bg-[#FAFAFA] px-3.5 py-3 text-sm ring-1 ring-black/[0.045] dark:bg-[#121216] dark:ring-white/[0.06]"
            >
              {!isSingle && (
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-mono text-[11px] font-medium text-neutral-700 dark:text-neutral-200">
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
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[10px] font-medium text-neutral-600 transition-colors hover:border-black/[0.16] hover:text-neutral-950 dark:border-white/[0.1] dark:bg-[#18181D] dark:text-neutral-300 dark:hover:text-white"
                      >
                        <GitFork className="h-2.5 w-2.5" />
                        <span>Inspect Diff</span>
                      </button>
                    )}
                </div>
              )}

              {entry.subject && (
                <p className="text-[13px] font-medium leading-snug text-neutral-900 dark:text-neutral-100">
                  {entry.subject}
                </p>
              )}

              {entry.body && (
                <div className="mt-1.5">
                  <div
                    className={`text-xs leading-relaxed text-neutral-600 dark:text-neutral-400 ${
                      canCollapse && !isExpanded ? 'line-clamp-4' : ''
                    }`}
                  >
                    <MarkdownContent
                      text={entry.body}
                      onOpenArtifact={onOpenArtifact}
                    />
                  </div>
                  {canCollapse && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedEntries((prev) => ({
                          ...prev,
                          [entryKey]: !prev[entryKey]
                        }))
                      }
                      className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-neutral-500 transition-colors hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
                    >
                      {isExpanded ? (
                        <>
                          <ChevronUp className="h-3 w-3" />
                          <span>收起正文</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="h-3 w-3" />
                          <span>显示全文</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}

              {entry.filesModified.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {entry.filesModified.map((f) =>
                    onOpenArtifact ? (
                      <button
                        key={f}
                        type="button"
                        onClick={() => onOpenArtifact(f)}
                        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-black/[0.07] bg-white px-2 py-0.5 font-mono text-[10.5px] text-neutral-600 transition-colors hover:border-black/[0.16] hover:text-neutral-950 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-neutral-300 dark:hover:border-white/[0.18] dark:hover:text-white"
                        title={`Open ${f} in Code / Preview`}
                      >
                        <FileText className="h-3 w-3 shrink-0 opacity-60" />
                        <span className="truncate">{formatArtifactLabel(f)}</span>
                        <ArrowUpRight className="h-2.5 w-2.5 shrink-0 opacity-45" />
                      </button>
                    ) : (
                      <span
                        key={f}
                        title={f}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-black/[0.07] bg-white px-2 py-0.5 font-mono text-[10.5px] text-neutral-600 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-neutral-300"
                      >
                        <FileText className="h-3 w-3 shrink-0 opacity-60" />
                        <span className="truncate">{formatArtifactLabel(f)}</span>
                      </span>
                    )
                  )}
                </div>
              )}

              {isQuestion && msgId && onReplyOrchestration && (
                <div className="mt-3 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.07]">
                  {alreadyReplied ? (
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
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
                        className="min-w-0 flex-1 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.1] dark:bg-[#18181D] dark:text-neutral-100"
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
  )
}
