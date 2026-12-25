import React, { useMemo, useState } from 'react'
import { marked } from 'marked'
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  GitFork,
  Image as ImageIcon,
  RotateCcw,
  ShieldAlert,
  Terminal,
  User,
  Wrench,
  X
} from 'lucide-react'
import type {
  BotCheckpoint,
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
    <div className="my-2 overflow-hidden rounded-xl border border-black/[0.07] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#0F0F12]">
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
      <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-neutral-800 dark:text-neutral-200">
        <code>{code}</code>
      </pre>
    </div>
  )
}

const MarkdownContent: React.FC<{ text: string }> = ({ text }) => {
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text])

  if (blocks.length === 0) {
    return <p className="whitespace-pre-wrap">{text}</p>
  }

  return (
    <div className="flex flex-col gap-1">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return (
            <CopyableCodeBlock
              key={idx}
              code={block.content}
              lang={block.lang}
            />
          )
        }
        const rawHtml = marked.parse(block.content, { gfm: true, breaks: true })
        const safe = sanitizeHtml(typeof rawHtml === 'string' ? rawHtml : '')
        return (
          <div
            key={idx}
            className="text-[13px] leading-relaxed text-neutral-800 dark:text-neutral-200 [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-neutral-300 [&_blockquote]:pl-3 [&_blockquote]:text-neutral-500 dark:[&_blockquote]:border-neutral-700 dark:[&_blockquote]:text-neutral-400 [&_code]:rounded [&_code]:bg-black/[0.055] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11.5px] dark:[&_code]:bg-white/[0.09] [&_h1]:mb-1.5 [&_h1]:mt-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mb-1 [&_h2]:mt-2 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:mb-1 [&_h3]:mt-1.5 [&_h3]:text-[13px] [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_p]:my-1.5 [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_table]:text-xs [&_td]:border [&_td]:border-black/[0.08] [&_td]:px-2 [&_td]:py-1 dark:[&_td]:border-white/[0.08] [&_th]:border [&_th]:border-black/[0.08] [&_th]:bg-[#FAFAFA] [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold dark:[&_th]:border-white/[0.08] dark:[&_th]:bg-[#0F0F12] [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5"
            dangerouslySetInnerHTML={{ __html: safe }}
          />
        )
      })}
    </div>
  )
}

/**
 * Classifies whether a non-user step is a compact tool/activity trace (collapsible card)
 * versus a substantive AI response (rendered prominently in Markdown).
 */
