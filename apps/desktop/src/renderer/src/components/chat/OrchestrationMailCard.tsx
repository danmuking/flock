import React, { useState } from 'react'
import { MarkdownContent } from './MarkdownContent'
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  Check,
  ChevronRight,
  GitFork,
  MessageSquare,
  XCircle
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

