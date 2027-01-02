import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFilesApi } from './useFilesApi'
import type {
  AccountUsageSnapshot,
  BotDiffSummary,
  BotDispatchSummary,
  BotMemoryHistoryEntry,
  BotMemorySnapshot,
  BotState,
  BotTimelineStep,
  BrowserAction,
  CreateBotRequest,
  DeviceNode,
  JobItem,
  JobPriority,
  JobSourceConfig,
  JobsListResponse,
  JobStatus,
  MergeResult,
  NormalizedRect,
  ServerEvent,
  StepsPageResponse,
  TidyResponse
} from '../types/protocol'
import { normalizeServerUrl, toWebSocketUrl } from '../utils/serverUrl'

const SERVER_URL_KEY = 'flock:server_url'
const AUTH_TOKEN_KEY = 'flock:auth_token'
const BOTS_CACHE_KEY = 'flock:bots_cache_v1'
const LAST_SELECTED_BOT_KEY = 'flock:last_selected_bot_id'
const MAX_CACHED_BOTS = 200
const WS_RECONNECT_DELAYS_MS = [50, 100, 200, 400, 800, 1500, 2500]

const MAX_RENDERER_STEPS = 4000
const MAX_RENDERER_STEP_CHARS = 16 * 1024 * 1024
const DEFAULT_WINDOW_STEPS = 80
const MAX_EXPANDED_HISTORY_BOTS = 4
const MAX_VIEWPORT_FRAMES = 4
const MAX_TERMINAL_BOTS = 16
const STREAM_DRAFT_FLUSH_MS = 120
const BOT_UPDATE_FLUSH_MS = 100
const MAX_PENDING_OUTBOX = 50

function isLocalHttpBase(httpBase: string): boolean {
  try {
    const u = new URL(httpBase)
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1'
  } catch {
    return false
  }
}