function isActivityStep(step: BotTimelineStep): boolean {
  if (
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

const ActivityGroupCard: React.FC<{ steps: BotTimelineStep[] }> = ({
  steps
}) => {
  const [expanded, setExpanded] = useState(false)
  const latest = steps[steps.length - 1]
  const hasGuard = steps.some((s) => s.kind === 'guard')

  return (
    <div className="ml-10">
      <div
        className={`overflow-hidden rounded-xl border transition-colors ${
          hasGuard
            ? 'border-rose-200/80 bg-rose-50/60 dark:border-rose-500/25 dark:bg-rose-500/10'
            : 'border-black/[0.06] bg-[#FAFAFA]/90 dark:border-white/[0.07] dark:bg-[#0F0F12]/90'
        }`}
      >
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11px] transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
        >
          <div className="flex min-w-0 items-center gap-2">
            {expanded ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-neutral-400" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-neutral-400" />
            )}
            {hasGuard ? (
              <ShieldAlert className="h-3 w-3 shrink-0 text-rose-500" />
            ) : (
              <Wrench className="h-3 w-3 shrink-0 text-neutral-400" />
            )}
            <span className="truncate text-neutral-600 dark:text-neutral-300">
              {steps.length === 1
                ? latest.text
                : `${steps.length} actions · ${latest.text}`}
            </span>
          </div>
          <span className="shrink-0 font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
            {new Date(latest.timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit'
            })}
          </span>
        </button>

        {expanded && (
          <div className="flex flex-col gap-1 border-t border-black/[0.06] px-3 py-2 dark:border-white/[0.06]">
            {steps.map((s) => (
              <div
                key={s.id}
                className="flex items-start justify-between gap-3 text-[11px] text-neutral-600 dark:text-neutral-400"
              >
                <div className="flex min-w-0 items-start gap-1.5">
                  <Terminal className="mt-0.5 h-3 w-3 shrink-0 opacity-50" />
                  <span className="whitespace-pre-wrap break-words">
                    {s.text}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-neutral-400">
                  {new Date(s.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit'
                  })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

interface ChatMessageStreamProps {
  botName: string
  steps: BotTimelineStep[]
  checkpoints: BotCheckpoint[]
  rewindingId: string | null
  onRewindCheckpoint: (checkpointId: string) => Promise<void>
}

export const ChatMessageStream: React.FC<ChatMessageStreamProps> = ({
  botName,
  steps,
  checkpoints,
  rewindingId,
  onRewindCheckpoint
}) => {
  const [confirmRewindId, setConfirmRewindId] = useState<string | null>(null)
  const [lightboxAtt, setLightboxAtt] = useState<StepAttachment | null>(null)

  const checkpointByStepId = useMemo(() => {
    const map = new Map<string, BotCheckpoint>()
    for (const c of checkpoints) {
      map.set(c.step_id, c)
    }
    return map
  }, [checkpoints])

  // Group consecutive activity/tool steps into compact Orca/Cursor collapsible blocks
  const renderedItems = useMemo(() => {
    const out: Array<
      | { type: 'step'; step: BotTimelineStep }
      | { type: 'activity_group'; steps: BotTimelineStep[] }
    > = []

    for (const step of steps) {
      if (isActivityStep(step)) {
        const prev = out[out.length - 1]
        if (prev && prev.type === 'activity_group') {
          prev.steps.push(step)
        } else {
          out.push({ type: 'activity_group', steps: [step] })
        }
      } else {
        out.push({ type: 'step', step })
      }
    }
    return out
  }, [steps])

  return (
    <>
      {renderedItems.map((item) => {
        if (item.type === 'activity_group') {
          return (
            <ActivityGroupCard
              key={item.steps[0].id}
              steps={item.steps}
            />
          )
        }

        const step = item.step

        // User message bubble + attached images + inline Rewind checkpoint button
        if (step.kind === 'user') {
          const ckpt = checkpointByStepId.get(step.id)
          const isConfirming = ckpt && confirmRewindId === ckpt.id
          const isRewinding = ckpt && rewindingId === ckpt.id

          return (
            <div key={step.id} className="group flex flex-col items-end gap-1">
              <div className="flex max-w-[84%] flex-col gap-2 rounded-2xl rounded-tr-sm bg-neutral-950 px-4 py-2.5 text-sm text-white shadow-xs dark:bg-neutral-100 dark:text-neutral-950">
                {step.attachments && step.attachments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {step.attachments.map((att) => (
                      <button
                        key={att.id}
                        type="button"
                        onClick={() => setLightboxAtt(att)}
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

                <div className="flex items-start gap-2.5">
                  <p className="whitespace-pre-wrap leading-relaxed">
                    {step.text}
                  </p>
                  <User className="mt-0.5 h-4 w-4 shrink-0 opacity-70" />
                </div>
              </div>

              {/* Per-turn Checkpoint Rewind trigger */}
              {ckpt && (
                <div className="flex items-center gap-1.5 px-1">
                  {isConfirming ? (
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
                  )}
                </div>
              )}
            </div>
          )
        }

        const isAnnotation = step.kind === 'annotation'
        const isHandoff = step.kind === 'handoff'

        return (
          <div key={step.id} className="flex items-start gap-3">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-black/[0.08] bg-[#FAFAFA] text-neutral-600 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300">
              {isAnnotation ? (
                <Crosshair className="h-3.5 w-3.5" />
              ) : isHandoff ? (
                <GitFork className="h-3.5 w-3.5" />
              ) : (
                <Bot className="h-3.5 w-3.5" />
              )}
            </div>
            <div
              className={`min-w-0 flex-1 rounded-2xl border px-4 py-3 text-sm leading-relaxed ${
                isAnnotation || isHandoff
                  ? 'border-black/[0.1] bg-[#FAFAFA] text-neutral-800 dark:border-white/[0.12] dark:bg-[#141417] dark:text-neutral-100'
                  : 'border-black/[0.07] bg-white text-neutral-800 shadow-2xs dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-200'
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                <span className="text-neutral-600 dark:text-neutral-300">
                  {isAnnotation
                    ? 'Visual / Diff Feedback'
                    : isHandoff
                      ? 'Agent Handoff'
                      : botName}
                </span>
                <span className="font-mono font-normal">
                  {new Date(step.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit'
                  })}
                </span>
              </div>

              <MarkdownContent text={step.text} />
            </div>
          </div>
        )
      })}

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
}
