import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Copy,
  CornerUpLeft,
  Crosshair,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
  X
} from 'lucide-react'
import type {
  BotCheckpoint,
  BotStatus,
  BotTimelineStep,
  StepAttachment
} from '../types/protocol'
import { MarkdownContent } from './chat/MarkdownContent'
import {
  isActivityStep,
  LiveStatusIndicator,
  ProcessTraceDisclosure
} from './chat/ProcessTraceDisclosure'
import {
  OrchestrationMailCard,
  parseOrchestrationMailText
} from './chat/OrchestrationMailCard'


interface ChatMessageStreamProps {
  botId?: string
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
  restoreInFlight?: boolean
  initialWindowState?: { visibleCount: number; windowStartOffset: number }
  onWindowStateChange?: (next: { visibleCount: number; windowStartOffset: number }) => void
  resetWindowToBottomSeq?: number
}



export const ChatMessageStream: React.FC<ChatMessageStreamProps> = React.memo(({
  botId,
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
  onOpenArtifact,
  restoreInFlight,
  initialWindowState,
  onWindowStateChange,
  resetWindowToBottomSeq
}) => {
  const [confirmRewindId, setConfirmRewindId] = useState<string | null>(null)
  const [lightboxAtt, setLightboxAtt] = useState<StepAttachment | null>(null)
  const [hydratingLightbox, setHydratingLightbox] = useState(false)
  const [copiedStepId, setCopiedStepId] = useState<string | null>(null)

  const handleCopyStep = (stepId: string, text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopiedStepId(stepId)
    window.setTimeout(() => {
      setCopiedStepId((curr) => (curr === stepId ? null : curr))
    }, 1500)
  }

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

  const VIRTUALIZE_THRESHOLD = 120
  const WINDOW_DEFAULT_COUNT = 80
  const WINDOW_EXPAND_STEP = 60
  const MAX_MOUNTED_ROWS = 140

  const botKey = botId ?? botName
  const [visibleCount, setVisibleCount] = useState<number>(
    () => initialWindowState?.visibleCount ?? WINDOW_DEFAULT_COUNT
  )
  const [windowStartOffset, setWindowStartOffset] = useState<number>(
    () => initialWindowState?.windowStartOffset ?? 0
  )
  const expandSentinelRef = useRef<HTMLDivElement | null>(null)
  const initialStepIdsByBotRef = useRef<Record<string, Set<string>>>({})
  const windowByBotRef = useRef<
    Record<string, { visibleCount: number; windowStartOffset: number }>
  >({})
  const lastBotKeyRef = useRef<string>(botKey)

  if (!initialStepIdsByBotRef.current[botKey]) {
    initialStepIdsByBotRef.current[botKey] = new Set(steps.map((s) => s.id))
  }
  const initialStepIdsRef = { current: initialStepIdsByBotRef.current[botKey] }

  useEffect(() => {
    if (lastBotKeyRef.current === botKey) return
    lastBotKeyRef.current = botKey
    const saved =
      windowByBotRef.current[botKey] ??
      initialWindowState ?? {
        visibleCount: WINDOW_DEFAULT_COUNT,
        windowStartOffset: 0
      }
    setVisibleCount(saved.visibleCount)
    setWindowStartOffset(saved.windowStartOffset)
  }, [botKey, initialWindowState])

  const lastResetBottomSeqRef = useRef<number>(resetWindowToBottomSeq ?? 0)
  useEffect(() => {
    if (
      !resetWindowToBottomSeq ||
      resetWindowToBottomSeq === lastResetBottomSeqRef.current
    ) {
      return
    }
    lastResetBottomSeqRef.current = resetWindowToBottomSeq
    setWindowStartOffset(0)
    setVisibleCount(WINDOW_DEFAULT_COUNT)
    windowByBotRef.current[botKey] = {
      visibleCount: WINDOW_DEFAULT_COUNT,
      windowStartOffset: 0
    }
  }, [resetWindowToBottomSeq, botKey])

  useEffect(() => {
    const next = { visibleCount, windowStartOffset }
    windowByBotRef.current[botKey] = next
    onWindowStateChange?.(next)
  }, [botKey, visibleCount, windowStartOffset, onWindowStateChange])

  const shouldWindow = renderedItems.length > VIRTUALIZE_THRESHOLD
  const maxStart = shouldWindow
    ? Math.max(0, renderedItems.length - MAX_MOUNTED_ROWS)
    : 0
  const hiddenTopCount = shouldWindow
    ? Math.max(0, renderedItems.length - visibleCount - windowStartOffset)
    : 0
  const clampedStart = Math.min(hiddenTopCount, Math.max(0, renderedItems.length - 1))
  const windowEnd = shouldWindow
    ? Math.min(renderedItems.length, clampedStart + MAX_MOUNTED_ROWS)
    : renderedItems.length
  const hiddenBottomCount = Math.max(0, renderedItems.length - windowEnd)
  const visibleItems = useMemo(
    () =>
      clampedStart > 0 || windowEnd < renderedItems.length
        ? renderedItems.slice(clampedStart, windowEnd)
        : renderedItems,
    [renderedItems, clampedStart, windowEnd]
  )

  // Automatically shift/expand the DOM window when jumping to a quoted message outside the slice
  useEffect(() => {
    if (!highlightedStepId || (clampedStart === 0 && hiddenBottomCount === 0)) return
    const targetIdx = renderedItems.findIndex((item) =>
      item.type === 'step'
        ? item.step.id === highlightedStepId
        : item.steps.some((s) => s.id === highlightedStepId)
    )
    if (targetIdx >= 0 && (targetIdx < clampedStart || targetIdx >= windowEnd)) {
      const desiredStart = Math.max(0, targetIdx - 12)
      setVisibleCount(Math.min(renderedItems.length, MAX_MOUNTED_ROWS))
      setWindowStartOffset(Math.max(0, renderedItems.length - desiredStart - MAX_MOUNTED_ROWS))
    }
  }, [highlightedStepId, clampedStart, windowEnd, hiddenBottomCount, renderedItems])

  // Slide DOM window upward as user scrolls near the top sentinel (recycling bottom rows past MAX_MOUNTED_ROWS)
  useEffect(() => {
    if (clampedStart <= 0 || restoreInFlight) return
    const el = expandSentinelRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleCount((cur) => {
            if (cur < MAX_MOUNTED_ROWS) {
              return Math.min(renderedItems.length, Math.min(MAX_MOUNTED_ROWS, cur + WINDOW_EXPAND_STEP))
            }
            setWindowStartOffset((off) => Math.min(maxStart, off + WINDOW_EXPAND_STEP))
            return cur
          })
        }
      },
      { rootMargin: '200px 0px 0px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [clampedStart, maxStart, renderedItems.length, restoreInFlight])

  const lastItemIsTrace =
    renderedItems.length > 0 &&
    renderedItems[renderedItems.length - 1].type === 'trace_group'

  const remainingOlderCount =
    typeof stepsTotal === 'number' && stepsTotal > steps.length
      ? stepsTotal - steps.length
      : null

  return (
    <>
      {hiddenTopCount > 0 && (
        <div ref={expandSentinelRef} className="flex justify-center py-1">
          <button
            type="button"
            onClick={() =>
              setVisibleCount((cur) =>
                Math.min(renderedItems.length, cur + WINDOW_EXPAND_STEP)
              )
            }
            className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-[#FAFAFA] px-3 py-1 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-300 dark:hover:bg-[#1C1C20] dark:hover:text-white"
          >
            展开更早的 {hiddenTopCount} 条已加载消息
          </button>
        </div>
      )}

      {steps.length > 0 && stepsHasMore && (
        <div className="flex h-8 items-center justify-center">
          {loadingOlderSteps ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-neutral-400 dark:text-neutral-500">
              <Loader2 className="h-3 w-3 animate-spin" />
              Loading earlier messages…
            </span>
          ) : olderStepsError && onLoadOlderSteps ? (
            <button
              type="button"
              onClick={() => void onLoadOlderSteps()}
              className="inline-flex items-center gap-1.5 rounded-full border border-rose-200/80 bg-rose-50/80 px-3 py-1 text-[11px] font-medium text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20"
            >
              <RotateCcw className="h-3 w-3" />
              Retry loading earlier messages
              {remainingOlderCount ? ` (${remainingOlderCount} more)` : ''}
            </button>
          ) : onLoadOlderSteps ? (
            <button
              type="button"
              onClick={() => void onLoadOlderSteps()}
              className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.07] bg-[#FAFAFA] px-3 py-1 text-[11px] font-medium text-neutral-500 transition-colors hover:border-black/[0.12] hover:bg-neutral-100 hover:text-neutral-900 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-400 dark:hover:border-white/[0.14] dark:hover:bg-[#1C1C20] dark:hover:text-neutral-100"
            >
              Load earlier messages
              {remainingOlderCount ? ` (${remainingOlderCount})` : ''}
            </button>
          ) : null}
        </div>
      )}

      {visibleItems.map((item, idx) => {
        const isLastItem = idx === visibleItems.length - 1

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

          const isNewlyAppended =
            !initialStepIdsRef.current?.has(step.id) &&
            idx >= visibleItems.length - 4
          return (
            <div
              key={step.id}
              data-step-id={step.id}
              data-flock-message-row="1"
              style={
                !isLastItem
                  ? { contentVisibility: 'auto', containIntrinsicSize: '0 72px' }
                  : undefined
              }
              className={`group flex min-w-0 flex-col gap-1 rounded-xl transition-all duration-300 ${
                isNewlyAppended ? 'flock-fade-up' : ''
              } ${
                isHighlighted
                  ? 'flock-highlight-flash ring-2 ring-neutral-900/25 ring-offset-2 ring-offset-white dark:ring-white/30 dark:ring-offset-[#09090B]'
                  : ''
              }`}
            >
              <div
                data-user-bubble="1"
                className="flex w-full min-w-0 flex-col gap-2 overflow-hidden rounded-xl border border-black/[0.08] bg-[#F7F7F8] px-4 py-3 text-[var(--chat-font-size,14px)] leading-[var(--chat-line-height,1.65)] text-neutral-900 dark:border-white/[0.08] dark:bg-[#19191D] dark:text-neutral-100"
              >
                {step.reply_to && (
                  <button
                    type="button"
                    data-inline-quote="1"
                    onClick={() => onJumpToStep?.(step.reply_to!.step_id)}
                    title="Jump to quoted message"
                    className="flex w-full min-w-0 items-start justify-between gap-2 rounded-lg border border-black/[0.06] bg-white/80 px-3 py-2 text-left transition-colors hover:bg-white dark:border-white/[0.07] dark:bg-white/[0.04] dark:hover:bg-white/[0.07]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-neutral-600 dark:text-neutral-300">
                        <CornerUpLeft className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate">
                          {step.reply_to.author_label}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 break-words text-[11.5px] leading-snug text-neutral-500 [overflow-wrap:anywhere] dark:text-neutral-400">
                        {step.reply_to.excerpt}
                      </p>
                    </div>
                    <ArrowUpRight className="mt-0.5 h-3 w-3 shrink-0 text-neutral-400 dark:text-neutral-500" />
                  </button>
                )}

                {step.attachments && step.attachments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {step.attachments.map((att) => (
                      <button
                        key={att.id}
                        type="button"
                        onClick={() => handleOpenAttachment(step.id, att)}
                        className="group/img relative overflow-hidden rounded-lg border border-black/[0.09] bg-white dark:border-white/[0.1] dark:bg-white/[0.05]"
                        title={`View ${att.filename}`}
                      >
                        {att.data_url ? (
                          <img
                            src={att.data_url}
                            alt={att.filename}
                            className="h-16 w-20 object-cover transition-transform group-hover/img:scale-105"
                          />
                        ) : (
                          <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-neutral-700 dark:text-neutral-300">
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

                <p className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                  {step.text}
                </p>
              </div>

              {/* Per-turn Reply & Checkpoint Rewind triggers (bottom-right) */}
              {(ckpt || onReplyToStep) && (
                <div
                  data-message-actions="user"
                  className="flex items-center justify-end gap-1.5 px-1"
                >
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
        const isError =
          step.kind === 'error' ||
          (step.kind === 'system' &&
            /^(model switch rejected by acp:|acp_model_error:)/i.test(
              step.text.trim()
            ))

        const isHighlighted = highlightedStepId === step.id

        const isNewlyAppended =
          !initialStepIdsRef.current?.has(step.id) &&
          idx >= visibleItems.length - 4
        const isSpecialSurface = isError || isOutboundCard || isAnnotation
        return (
          <div
            key={step.id}
            data-step-id={step.id}
            data-flock-message-row="1"
            style={
              !isLastItem
                ? { contentVisibility: 'auto', containIntrinsicSize: '0 96px' }
                : undefined
            }
            className={`group flex min-w-0 flex-col rounded-xl transition-all duration-300 ${
              isNewlyAppended ? 'flock-fade-up' : ''
            } ${
              isHighlighted
                ? 'flock-highlight-flash ring-2 ring-neutral-900/25 ring-offset-2 ring-offset-white dark:ring-white/30 dark:ring-offset-[#09090B]'
                : ''
            }`}
          >
            <div
              className={`min-w-0 overflow-hidden ${
                isError
                  ? 'rounded-xl border border-rose-200/80 bg-rose-50/70 px-4 py-3 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-100'
                  : isOutboundCard
                    ? 'rounded-xl border border-dashed border-black/[0.14] bg-[#FAFAFA]/80 px-4 py-3 text-neutral-700 dark:border-white/[0.16] dark:bg-[#121216] dark:text-neutral-200'
                    : isAnnotation
                      ? 'rounded-xl border border-black/[0.1] bg-[#FAFAFA] px-4 py-3 text-neutral-800 dark:border-white/[0.12] dark:bg-[#141417] dark:text-neutral-100'
                      : 'px-0.5 py-0.5 text-neutral-800 dark:text-neutral-200'
              }`}
            >
              {isSpecialSurface && (
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                  {isError ? (
                    <AlertTriangle className="h-3.5 w-3.5 text-rose-500" />
                  ) : isAnnotation ? (
                    <Crosshair className="h-3.5 w-3.5" />
                  ) : (
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  )}
                  <span
                    className={
                      isError
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-neutral-700 dark:text-neutral-300'
                    }
                  >
                    {isError
                      ? 'Error'
                      : isAnnotation
                        ? 'Visual / Diff Feedback'
                        : isDispatch
                          ? 'Dispatched Worker'
                          : 'Task Handoff'}
                  </span>
                </div>
              )}

              <MarkdownContent
                text={step.text}
                onOpenArtifact={onOpenArtifact}
              />
            </div>

            <div
              data-message-actions="assistant"
              className="mt-1 flex items-center justify-end gap-1.5 px-0.5"
            >
              <span className="font-mono text-[10px] text-neutral-400 opacity-0 transition-opacity group-hover:opacity-100 dark:text-neutral-500">
                {new Date(step.timestamp).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit'
                })}
              </span>
              <button
                type="button"
                onClick={() => handleCopyStep(step.id, step.text)}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-neutral-400 opacity-0 transition-all hover:bg-black/[0.05] hover:text-neutral-800 group-hover:opacity-100 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="Copy message"
              >
                {copiedStepId === step.id ? (
                  <>
                    <Check className="flock-copy-pop h-2.5 w-2.5 text-emerald-500" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-2.5 w-2.5" />
                    Copy
                  </>
                )}
              </button>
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
            </div>
          </div>
        )
      })}

      {/* Resumable Live Streaming Draft (survives tab switches and WS reconnects) */}
      {isActive && streamingThought && streamingThought.trim() && (
        <div className="flex min-w-0 flex-col gap-1 text-[var(--chat-trace-size,12.5px)]">
          <div className="flex items-center gap-1.5 text-neutral-500 dark:text-neutral-400">
            <span className="flock-think-dot shrink-0" />
            <span className="flock-shimmer-text">Thinking…</span>
          </div>
          <div className="flock-thinking-rail is-live">
            <p className="min-w-0 whitespace-pre-wrap break-words leading-[1.6] text-neutral-500 [overflow-wrap:anywhere] dark:text-neutral-400">
              {streamingThought}
            </p>
          </div>
        </div>
      )}

      {isActive && streamingReply && streamingReply.trim() && (
        <div className="min-w-0 px-0.5 py-0.5 text-neutral-800 dark:text-neutral-200">
          <MarkdownContent
            text={streamingReply}
            onOpenArtifact={onOpenArtifact}
          />
          <div className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-neutral-400 dark:text-neutral-500">
            <span className="flock-think-dot shrink-0" />
            <span className="flock-shimmer-text">Streaming…</span>
          </div>
        </div>
      )}

      {/* Live Generating / Thinking Indicator (avoid duplicating when last trace row or draft is already live) */}
      {isActive &&
        !lastItemIsTrace &&
        !streamingThought?.trim() &&
        !streamingReply?.trim() && <LiveStatusIndicator status={botStatus} />}

      {hiddenBottomCount > 0 && (
        <div className="flex justify-center py-1">
          <button
            type="button"
            onClick={() => {
              setWindowStartOffset(0)
              setVisibleCount(WINDOW_DEFAULT_COUNT)
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-[#FAFAFA] px-3 py-1 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-300 dark:hover:bg-[#1C1C20] dark:hover:text-white"
          >
            回到最新消息（下方已回收 {hiddenBottomCount} 条）
          </button>
        </div>
      )}

      {/* Image Lightbox Modal */}
      {lightboxAtt && (
        <div
          onClick={() => setLightboxAtt(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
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