function loadCachedBots(): BotState[] {
  try {
    const raw = window.localStorage.getItem(BOTS_CACHE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed as BotState[]
  } catch {
    return []
  }
}

function saveCachedBots(bots: BotState[]): void {
  try {
    const compact: BotState[] = bots.slice(0, MAX_CACHED_BOTS).map((b) => ({
      ...b,
      steps: [],
      steps_total: b.steps_total ?? b.steps.length,
      steps_has_more: Boolean(b.steps_has_more || (b.steps_total ?? b.steps.length) > 0),
      checkpoints: [],
      annotations: [],
      streaming_thought: null,
      streaming_reply: null
    }))
    window.localStorage.setItem(BOTS_CACHE_KEY, JSON.stringify(compact))
  } catch {
    // Ignore localStorage quota / private mode errors
  }
}

function trimStepsToBudget(steps: BotTimelineStep[]): BotTimelineStep[] {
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

function setBoundedRecord<V>(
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

function isBotSnapshotEqual(a: BotState, b: BotState): boolean {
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

function mergeWindowedBotUpdate(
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

export function useDaemon() {
  const [customServerUrl, setCustomServerUrl] = useState<string>(
    () => window.localStorage.getItem(SERVER_URL_KEY) ?? ''
  )
  const [authToken, setAuthToken] = useState<string>(
    () => window.localStorage.getItem(AUTH_TOKEN_KEY) ?? ''
  )
  const [authRequired, setAuthRequired] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [connected, setConnected] = useState(false)
  const [snapshotLoaded, setSnapshotLoaded] = useState(false)
  const [bots, setBots] = useState<BotState[]>(loadCachedBots)
  const [nodes, setNodes] = useState<DeviceNode[]>([])
  const botsRef = useRef<BotState[]>([])
  botsRef.current = bots

  // Per-Bot subscription store & LRU background history recycler
  const botByIdRef = useRef<Map<string, BotState>>(new Map())
  const botSubscribersRef = useRef<Map<string, Set<() => void>>>(new Map())
  const recentBotIdsRef = useRef<string[]>(
    (() => {
      try {
        const saved = window.localStorage.getItem(LAST_SELECTED_BOT_KEY)
        return saved ? [saved] : []
      } catch {
        return []
      }
    })()
  )
  const reconnectAttemptRef = useRef(0)
  const loadingStepsPromiseRef = useRef<Map<string, Promise<boolean>>>(new Map())
  const fetchOlderStepsRef = useRef<(botId: string, limit?: number) => Promise<boolean>>(
    async () => false
  )

  useEffect(() => {
    const prevMap = botByIdRef.current
    const nextMap = new Map<string, BotState>()
    const changedIds: string[] = []
    for (const b of bots) {
      nextMap.set(b.id, b)
      if (prevMap.get(b.id) !== b) {
        changedIds.push(b.id)
      }
    }
    for (const id of prevMap.keys()) {
      if (!nextMap.has(id)) {
        changedIds.push(id)
      }
    }
    botByIdRef.current = nextMap
    if (changedIds.length > 0 && botSubscribersRef.current.size > 0) {
      for (const id of changedIds) {
        const subs = botSubscribersRef.current.get(id)
        if (!subs) continue
        for (const fn of subs) {
          fn()
        }
      }
    }
  }, [bots])

  const subscribeBot = useCallback((botId: string, listener: () => void) => {
    let subs = botSubscribersRef.current.get(botId)
    if (!subs) {
      subs = new Set()
      botSubscribersRef.current.set(botId, subs)
    }
    subs.add(listener)
    return () => {
      const current = botSubscribersRef.current.get(botId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) {
        botSubscribersRef.current.delete(botId)
      }
    }
  }, [])

  const getBotById = useCallback(
    (botId: string): BotState | undefined => botByIdRef.current.get(botId),
    []
  )

  const markBotActive = useCallback((botId: string) => {
    if (!botId) return
    const nextLru = [
      botId,
      ...recentBotIdsRef.current.filter((id) => id !== botId)
    ].slice(0, MAX_EXPANDED_HISTORY_BOTS)
    recentBotIdsRef.current = nextLru
    const keepSet = new Set(nextLru)

    // Notify daemon which Bot this client is actively viewing so high-frequency streams
    // are filtered and unviewed settled Bots can be released earlier.
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: 'subscribe', bot_id: botId })
      )
    }

    // Lazy-hydrate the first window of steps immediately if this historical Bot was loaded metadata-only
    const target = botsRef.current.find((b) => b.id === botId)
    if (target && target.steps.length === 0 && target.steps_has_more) {
      void fetchOlderStepsRef.current(botId, DEFAULT_WINDOW_STEPS)
    }

    startTransition(() => {
      setBots((prev) => {
        let changed = false
        const next = prev.map((b) => {
          if (keepSet.has(b.id) || b.steps.length <= DEFAULT_WINDOW_STEPS) {
            return b
          }
          changed = true
          const trimmed = b.steps.slice(-DEFAULT_WINDOW_STEPS)
          const total = Math.max(b.steps_total ?? b.steps.length, b.steps.length)
          return {
            ...b,
            steps: trimmed,
            steps_total: total,
            steps_has_more: true
          }
        })
        return changed ? next : prev
      })
    })
  }, [])
  const [terminalLogs, setTerminalLogs] = useState<Record<string, string>>({})
  const [viewportFrames, setViewportFrames] = useState<Record<string, string>>(
    {}
  )
  const [memoryRevisions, setMemoryRevisions] = useState<
    Record<string, { version: number; lastPath: string }>
  >({})
  const [accountUsage, setAccountUsage] = useState<AccountUsageSnapshot | null>(
    null
  )

  const httpBase = useMemo(
    () => normalizeServerUrl(customServerUrl),
    [customServerUrl]
  )
  const wsUrl = useMemo(
    () => toWebSocketUrl(httpBase, authToken.trim(), recentBotIdsRef.current[0]),
    [httpBase, authToken]
  )

  const wsRef = useRef<WebSocket | null>(null)
  const reconnectTimer = useRef<number | null>(null)
  const connectGenRef = useRef(0)
  const pendingStreamDraftsRef = useRef<
    Record<
      string,
      {
        streaming_thought: string | null | undefined
        streaming_reply: string | null | undefined
        context_tokens: number
      }
    >
  >({})
  const streamDraftFlushTimerRef = useRef<number | null>(null)
  const pendingBotUpdatesRef = useRef<Record<string, BotState>>({})
  const botUpdateRafRef = useRef<number | null>(null)
  const pendingOutboxRef = useRef<Array<{ id: string; payload: unknown }>>([])
  const commandErrorSeqRef = useRef(0)
  const [lastCommandError, setLastCommandError] = useState<{
    id: number
    command: string
    error: string
  } | null>(null)
  const clearCommandError = useCallback(() => setLastCommandError(null), [])
  const pendingViewportFramesRef = useRef<Record<string, string>>({})
  const viewportFlushTimerRef = useRef<number | null>(null)
  const pendingTerminalChunksRef = useRef<Record<string, string>>({})
  const terminalFlushRafRef = useRef<number | null>(null)

  const apiFetch = useCallback(
    async (path: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      if (authToken.trim()) {
        headers.set('Authorization', `Bearer ${authToken.trim()}`)
      }
      const res = await fetch(`${httpBase}${path}`, { ...init, headers })
      if (res.status === 401) {
        setAuthRequired(true)
        setAuthError('Invalid or missing access token')
      }
      return res
    },
    [httpBase, authToken]
  )

  useEffect(() => {
    void window.flockNative?.setHubConnection?.(customServerUrl, authToken)
  }, [customServerUrl, authToken])

  const setConnectionConfig = useCallback(
    (nextServerUrl: string, nextToken: string) => {
      const cleanedUrl = nextServerUrl.trim().replace(/\/+$/, '')
      const cleanedToken = nextToken.trim()

      if (cleanedUrl) {
        window.localStorage.setItem(SERVER_URL_KEY, cleanedUrl)
      } else {
        window.localStorage.removeItem(SERVER_URL_KEY)
      }

      if (cleanedToken) {
        window.localStorage.setItem(AUTH_TOKEN_KEY, cleanedToken)
      } else {
        window.localStorage.removeItem(AUTH_TOKEN_KEY)
      }

      void window.flockNative?.setHubConnection?.(cleanedUrl, cleanedToken)

      setAuthError(null)
      setAuthRequired(false)
      setCustomServerUrl(cleanedUrl)
      setAuthToken(cleanedToken)
    },
    []
  )

  const connect = useCallback(async () => {
    const gen = connectGenRef.current
    if (
      wsRef.current?.readyState === WebSocket.OPEN ||
      wsRef.current?.readyState === WebSocket.CONNECTING
    ) {
      return
    }

    // Probe /api/health first for remote servers so protected servers can prompt for token cleanly.
    // Skip the blocking preflight on localhost so cold-start WebSocket handshakes happen immediately.
    if (!isLocalHttpBase(httpBase)) {
      try {
        const healthRes = await fetch(`${httpBase}/api/health`)
        if (connectGenRef.current !== gen) return
        if (healthRes.ok) {
          const health = (await healthRes.json()) as { auth_required?: boolean }
          if (connectGenRef.current !== gen) return
          if (health.auth_required) {
            if (!authToken.trim()) {
              setConnected(false)
              setAuthRequired(true)
              return
            }
            const verifyRes = await apiFetch('/api/settings')
            if (connectGenRef.current !== gen) return
            if (verifyRes.status === 401) {
              setConnected(false)
              setAuthRequired(true)
              setAuthError('Access token rejected by server')
              return
            }
          }
          setAuthRequired(false)
          setAuthError(null)
        }
      } catch {
        // Server may still be starting; fall through to retry timer
      }
    }

    if (connectGenRef.current !== gen) return
    if (
      wsRef.current?.readyState === WebSocket.OPEN ||
      wsRef.current?.readyState === WebSocket.CONNECTING
    ) {
      return
    }

    const liveWsUrl = toWebSocketUrl(httpBase, authToken.trim(), recentBotIdsRef.current[0])
    const ws = new WebSocket(liveWsUrl)
    wsRef.current = ws

    ws.onopen = () => {
      if (connectGenRef.current !== gen) {
        ws.close()
        return
      }
      reconnectAttemptRef.current = 0
      setConnected(true)
      setAuthRequired(false)
      setAuthError(null)
      const activeId = recentBotIdsRef.current[0]
      if (activeId) {
        ws.send(JSON.stringify({ type: 'subscribe', bot_id: activeId }))
      }
      if (pendingOutboxRef.current.length > 0) {
        const queued = pendingOutboxRef.current.splice(0, pendingOutboxRef.current.length)
        for (const item of queued) {
          try {
            ws.send(JSON.stringify(item.payload))
          } catch {
            pendingOutboxRef.current.push(item)
            break
          }
        }
      }
    }

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null
      }
      if (connectGenRef.current !== gen) return
      setConnected(false)
      if (reconnectTimer.current !== null) {
        window.clearTimeout(reconnectTimer.current)
      }
      const delay =
        WS_RECONNECT_DELAYS_MS[
          Math.min(reconnectAttemptRef.current, WS_RECONNECT_DELAYS_MS.length - 1)
        ]
      reconnectAttemptRef.current += 1
      reconnectTimer.current = window.setTimeout(() => {
        reconnectTimer.current = null
        void connect()
      }, delay)
    }

    ws.onerror = () => ws.close()

    ws.onmessage = (event) => {
      if (connectGenRef.current !== gen) return
      try {
        const msg = JSON.parse(event.data as string) as ServerEvent
        switch (msg.type) {
          case 'snapshot':
            setBots(msg.bots)
            saveCachedBots(msg.bots)
            if (Array.isArray(msg.nodes)) {
              setNodes(msg.nodes)
            }
            setSnapshotLoaded(true)
            break
          case 'nodes_updated':
            setNodes(msg.nodes)
            break
          case 'bot_updated':
            delete pendingStreamDraftsRef.current[msg.bot.id]
            pendingBotUpdatesRef.current[msg.bot.id] = msg.bot
            if (botUpdateRafRef.current === null) {
              botUpdateRafRef.current = window.setTimeout(() => {
                botUpdateRafRef.current = null
                const batch = pendingBotUpdatesRef.current
                pendingBotUpdatesRef.current = {}
                const ids = Object.keys(batch)
                if (ids.length === 0) return
                startTransition(() => {
                  setBots((prev) => {
                    const seen = new Set<string>()
                    let changed = false
                    const next = prev.map((b) => {
                      const incoming = batch[b.id]
                      if (!incoming) return b
                      seen.add(b.id)
                      const merged = mergeWindowedBotUpdate(b, incoming)
                      if (merged !== b) changed = true
                      return merged
                    })
                    const added: BotState[] = []
                    for (const id of ids) {
                      if (!seen.has(id)) {
                        added.push(batch[id])
                        changed = true
                      }
                    }
                    if (!changed) return prev
                    return added.length > 0 ? [...added, ...next] : next
                  })
                })
              }, BOT_UPDATE_FLUSH_MS)
            }
            break
          case 'bot_stream_draft':
            pendingStreamDraftsRef.current[msg.bot_id] = {
              streaming_thought: msg.streaming_thought,
              streaming_reply: msg.streaming_reply,
              context_tokens: msg.context_tokens
            }
            if (streamDraftFlushTimerRef.current === null) {
              streamDraftFlushTimerRef.current = window.setTimeout(() => {
                streamDraftFlushTimerRef.current = null
                const batch = pendingStreamDraftsRef.current
                pendingStreamDraftsRef.current = {}
                const ids = Object.keys(batch)
                if (ids.length === 0) return
                startTransition(() => {
                  setBots((prev) => {
                    let changed = false
                    const next = prev.map((b) => {
                      const draft = batch[b.id]
                      if (!draft) return b
                      if (
                        b.streaming_thought === draft.streaming_thought &&
                        b.streaming_reply === draft.streaming_reply &&
                        b.context_tokens === draft.context_tokens
                      ) {
                        return b
                      }
                      changed = true
                      return {
                        ...b,
                        streaming_thought: draft.streaming_thought,
                        streaming_reply: draft.streaming_reply,
                        context_tokens: draft.context_tokens
                      }
                    })
                    return changed ? next : prev
                  })
                })
              }, STREAM_DRAFT_FLUSH_MS)
            }
            break
          case 'bot_removed':
            delete pendingStreamDraftsRef.current[msg.bot_id]
            delete pendingBotUpdatesRef.current[msg.bot_id]
            delete pendingViewportFramesRef.current[msg.bot_id]
            setBots((prev) => prev.filter((b) => b.id !== msg.bot_id))
            setViewportFrames((prev) => {
              if (!(msg.bot_id in prev)) return prev
              const next = { ...prev }
              delete next[msg.bot_id]
              return next
            })
            setTerminalLogs((prev) => {
              if (!(msg.bot_id in prev)) return prev
              const next = { ...prev }
              delete next[msg.bot_id]
              return next
            })
            break
          case 'memory_updated':
            setMemoryRevisions((prev) => {
              const cur = prev[msg.bot_id]
              return {
                ...prev,
                [msg.bot_id]: {
                  version: (cur?.version ?? 0) + 1,
                  lastPath: msg.path
                }
              }
            })
            break
          case 'usage_updated':
            setAccountUsage(msg.usage)
            break
          case 'bot_terminal_chunk':
            if (!msg.chunk) break
            pendingTerminalChunksRef.current[msg.bot_id] =
              ((pendingTerminalChunksRef.current[msg.bot_id] ?? '') + msg.chunk).slice(-16000)
            if (terminalFlushRafRef.current === null) {
              terminalFlushRafRef.current = window.requestAnimationFrame(() => {
                terminalFlushRafRef.current = null
                const batch = pendingTerminalChunksRef.current
                pendingTerminalChunksRef.current = {}
                const entries = Object.entries(batch)
                if (entries.length === 0) return
                startTransition(() => {
                  setTerminalLogs((prev) => {
                    let next = prev
                    let changed = false
                    for (const [id, chunk] of entries) {
                      const prevVal = next[id] ?? ''
                      const nextVal = (prevVal + chunk).slice(-16000)
                      if (nextVal === prevVal) continue
                      next = setBoundedRecord(next, id, nextVal, MAX_TERMINAL_BOTS)
                      changed = true
                    }
                    return changed ? next : prev
                  })
                })
              })
            }
            break
          case 'bot_viewport_frame':
            pendingViewportFramesRef.current[msg.bot_id] =
              `data:${msg.mime};base64,${msg.data_base64}`
            if (viewportFlushTimerRef.current === null) {
              viewportFlushTimerRef.current = window.setTimeout(() => {
                viewportFlushTimerRef.current = null
                if (typeof document !== 'undefined' && document.hidden) {
                  // Keep latest frame per bot pending while hidden; avoid compositor churn
                  return
                }
                const batch = pendingViewportFramesRef.current
                pendingViewportFramesRef.current = {}
                const entries = Object.entries(batch)
                if (entries.length > 0) {
                  startTransition(() => {
                    setViewportFrames((prev) => {
                      let next = prev
                      let changed = false
                      for (const [id, frame] of entries) {
                        if (next[id] === frame) continue
                        next = setBoundedRecord(next, id, frame, MAX_VIEWPORT_FRAMES)
                        changed = true
                      }
                      return changed ? next : prev
                    })
                  })
                }
              }, 120)
            }
            break
          case 'command_error':
            commandErrorSeqRef.current += 1
            setLastCommandError({
              id: commandErrorSeqRef.current,
              command: msg.command,
              error: msg.error
            })
            break
          case 'error':
            commandErrorSeqRef.current += 1
            setLastCommandError({
              id: commandErrorSeqRef.current,
              command: 'server',
              error: msg.message
            })
            break
          default:
            break
        }
      } catch {
        // Ignore malformed frames
      }
    }
  }, [httpBase, wsUrl, authToken, apiFetch])

  useEffect(() => {
    connectGenRef.current += 1
    void connect()
    return () => {
      connectGenRef.current += 1
      if (reconnectTimer.current !== null) {
        window.clearTimeout(reconnectTimer.current)
        reconnectTimer.current = null
      }
      if (streamDraftFlushTimerRef.current !== null) {
        window.clearTimeout(streamDraftFlushTimerRef.current)
        streamDraftFlushTimerRef.current = null
      }
      pendingStreamDraftsRef.current = {}
      if (botUpdateRafRef.current !== null) {
        window.clearTimeout(botUpdateRafRef.current)
        botUpdateRafRef.current = null
      }
      pendingBotUpdatesRef.current = {}
      if (terminalFlushRafRef.current !== null) {
        window.cancelAnimationFrame(terminalFlushRafRef.current)
        terminalFlushRafRef.current = null
      }
      pendingTerminalChunksRef.current = {}
      if (viewportFlushTimerRef.current !== null) {
        window.clearTimeout(viewportFlushTimerRef.current)
        viewportFlushTimerRef.current = null
      }
      pendingViewportFramesRef.current = {}
      if (wsRef.current) {
        const closing = wsRef.current
        wsRef.current = null
        closing.onclose = null
        closing.onmessage = null
        closing.onerror = null
        closing.close()
      }
    }
  }, [connect])

  const send = useCallback((payload: unknown): boolean => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload))
      return true
    }
    const obj =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : null
    const cmdType = typeof obj?.type === 'string' ? obj.type : 'command'
    if (cmdType === 'send_message' && obj) {
      const clientMsgId =
        typeof obj.client_msg_id === 'string' && obj.client_msg_id
          ? obj.client_msg_id
          : `cmsg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      if (!pendingOutboxRef.current.some((x) => x.id === clientMsgId)) {
        if (pendingOutboxRef.current.length >= MAX_PENDING_OUTBOX) {
          pendingOutboxRef.current.shift()
        }
        pendingOutboxRef.current.push({
          id: clientMsgId,
          payload: { ...obj, client_msg_id: clientMsgId }
        })
      }
      commandErrorSeqRef.current += 1
      setLastCommandError({
        id: commandErrorSeqRef.current,
        command: 'send_message',
        error: '连接已断开，消息已暂存，重连后将自动发送'
      })
      return false
    }
    commandErrorSeqRef.current += 1
    setLastCommandError({
      id: commandErrorSeqRef.current,
      command: cmdType,
      error: '当前未连接到 daemon，操作未能发送'
    })
    return false
  }, [])

  const createBot = useCallback(
    async (request: CreateBotRequest): Promise<BotState | null> => {
      try {
        const res = await apiFetch('/api/bots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request)
        })
        if (res.ok) {
          const created = (await res.json()) as BotState
          setBots((prev) => {
            const exists = prev.some((b) => b.id === created.id)
            if (exists) {
              return prev.map((b) => (b.id === created.id ? created : b))
            }
            return [created, ...prev]
          })
          return created
        }
      } catch {
        // Fallback to WebSocket command if HTTP request fails
      }
      send({ type: 'create_bot', request })
      return null
    },
    [apiFetch, send]
  )

  const sendMessage = useCallback(
    (
      botId: string,
      text: string,
      attachments?: import('../types/protocol').StepAttachment[],
      replyToStepId?: string
    ) =>
      send({
        type: 'send_message',
        bot_id: botId,
        text,
        attachments: attachments ?? [],
        ...(replyToStepId ? { reply_to_step_id: replyToStepId } : {})
      }),
    [send]
  )

  const sendTerminalInput = useCallback(
    (botId: string, data: string) =>
      send({ type: 'send_terminal_input', bot_id: botId, data }),
    [send]
  )

  const resizeTerminal = useCallback(
    (botId: string, cols: number, rows: number) =>
      send({ type: 'resize_terminal', bot_id: botId, cols, rows }),
    [send]
  )

  const respondApproval = useCallback(
    (botId: string, approve: boolean) =>
      send({ type: 'respond_approval', bot_id: botId, approve }),
    [send]
  )

  const sendAnnotation = useCallback(
    (botId: string, rect: NormalizedRect, note: string, url?: string) =>
      send({
        type: 'send_annotation',
        bot_id: botId,
        rect,
        note,
        url: url ?? null,
        selector: null
      }),
    [send]
  )

  const setPreviewUrl = useCallback(
    (botId: string, url: string) =>
      send({ type: 'set_preview_url', bot_id: botId, url }),
    [send]
  )

  const browserInteract = useCallback(
    (botId: string, interaction: BrowserAction) =>
      send({ type: 'browser_interact', bot_id: botId, interaction }),
    [send]
  )

  const stopBot = useCallback(
    (botId: string) => send({ type: 'stop_bot', bot_id: botId }),
    [send]
  )

  const removeBot = useCallback(
    (botId: string) => send({ type: 'remove_bot', bot_id: botId }),
    [send]
  )

  const updateBotModel = useCallback(
    async (botId: string, model: string | null) => {
      const res = await apiFetch(`/api/bots/${botId}/model`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model })
      })
      if (!res.ok) throw new Error('Failed to update bot model')
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const updateBotModelConfig = useCallback(
    async (
      botId: string,
      patch: {
        context_window?: number
        reasoning_effort?: 'auto' | 'low' | 'medium' | 'high' | 'max'
        config_options?: Record<string, string>
      }
    ) => {
      const res = await apiFetch(`/api/bots/${botId}/model-config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        throw new Error(body?.error || 'Failed to update bot model config')
      }
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const updateBotSandbox = useCallback(
    async (botId: string, sandboxMode: 'standard' | 'auto_approve') => {
      const res = await apiFetch(`/api/bots/${botId}/sandbox`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sandbox_mode: sandboxMode })
      })
      if (!res.ok) throw new Error('Failed to update bot sandbox mode')
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const updateBotCoordinatorMode = useCallback(
    async (
      botId: string,
      coordinatorMode: import('../types/protocol').CoordinatorMode
    ) => {
      const res = await apiFetch(`/api/bots/${botId}/coordinator-mode`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coordinator_mode: coordinatorMode })
      })
      if (!res.ok) throw new Error('Failed to update coordinator mode')
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const fetchBotBranches = useCallback(
    async (botId: string): Promise<string[]> => {
      const res = await apiFetch(`/api/bots/${botId}/branches`)
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to list Git branches')
      }
      const data = (await res.json()) as { branches?: string[] }
      return data.branches ?? []
    },
    [apiFetch]
  )

  const checkoutBotBranch = useCallback(
    async (botId: string, branch: string, create = false): Promise<BotState> => {
      const res = await apiFetch(`/api/bots/${botId}/branch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branch, create })
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to switch Git branch')
      }
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const fetchDiff = useCallback(
    async (botId: string): Promise<BotDiffSummary> => {
      const res = await apiFetch(`/api/bots/${botId}/diff`)
      if (!res.ok) throw new Error('Failed to fetch diff')
      return (await res.json()) as BotDiffSummary
    },
    [apiFetch]
  )

  const mergeBot = useCallback(
    async (botId: string): Promise<MergeResult> => {
      const res = await apiFetch(`/api/bots/${botId}/merge`, {
        method: 'POST'
      })
      if (!res.ok) throw new Error('Failed to merge bot branch')
      return (await res.json()) as MergeResult
    },
    [apiFetch]
  )

  const {
    fetchFileTree,
    readFile,
    writeFile,
    deleteFile,
    renameFile,
    createDir,
    searchFiles
  } = useFilesApi(apiFetch)

  const fetchVisualTrace = useCallback(
    async (botId: string) => {
      const res = await apiFetch(`/api/bots/${botId}/trace`)
      if (!res.ok) return []
      return (await res.json()) as import('../types/protocol').VisualTraceFrame[]
    },
    [apiFetch]
  )

  const clearHighlights = useCallback(
    async (botId: string) => {
      await apiFetch(`/api/bots/${botId}/highlights`, {
        method: 'DELETE'
      })
    },
    [apiFetch]
  )

  const sendDiffComment = useCallback(
    async (
      botId: string,
      req: import('../types/protocol').DiffCommentRequest
    ) => {
      const res = await apiFetch(`/api/bots/${botId}/diff/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      if (!res.ok) throw new Error('Failed to send diff comment')
    },
    [apiFetch]
  )

  const fetchRoutines = useCallback(async () => {
    const res = await apiFetch('/api/routines')
    if (!res.ok) return []
    return (await res.json()) as import('../types/protocol').Routine[]
  }, [apiFetch])

  const createRoutine = useCallback(
    async (req: import('../types/protocol').CreateRoutineRequest) => {
      const res = await apiFetch('/api/routines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to create automation')
      }
      return (await res.json()) as import('../types/protocol').Routine
    },
    [apiFetch]
  )

  const updateRoutine = useCallback(
    async (id: string, req: import('../types/protocol').UpdateRoutineRequest) => {
      const res = await apiFetch(`/api/routines/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to update automation')
      }
      return (await res.json()) as import('../types/protocol').Routine
    },
    [apiFetch]
  )

  const toggleRoutine = useCallback(
    async (id: string, enabled: boolean) => updateRoutine(id, { enabled }),
    [updateRoutine]
  )

  const runRoutineNow = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/routines/${id}/run`, {
        method: 'POST'
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to run automation')
      }
      const data = (await res.json()) as {
        ok: boolean
        bot_id?: string | null
        run?: import('../types/protocol').RoutineRun
      }
      return data
    },
    [apiFetch]
  )

  const fetchRoutineRuns = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/routines/${id}/runs`)
      if (!res.ok) return []
      return (await res.json()) as import('../types/protocol').RoutineRun[]
    },
    [apiFetch]
  )

  const deleteRoutine = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/routines/${id}`, {
        method: 'DELETE'
      })
      if (!res.ok) throw new Error('Failed to delete automation')
    },
    [apiFetch]
  )

  const createPr = useCallback(
    async (
      botId: string,
      opts?: { title?: string; body?: string; draft?: boolean }
    ) => {
      const res = await apiFetch(`/api/bots/${botId}/pr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts ?? {})
      })
      if (!res.ok) throw new Error('Failed to create Pull Request')
      return (await res.json()) as import('../types/protocol').PrResult
    },
    [apiFetch]
  )

  const verifyBot = useCallback(
    async (botId: string, autoFix = true) => {
      const res = await apiFetch(`/api/bots/${botId}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_fix: autoFix })
      })
      if (!res.ok) throw new Error('Failed to run verify hooks')
      return (await res.json()) as import('../types/protocol').HookRunResult
    },
    [apiFetch]
  )

  const fetchMcpServers = useCallback(async () => {
    const res = await apiFetch('/api/mcp-servers')
    if (!res.ok) return []
    return (await res.json()) as import('../types/protocol').McpServerConfig[]
  }, [apiFetch])

  const createMcpServer = useCallback(
    async (req: import('../types/protocol').CreateMcpServerRequest) => {
      const res = await apiFetch('/api/mcp-servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      if (!res.ok) throw new Error('Failed to add MCP server')
      return (await res.json()) as import('../types/protocol').McpServerConfig
    },
    [apiFetch]
  )

  const updateMcpServer = useCallback(
    async (
      id: string,
      req: import('../types/protocol').UpdateMcpServerRequest
    ) => {
      const res = await apiFetch(`/api/mcp-servers/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to update MCP server')
      }
      return (await res.json()) as import('../types/protocol').McpServerConfig
    },
    [apiFetch]
  )

  const toggleMcpServer = useCallback(
    async (id: string, enabled: boolean) => updateMcpServer(id, { enabled }),
    [updateMcpServer]
  )

  const fetchMcpJson = useCallback(async () => {
    const res = await apiFetch('/api/mcp-servers/json')
    if (!res.ok) return { mcpServers: {} }
    return (await res.json()) as Record<string, unknown>
  }, [apiFetch])

  const saveMcpJson = useCallback(
    async (doc: Record<string, unknown>) => {
      const res = await apiFetch('/api/mcp-servers/json', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(doc)
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to save mcp.json')
      }
      return (await res.json()) as import('../types/protocol').McpServerConfig[]
    },
    [apiFetch]
  )

  const probeMcpServer = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/mcp-servers/${id}/probe`, {
        method: 'POST'
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to probe MCP server')
      }
      return (await res.json()) as import('../types/protocol').McpProbeResult
    },
    [apiFetch]
  )

  const deleteMcpServer = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/mcp-servers/${id}`, {
        method: 'DELETE'
      })
      if (!res.ok) throw new Error('Failed to delete MCP server')
    },
    [apiFetch]
  )

  const fetchSkills = useCallback(
    async (repoPath?: string) => {
      const qs = repoPath ? `?repo_path=${encodeURIComponent(repoPath)}` : ''
      const res = await apiFetch(`/api/skills${qs}`)
      if (!res.ok) return []
      return (await res.json()) as import('../types/protocol').SkillConfig[]
    },
    [apiFetch]
  )

  const createSkill = useCallback(
    async (req: import('../types/protocol').CreateSkillRequest) => {
      const res = await apiFetch('/api/skills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      if (!res.ok) throw new Error('Failed to create skill')
      return (await res.json()) as import('../types/protocol').SkillConfig
    },
    [apiFetch]
  )

  const toggleSkill = useCallback(
    async (id: string, enabled: boolean) => {
      const res = await apiFetch(`/api/skills/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled })
      })
      if (!res.ok) throw new Error('Failed to update skill')
      return (await res.json()) as import('../types/protocol').SkillConfig
    },
    [apiFetch]
  )

  const deleteSkill = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/skills/${id}`, {
        method: 'DELETE'
      })
      if (!res.ok) throw new Error('Failed to delete skill')
    },
    [apiFetch]
  )

  const fetchDaemonSettings = useCallback(async () => {
    const res = await apiFetch('/api/settings')
    if (!res.ok) throw new Error('Failed to load daemon settings')
    return (await res.json()) as {
      max_concurrency: number
      idle_hibernate_minutes: number
      acp_idle_timeout_secs?: number
      chrome_available: boolean
      version: string
      auth_required?: boolean
      web_ui_served?: boolean
    }
  }, [apiFetch])

  const updateDaemonSettings = useCallback(
    async (patch: {
      max_concurrency?: number
      idle_hibernate_minutes?: number
      acp_idle_timeout_secs?: number
    }) => {
      const res = await apiFetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      })
      if (!res.ok) throw new Error('Failed to update daemon settings')
      return (await res.json()) as {
        max_concurrency: number
        idle_hibernate_minutes: number
        acp_idle_timeout_secs?: number
        chrome_available: boolean
        version: string
        auth_required?: boolean
        web_ui_served?: boolean
      }
    },
    [apiFetch]
  )

  const fetchRuntimes = useCallback(
    async (refresh = false) => {
      const res = await apiFetch(
        refresh ? '/api/runtimes?refresh=true' : '/api/runtimes'
      )
      if (!res.ok) return []
      return (await res.json()) as import('../types/protocol').RuntimeInfo[]
    },
    [apiFetch]
  )

  const fetchWorkspaceInfo = useCallback(
    async (path?: string) => {
      const qs = path ? `?path=${encodeURIComponent(path)}` : ''
      const res = await apiFetch(`/api/workspace/info${qs}`)
      if (!res.ok) return null
      return (await res.json()) as import('../types/protocol').WorkspaceGitInfo
    },
    [apiFetch]
  )

  const uploadAttachment = useCallback(
    async (
      botId: string,
      filename: string,
      mimeType: string,
      dataBase64: string
    ) => {
      const res = await apiFetch(`/api/bots/${botId}/attachments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename,
          mime_type: mimeType,
          data_base64: dataBase64
        })
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to upload image attachment')
      }
      return (await res.json()) as import('../types/protocol').UploadAttachmentResponse
    },
    [apiFetch]
  )

  const rewindCheckpoint = useCallback(
    async (botId: string, checkpointId: string) => {
      const res = await apiFetch(
        `/api/bots/${botId}/checkpoints/${checkpointId}/rewind`,
        { method: 'POST' }
      )
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to rewind checkpoint')
      }
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const steerBot = useCallback(
    async (botId: string, text: string) => {
      const res = await apiFetch(`/api/bots/${botId}/steer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to steer Bot')
      }
    },
    [apiFetch]
  )

  const compactBot = useCallback(
    async (botId: string) => {
      const res = await apiFetch(`/api/bots/${botId}/compact`, {
        method: 'POST'
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to compact context')
      }
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const prewarmBot = useCallback(
    async (botId: string) => {
      const res = await apiFetch(`/api/bots/${encodeURIComponent(botId)}/prewarm`, {
        method: 'POST'
      })
      if (!res.ok) return false
      const data = (await res.json().catch(() => ({}))) as { warmed?: boolean }
      return Boolean(data.warmed)
    },
    [apiFetch]
  )

  const hibernateBot = useCallback(
    async (botId: string) => {
      const res = await apiFetch(`/api/bots/${encodeURIComponent(botId)}/hibernate`, {
        method: 'POST'
      })
      if (!res.ok) return false
      const data = (await res.json().catch(() => ({}))) as { hibernated?: boolean }
      return Boolean(data.hibernated)
    },
    [apiFetch]
  )

  const clearQueue = useCallback(
    async (botId: string) => {
      const res = await apiFetch(`/api/bots/${botId}/queue`, {
        method: 'DELETE'
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to clear queue')
      }
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const updateQueuedPrompt = useCallback(
    async (botId: string, itemId: string, text: string) => {
      const res = await apiFetch(`/api/bots/${botId}/queue/${itemId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to update queued message')
      }
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const removeQueuedPrompt = useCallback(
    async (botId: string, itemId: string) => {
      const res = await apiFetch(`/api/bots/${botId}/queue/${itemId}`, {
        method: 'DELETE'
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to remove queued message')
      }
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const sendQueuedPromptNow = useCallback(
    async (botId: string, itemId: string) => {
      const res = await apiFetch(`/api/bots/${botId}/queue/${itemId}/send`, {
        method: 'POST'
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to send queued message')
      }
      return (await res.json()) as BotState
    },
    [apiFetch]
  )

  const replyOrchestrationMessage = useCallback(
    async (replyToId: string, body: string, fromBotId?: string) => {
      const res = await apiFetch('/api/orchestration/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reply_to_id: replyToId,
          from_bot_id: fromBotId ?? null,
          body
        })
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to reply to orchestration message')
      }
      return (await res.json()) as Record<string, unknown>
    },
    [apiFetch]
  )

  const fetchOlderSteps = useCallback(
    async (botId: string, limit = 60): Promise<boolean> => {
      const inflight = loadingStepsPromiseRef.current.get(botId)
      if (inflight) {
        return inflight
      }
      const currentBot = botsRef.current.find((b) => b.id === botId)
      if (!currentBot || !currentBot.steps_has_more) {
        return false
      }
      const beforeId = currentBot.steps[0]?.id
      const promise = (async () => {
        const path = beforeId
          ? `/api/bots/${encodeURIComponent(botId)}/steps?before=${encodeURIComponent(beforeId)}&limit=${limit}`
          : `/api/bots/${encodeURIComponent(botId)}/steps?limit=${limit}`
        const res = await apiFetch(path)
        if (!res.ok) return false
        const page = (await res.json()) as StepsPageResponse
        setBots((prev) =>
          prev.map((b) => {
            if (b.id !== botId) return b
            const existingIds = new Set(b.steps.map((s) => s.id))
            const freshOlder = page.steps.filter((s) => !existingIds.has(s.id))
            if (freshOlder.length === 0) {
              return {
                ...b,
                steps_total: Math.max(page.total, b.steps.length),
                steps_has_more: false
              }
            }
            const prevFirstId = b.steps[0]?.id
            const combined = [...freshOlder, ...b.steps]
            const merged = trimStepsToBudget(combined)
            const madeProgress = merged[0]?.id !== prevFirstId
            return {
              ...b,
              steps: merged,
              steps_total: Math.max(page.total, combined.length),
              steps_has_more: madeProgress && page.has_more
            }
          })
        )
        return true
      })()
      const trackedPromise = promise.finally(() => {
        if (loadingStepsPromiseRef.current.get(botId) === trackedPromise) {
          loadingStepsPromiseRef.current.delete(botId)
        }
      })
      loadingStepsPromiseRef.current.set(botId, trackedPromise)
      return trackedPromise
    },
    [apiFetch]
  )
  fetchOlderStepsRef.current = fetchOlderSteps

  const fetchBotStep = useCallback(
    async (botId: string, stepId: string): Promise<BotTimelineStep | null> => {
      const res = await apiFetch(
        `/api/bots/${encodeURIComponent(botId)}/steps/${encodeURIComponent(stepId)}`
      )
      if (!res.ok) return null
      return (await res.json()) as BotTimelineStep
    },
    [apiFetch]
  )

  const fetchNodes = useCallback(async (): Promise<DeviceNode[]> => {
    const res = await apiFetch('/api/nodes')
    if (!res.ok) return []
    const list = (await res.json()) as DeviceNode[]
    setNodes(list)
    return list
  }, [apiFetch])

  const readJsonSafe = useCallback(
    async (res: Response, fallbackMsg: string): Promise<Record<string, unknown>> => {
      const text = await res.text()
      if (!text.trim()) {
        if (!res.ok) {
          throw new Error(
            `${fallbackMsg} (HTTP ${res.status}${res.status === 404 ? ' — daemon may need rebuild/restart' : ''})`
          )
        }
        return {}
      }
      let data: unknown
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error(
          res.ok
            ? `${fallbackMsg} (invalid JSON response)`
            : `${fallbackMsg} (HTTP ${res.status})`
        )
      }
      if (!res.ok) {
        const errField =
          data && typeof data === 'object' && 'error' in data
            ? (data as { error?: unknown }).error
            : undefined
        throw new Error(
          typeof errField === 'string' && errField.trim()
            ? errField
            : `${fallbackMsg} (HTTP ${res.status})`
        )
      }
      return (data && typeof data === 'object'
        ? data
        : {}) as Record<string, unknown>
    },
    []
  )

  const fetchBotMemory = useCallback(
    async (botId: string): Promise<BotMemorySnapshot> => {
      const res = await apiFetch(`/api/bots/${encodeURIComponent(botId)}/memory`)
      const data = await readJsonSafe(res, 'Failed to load bot memory')
      return data as unknown as BotMemorySnapshot
    },
    [apiFetch, readJsonSafe]
  )

  const saveBotMemoryFile = useCallback(
    async (
      botId: string,
      path: string,
      content: string
    ): Promise<BotMemorySnapshot> => {
      const res = await apiFetch(
        `/api/bots/${encodeURIComponent(botId)}/memory/file`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, content })
        }
      )
      const data = await readJsonSafe(res, 'Failed to save memory file')
      return data as unknown as BotMemorySnapshot
    },
    [apiFetch, readJsonSafe]
  )

  const deleteBotMemoryFile = useCallback(
    async (botId: string, path: string): Promise<BotMemorySnapshot> => {
      const res = await apiFetch(
        `/api/bots/${encodeURIComponent(botId)}/memory/file?path=${encodeURIComponent(path)}`,
        { method: 'DELETE' }
      )
      const data = await readJsonSafe(res, 'Failed to delete memory file')
      return data as unknown as BotMemorySnapshot
    },
    [apiFetch, readJsonSafe]
  )

  const triggerBotMemoryTidy = useCallback(
    async (botId: string): Promise<TidyResponse> => {
      const res = await apiFetch(
        `/api/bots/${encodeURIComponent(botId)}/memory/tidy`,
        { method: 'POST' }
      )
      const data = await readJsonSafe(res, 'Failed to run Tidy-up')
      return data as unknown as TidyResponse
    },
    [apiFetch, readJsonSafe]
  )

  const fetchBotMemoryHistory = useCallback(
    async (botId: string, limit = 50): Promise<BotMemoryHistoryEntry[]> => {
      const res = await apiFetch(
        `/api/bots/${encodeURIComponent(botId)}/memory/history?limit=${limit}`
      )
      const data = await readJsonSafe(res, 'Failed to load memory history')
      return (data.history ?? []) as BotMemoryHistoryEntry[]
    },
    [apiFetch, readJsonSafe]
  )

  const undoBotMemory = useCallback(
    async (
      botId: string,
      historyId?: string
    ): Promise<BotMemorySnapshot> => {
      const res = await apiFetch(
        `/api/bots/${encodeURIComponent(botId)}/memory/undo`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(historyId ? { history_id: historyId } : {})
        }
      )
      const data = await readJsonSafe(res, 'Failed to undo memory change')
      return data as unknown as BotMemorySnapshot
    },
    [apiFetch, readJsonSafe]
  )

  const fetchAccountUsage = useCallback(async (): Promise<AccountUsageSnapshot> => {
    const res = await apiFetch('/api/usage')
    const data = await readJsonSafe(res, 'Failed to load CLI account usage')
    const snap = data as unknown as AccountUsageSnapshot
    setAccountUsage(snap)
    return snap
  }, [apiFetch, readJsonSafe])

  const refreshAccountUsage = useCallback(async (): Promise<AccountUsageSnapshot> => {
    const res = await apiFetch('/api/usage/refresh', { method: 'POST' })
    const data = await readJsonSafe(res, 'Failed to refresh CLI account usage')
    const snap = data as unknown as AccountUsageSnapshot
    setAccountUsage(snap)
    return snap
  }, [apiFetch, readJsonSafe])

  useEffect(() => {
    if (!connected) return
    void fetchAccountUsage().catch(() => {})
  }, [connected, fetchAccountUsage])

  const fetchBotDispatches = useCallback(
    async (botId: string, limit = 50): Promise<BotDispatchSummary[]> => {
      const res = await apiFetch(
        `/api/bots/${encodeURIComponent(botId)}/dispatches?limit=${limit}`
      )
      const data = await readJsonSafe(res, 'Failed to load dispatches')
      return (data.dispatches ?? []) as BotDispatchSummary[]
    },
    [apiFetch, readJsonSafe]
  )

  const sendDispatchFollowUp = useCallback(
    async (
      targetId: string,
      prompt: string,
      fromBotId?: string
    ): Promise<BotDispatchSummary> => {
      const res = await apiFetch(
        `/api/dispatches/${encodeURIComponent(targetId)}/send`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            ...(fromBotId ? { from_bot_id: fromBotId } : {})
          })
        }
      )
      const data = await readJsonSafe(res, 'Failed to reuse worker for follow-up')
      return data as unknown as BotDispatchSummary
    },
    [apiFetch, readJsonSafe]
  )

  const fetchJobs = useCallback(async (): Promise<JobsListResponse> => {
    const res = await apiFetch('/api/jobs')
    const data = await readJsonSafe(res, 'Failed to load jobs')
    return data as unknown as JobsListResponse
  }, [apiFetch, readJsonSafe])

  const createJob = useCallback(
    async (req: {
      title: string
      description?: string
      priority?: JobPriority
      labels?: string[]
    }): Promise<JobItem> => {
      const res = await apiFetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      const data = await readJsonSafe(res, 'Failed to create job')
      return data as unknown as JobItem
    },
    [apiFetch, readJsonSafe]
  )

  const updateJob = useCallback(
    async (
      id: string,
      req: {
        status?: JobStatus
        priority?: JobPriority
        title?: string
        description?: string
        labels?: string[]
      }
    ): Promise<JobItem> => {
      const res = await apiFetch(`/api/jobs/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      const data = await readJsonSafe(res, 'Failed to update job')
      return data as unknown as JobItem
    },
    [apiFetch, readJsonSafe]
  )

  const deleteJob = useCallback(
    async (id: string): Promise<void> => {
      const res = await apiFetch(`/api/jobs/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      })
      await readJsonSafe(res, 'Failed to delete job')
    },
    [apiFetch, readJsonSafe]
  )

  const dispatchJob = useCallback(
    async (
      job: JobItem,
      opts?: {
        parent_bot_id?: string | null
        target_bot_id?: string | null
        repo_path?: string | null
      }
    ): Promise<{ botId?: string; reused?: boolean }> => {
      const res = await apiFetch(
        `/api/jobs/${encodeURIComponent(job.id)}/dispatch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: job.title,
            description: job.description,
            parent_bot_id: opts?.parent_bot_id ?? null,
            target_bot_id: opts?.target_bot_id ?? null,
            repo_path: opts?.repo_path ?? null
          })
        }
      )
      const data = await readJsonSafe(res, 'Failed to dispatch job')
      const bot = data?.bot as { id?: string } | undefined
      const reusedBotId =
        typeof data?.reused_bot_id === 'string' ? data.reused_bot_id : undefined
      return {
        botId: reusedBotId ?? bot?.id,
        reused: Boolean(reusedBotId)
      }
    },
    [apiFetch, readJsonSafe]
  )

  const createJobSource = useCallback(
    async (req: {
      kind: string
      name: string
      enabled?: boolean
      config: Record<string, unknown>
    }): Promise<JobSourceConfig> => {
      const res = await apiFetch('/api/job-sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      const data = await readJsonSafe(res, 'Failed to connect job provider')
      return data as unknown as JobSourceConfig
    },
    [apiFetch, readJsonSafe]
  )

  const updateJobSource = useCallback(
    async (
      id: string,
      req: { enabled?: boolean; name?: string }
    ): Promise<JobSourceConfig> => {
      const res = await apiFetch(`/api/job-sources/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      const data = await readJsonSafe(res, 'Failed to update job provider')
      return data as unknown as JobSourceConfig
    },
    [apiFetch, readJsonSafe]
  )

  const deleteJobSource = useCallback(
    async (id: string): Promise<void> => {
      const res = await apiFetch(`/api/job-sources/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      })
      await readJsonSafe(res, 'Failed to delete job provider')
    },
    [apiFetch, readJsonSafe]
  )

  const listDirectories = useCallback(
    async (path?: string, nodeId?: string) => {
      const params = new URLSearchParams()
      if (path && path.trim()) params.set('path', path.trim())
      if (nodeId && nodeId.trim() && nodeId !== 'hub' && nodeId !== 'local') {
        params.set('node_id', nodeId.trim())
      }
      const qs = params.toString() ? `?${params.toString()}` : ''
      const res = await apiFetch(`/api/fs/dirs${qs}`)
      const data = await readJsonSafe(res, 'Failed to list directories')
      return data as unknown as import('../types/protocol').DirectoryListResponse
    },
    [apiFetch, readJsonSafe]
  )

  return {
    connected,
    snapshotLoaded,
    serverUrl: httpBase,
    customServerUrl,
    authToken,
    authRequired,
    authError,
    setConnectionConfig,
    bots,
    nodes,
    fetchNodes,
    terminalLogs,
    viewportFrames,
    memoryRevisions,
    accountUsage,
    fetchAccountUsage,
    refreshAccountUsage,
    fetchBotDispatches,
    sendDispatchFollowUp,
    fetchJobs,
    createJob,
    updateJob,
    deleteJob,
    dispatchJob,
    createJobSource,
    updateJobSource,
    deleteJobSource,
    fetchBotMemory,
    saveBotMemoryFile,
    deleteBotMemoryFile,
    triggerBotMemoryTidy,
    fetchBotMemoryHistory,
    undoBotMemory,
    createBot,
    sendMessage,
    fetchOlderSteps,
    fetchBotStep,
    subscribeBot,
    getBotById,
    markBotActive,
    steerBot,
    compactBot,
    prewarmBot,
    hibernateBot,
    clearQueue,
    updateQueuedPrompt,
    removeQueuedPrompt,
    sendQueuedPromptNow,
    replyOrchestrationMessage,
    uploadAttachment,
    rewindCheckpoint,
    sendTerminalInput,
    resizeTerminal,
    respondApproval,
    sendAnnotation,
    setPreviewUrl,
    browserInteract,
    stopBot,
    removeBot,
    updateBotModel,
    updateBotModelConfig,
    updateBotSandbox,
    updateBotCoordinatorMode,
    fetchBotBranches,
    checkoutBotBranch,
    fetchDiff,
    mergeBot,
    createPr,
    verifyBot,
    fetchFileTree,
    readFile,
    writeFile,
    deleteFile,
    renameFile,
    createDir,
    searchFiles,
    fetchVisualTrace,
    clearHighlights,
    sendDiffComment,
    fetchRoutines,
    createRoutine,
    updateRoutine,
    toggleRoutine,
    runRoutineNow,
    fetchRoutineRuns,
    deleteRoutine,
    fetchMcpServers,
    createMcpServer,
    updateMcpServer,
    toggleMcpServer,
    deleteMcpServer,
    fetchMcpJson,
    saveMcpJson,
    probeMcpServer,
    fetchSkills,
    createSkill,
    toggleSkill,
    deleteSkill,
    fetchDaemonSettings,
    updateDaemonSettings,
    fetchRuntimes,
    fetchWorkspaceInfo,
    fetchChannels: async () => {
      const res = await apiFetch('/api/channels')
      const data = await readJsonSafe(res, 'Failed to load channels')
      return Array.isArray(data?.channels) ? data.channels : []
    },
    createChannel: async (req: {
      kind: 'webhook' | 'wecom' | 'imessage'
      name: string
      enabled?: boolean
      config: Record<string, unknown>
    }) => {
      const res = await apiFetch('/api/channels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      const data = await readJsonSafe(res, 'Failed to create channel')
      return data as unknown as import('../types/protocol').ChannelConfig
    },
    updateChannel: async (
      id: string,
      req: { name?: string; enabled?: boolean; config?: Record<string, unknown> }
    ) => {
      const res = await apiFetch(`/api/channels/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      const data = await readJsonSafe(res, 'Failed to update channel')
      return data as unknown as import('../types/protocol').ChannelConfig
    },
    deleteChannel: async (id: string) => {
      const res = await apiFetch(`/api/channels/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(text || 'Failed to delete channel')
      }
    },
    fetchChannelBindings: async (id: string) => {
      const res = await apiFetch(`/api/channels/${encodeURIComponent(id)}/bindings`)
      const data = await readJsonSafe(res, 'Failed to load bindings')
      return Array.isArray(data?.bindings) ? data.bindings : []
    },
    deleteChannelBinding: async (id: string, chatId: string) => {
      const res = await apiFetch(
        `/api/channels/${encodeURIComponent(id)}/bindings/${encodeURIComponent(chatId)}`,
        { method: 'DELETE' }
      )
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(text || 'Failed to remove binding')
      }
    },
    lastCommandError,
    clearCommandError,
    listDirectories
  }
}
