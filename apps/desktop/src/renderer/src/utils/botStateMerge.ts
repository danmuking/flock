import type { BotState, BotTimelineStep } from '../types/protocol'

export const MAX_RENDERER_STEPS = 4000
export const MAX_RENDERER_STEP_CHARS = 16 * 1024 * 1024
export const DEFAULT_WINDOW_STEPS = 80

export function trimStepsToBudget(steps: BotTimelineStep[]): BotTimelineStep[] {
  if (steps.length <= 1) return steps
  let start = Math.max(0, steps.length - MAX_RENDERER_STEPS)
  let totalChars = 0
  for (let i = steps.length - 1; i >= start; i--) {
    totalChars += steps[i].text.length
    if (totalChars > MAX_RENDERER_STEP_CHARS && i < steps.length - 1) {
      start = i + 1
      break
    }
  }
  return start > 0 ? steps.slice(start) : steps
}

export function setBoundedRecord<V>(
  prev: Record<string, V>,
  key: string,
  value: V,
  maxEntries: number
): Record<string, V> {
  const next = { ...prev }
  if (key in next) {
    delete next[key]
  }
  next[key] = value
  const keys = Object.keys(next)
  while (keys.length > maxEntries) {
    const oldest = keys.shift()
    if (oldest !== undefined) delete next[oldest]
  }
  return next
}

export function isBotSnapshotEqual(a: BotState, b: BotState): boolean {
  if (a === b) return true
  if (
    a.updated_at !== b.updated_at ||
    a.status !== b.status ||
    a.summary !== b.summary ||
    a.name !== b.name ||
    a.model !== b.model ||
    a.streaming_thought !== b.streaming_thought ||
    a.streaming_reply !== b.streaming_reply ||
    a.context_tokens !== b.context_tokens ||
    a.context_window !== b.context_window ||
    a.context_window_override !== b.context_window_override ||
    a.reasoning_effort !== b.reasoning_effort ||
    a.sandbox_mode !== b.sandbox_mode ||
    a.coordinator_mode !== b.coordinator_mode ||
    a.diff_files !== b.diff_files ||
    a.diff_additions !== b.diff_additions ||
    a.diff_deletions !== b.diff_deletions ||
    a.rate_limited !== b.rate_limited ||
    a.cdp_connected !== b.cdp_connected ||
    a.steps.length !== b.steps.length ||
    (a.steps_total ?? 0) !== (b.steps_total ?? 0) ||
    Boolean(a.steps_has_more) !== Boolean(b.steps_has_more) ||
    Boolean(a.hibernated) !== Boolean(b.hibernated) ||
    Boolean(a.resuming) !== Boolean(b.resuming) ||
    (a.queued_prompts?.length ?? 0) !== (b.queued_prompts?.length ?? 0) ||
    (a.pending_approval?.prompt ?? null) !== (b.pending_approval?.prompt ?? null) ||
    (a.annotations?.length ?? 0) !== (b.annotations?.length ?? 0) ||
    (a.checkpoints?.length ?? 0) !== (b.checkpoints?.length ?? 0) ||
    (a.bot_highlights?.length ?? 0) !== (b.bot_highlights?.length ?? 0)
  ) {
    return false
  }
  const len = a.steps.length
  if (len > 0) {
    if (
      a.steps[0].id !== b.steps[0].id ||
      a.steps[len - 1].id !== b.steps[len - 1].id ||
      a.steps[len - 1].text !== b.steps[len - 1].text
    ) {
      return false
    }
  }
  return true
}

export function mergeWindowedBotUpdate(
  prevBot: BotState,
  incoming: BotState
): BotState {
  if (isBotSnapshotEqual(prevBot, incoming)) {
    return prevBot
  }
  if (prevBot.steps.length > 0 && incoming.steps.length === 0 && incoming.steps_has_more) {
    const total = Math.max(incoming.steps_total ?? prevBot.steps.length, prevBot.steps.length)
    return {
      ...incoming,
      steps: prevBot.steps,
      steps_total: total,
      steps_has_more: prevBot.steps_has_more ?? total > prevBot.steps.length
    }
  }
  if (!prevBot.steps.length || !incoming.steps.length) {
    return incoming
  }
  const incomingIds = new Set(incoming.steps.map((s) => s.id))
  const firstIncomingIdx = prevBot.steps.findIndex(
    (s) => s.id === incoming.steps[0].id
  )
  // If prevBot already held older steps preceding the incoming bounded window, preserve them
  // so live tool streaming updates never wipe loaded history or flicker the pagination button.
  if (firstIncomingIdx > 0) {
    const olderPrefix = prevBot.steps
      .slice(0, firstIncomingIdx)
      .filter((s) => !incomingIds.has(s.id))
    const combined = [...olderPrefix, ...incoming.steps]
    const mergedSteps = trimStepsToBudget(combined)
    const trimmedOldest = mergedSteps.length < combined.length
    const total = Math.max(incoming.steps_total ?? combined.length, combined.length)
    const hasMore =
      trimmedOldest
        ? true
        : prevBot.steps_has_more === false
          ? false
          : mergedSteps.length < total
    return {
      ...incoming,
      steps: mergedSteps,
      steps_total: total,
      steps_has_more: hasMore
    }
  }
  return incoming
}
