import { beforeEach, describe, expect, it } from 'vitest'
import {
  BOT_VIEW_STATE_STORAGE_KEY,
  BOT_VIEW_TTL_MS,
  MAX_SAVED_BOT_VIEWS,
  loadBotViewStateMap,
  loadLastSelectedBotId,
  pruneBotViewStateMap,
  removeBotViewState,
  sanitizeBotViewState,
  saveBotViewStateMap,
  saveLastSelectedBotId,
  type BotViewState
} from './botViewState'

function makeView(updatedAt: number, overrides: Partial<BotViewState> = {}): BotViewState {
  return {
    anchorStepId: 'step-1',
    anchorOffsetPx: -12,
    scrollTop: 420,
    scrollHeight: 1800,
    centerTab: 'chat',
    rightPane: 'hidden',
    activeFileTabPath: null,
    inspectorMaximized: false,
    chatWindow: { visibleCount: 80, windowStartOffset: 0 },
    updatedAt,
    ...overrides
  }
}

describe('botViewState persistence', () => {
  const storageMap = new Map<string, string>()

  beforeEach(() => {
    storageMap.clear()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => storageMap.get(k) ?? null,
          setItem: (k: string, v: string) => {
            storageMap.set(k, v)
          },
          removeItem: (k: string) => {
            storageMap.delete(k)
          }
        }
      }
    })
  })

  it('roundtrips valid bot view state and lastSelectedBotId', () => {
    const now = 1_700_000_000_000
    saveBotViewStateMap(
      {
        'bot-a': makeView(now, { anchorStepId: 'step-42', centerTab: 'terminal' })
      },
      now
    )
    const loaded = loadBotViewStateMap(now)
    expect(loaded['bot-a']?.anchorStepId).toBe('step-42')
    expect(loaded['bot-a']?.centerTab).toBe('terminal')

    saveLastSelectedBotId('bot-a')
    expect(loadLastSelectedBotId()).toBe('bot-a')
    removeBotViewState('bot-a', now)
    expect(loadBotViewStateMap(now)['bot-a']).toBeUndefined()
  })

  it('prunes expired TTL entries and enforces LRU cap of 50', () => {
    const now = 1_700_000_000_000
    const raw: Record<string, BotViewState> = {}
    for (let i = 0; i < MAX_SAVED_BOT_VIEWS + 10; i++) {
      raw[`bot-${i}`] = makeView(now - i * 1000)
    }
    raw['expired'] = makeView(now - BOT_VIEW_TTL_MS - 1000)

    const pruned = pruneBotViewStateMap(raw, now)
    expect(Object.keys(pruned).length).toBe(MAX_SAVED_BOT_VIEWS)
    expect(pruned['expired']).toBeUndefined()
    expect(pruned['bot-0']).toBeDefined()
    expect(pruned[`bot-${MAX_SAVED_BOT_VIEWS + 5}`]).toBeUndefined()
  })

  it('handles corrupted JSON and invalid fields gracefully', () => {
    storageMap.set(BOT_VIEW_STATE_STORAGE_KEY, '{not-json')
    expect(loadBotViewStateMap()).toEqual({})

    expect(sanitizeBotViewState(null)).toBeNull()
    const clean = sanitizeBotViewState({
      anchorStepId: '',
      scrollTop: -50,
      chatWindow: { visibleCount: 99999, windowStartOffset: -5 },
      updatedAt: Date.now()
    })
    expect(clean?.anchorStepId).toBeNull()
    expect(clean?.scrollTop).toBe(0)
    expect(clean?.chatWindow.visibleCount).toBe(2000)
    expect(clean?.chatWindow.windowStartOffset).toBe(0)
  })
})
