export interface BotChatWindowState {
  visibleCount: number
  windowStartOffset: number
}

export interface BotViewState {
  anchorStepId: string | null
  anchorOffsetPx: number
  scrollTop: number
  scrollHeight: number
  centerTab: 'chat' | 'terminal'
  rightPane: string
  activeFileTabPath: string | null
  inspectorMaximized: boolean
  chatWindow: BotChatWindowState
  updatedAt: number
}

export const BOT_VIEW_STATE_STORAGE_KEY = 'flock:bot_view_state:v1'
export const LAST_SELECTED_BOT_ID_KEY = 'flock:last_selected_bot_id'
export const MAX_SAVED_BOT_VIEWS = 50
export const BOT_VIEW_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
export const DEFAULT_CHAT_WINDOW: BotChatWindowState = {
  visibleCount: 80,
  windowStartOffset: 0
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    return window.localStorage
  } catch {
    return null
  }
}

export function sanitizeBotViewState(raw: unknown, now = Date.now()): BotViewState | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : now
  if (now - updatedAt > BOT_VIEW_TTL_MS) return null
  const cw = obj.chatWindow && typeof obj.chatWindow === 'object' ? (obj.chatWindow as Record<string, unknown>) : null
  const visibleCount =
    cw && typeof cw.visibleCount === 'number' && Number.isFinite(cw.visibleCount)
      ? Math.max(20, Math.min(2000, Math.round(cw.visibleCount)))
      : DEFAULT_CHAT_WINDOW.visibleCount
  const windowStartOffset =
    cw && typeof cw.windowStartOffset === 'number' && Number.isFinite(cw.windowStartOffset)
      ? Math.max(0, Math.round(cw.windowStartOffset))
      : DEFAULT_CHAT_WINDOW.windowStartOffset

  return {
    anchorStepId: typeof obj.anchorStepId === 'string' && obj.anchorStepId ? obj.anchorStepId : null,
    anchorOffsetPx:
      typeof obj.anchorOffsetPx === 'number' && Number.isFinite(obj.anchorOffsetPx)
        ? obj.anchorOffsetPx
        : 0,
    scrollTop:
      typeof obj.scrollTop === 'number' && Number.isFinite(obj.scrollTop)
        ? Math.max(0, obj.scrollTop)
        : 0,
    scrollHeight:
      typeof obj.scrollHeight === 'number' && Number.isFinite(obj.scrollHeight)
        ? Math.max(0, obj.scrollHeight)
        : 0,
    centerTab: obj.centerTab === 'terminal' ? 'terminal' : 'chat',
    rightPane: typeof obj.rightPane === 'string' && obj.rightPane ? obj.rightPane : 'hidden',
    activeFileTabPath:
      typeof obj.activeFileTabPath === 'string' && obj.activeFileTabPath
        ? obj.activeFileTabPath
        : null,
    inspectorMaximized: Boolean(obj.inspectorMaximized),
    chatWindow: { visibleCount, windowStartOffset },
    updatedAt
  }
}

export function pruneBotViewStateMap(
  map: Record<string, BotViewState>,
  now = Date.now(),
  maxEntries = MAX_SAVED_BOT_VIEWS
): Record<string, BotViewState> {
  const entries = Object.entries(map)
    .filter(([, v]) => now - v.updatedAt <= BOT_VIEW_TTL_MS)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, maxEntries)
  return Object.fromEntries(entries)
}

export function loadBotViewStateMap(now = Date.now()): Record<string, BotViewState> {
  const storage = getStorage()
  if (!storage) return {}
  try {
    const raw = storage.getItem(BOT_VIEW_STATE_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, BotViewState> = {}
    for (const [botId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!botId) continue
      const clean = sanitizeBotViewState(value, now)
      if (clean) out[botId] = clean
    }
    return pruneBotViewStateMap(out, now)
  } catch {
    return {}
  }
}

export function saveBotViewStateMap(map: Record<string, BotViewState>, now = Date.now()): void {
  const storage = getStorage()
  if (!storage) return
  try {
    const pruned = pruneBotViewStateMap(map, now)
    storage.setItem(BOT_VIEW_STATE_STORAGE_KEY, JSON.stringify(pruned))
  } catch {
    // Ignore storage quota errors
  }
}

export function removeBotViewState(botId: string, now = Date.now()): void {
  if (!botId) return
  const map = loadBotViewStateMap(now)
  if (!(botId in map)) return
  delete map[botId]
  saveBotViewStateMap(map, now)
}

export function loadLastSelectedBotId(): string | null {
  const storage = getStorage()
  if (!storage) return null
  try {
    const val = storage.getItem(LAST_SELECTED_BOT_ID_KEY)
    return val && val.trim() ? val.trim() : null
  } catch {
    return null
  }
}

export function saveLastSelectedBotId(botId: string | null): void {
  const storage = getStorage()
  if (!storage) return
  try {
    if (botId && botId.trim()) {
      storage.setItem(LAST_SELECTED_BOT_ID_KEY, botId.trim())
    } else {
      storage.removeItem(LAST_SELECTED_BOT_ID_KEY)
    }
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Finds the first visible `[data-step-id]` row inside `container` and returns its
 * offset relative to the container's viewport top so scroll restoration survives
 * dynamic heights and history pagination.
 */
export function findAnchorStepInContainer(
  container: HTMLElement
): { stepId: string; offsetPx: number } | null {
  const cRect = container.getBoundingClientRect()
  const rows = container.querySelectorAll<HTMLElement>('[data-step-id]')
  let best: { stepId: string; offsetPx: number } | null = null
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const stepId = row.dataset.stepId
    if (!stepId) continue
    const r = row.getBoundingClientRect()
    if (r.bottom >= cRect.top + 4) {
      best = { stepId, offsetPx: cRect.top - r.top }
      break
    }
  }
  return best
}
