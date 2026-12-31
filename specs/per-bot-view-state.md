# Spec: Per-Bot View State & Anchor Scroll Restoration

## 1. Goal & Background

When switching between Bots or restarting Flock, the user expects to return to the exact conversation position and sub-view state where they left off. Currently three issues break this:

1. **Bare pixel `scrollTop` vs. LRU step trimming**: `useDaemon.ts` trims non-recent Bots back to `DEFAULT_WINDOW_STEPS = 80` (`steps_has_more = true`). Restoring a saved pixel `scrollTop` onto a truncated 80-step DOM clamps the viewport near the latest messages and never re-applies once history loads.
2. **Shared virtual window state after removing `key={selectedBot.id}`**: In `ChatMessageStream.tsx`, `visibleCount`, `windowStartOffset`, and `initialStepIdsRef` are shared across Bot switches, leaking the previous Bot's slice and falsely animating historical steps as newly appended.
3. **Global sub-view & unpersisted selection**: `centerTab` and `rightPane` leak across Bots; `BotStage.tsx:630-640` injects tabs into `localStorage` on every `bot.id` switch; `selectedBotId` is not persisted across restarts.

## 2. Non-Goals & Constraints

- Do NOT re-introduce `<motion.div key={selectedBot.id}>` full remounting of `BotStage` (removed in `6994f0a` to fix Bot switching starvation under heavy streaming).
- Keep all storage operations fault-tolerant (`try/catch`) against quota errors or corrupted JSON.
- Keep `selectSession` urgent and fast.

## 3. Contract / Interface

### 3.1 Persisted View State (`apps/desktop/src/renderer/src/utils/botViewState.ts`)

- Key: `flock:bot_view_state:v1`
- Last selected Bot key: `flock:last_selected_bot_id`
- Schema:
  ```ts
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
  ```
- Limits: LRU max `50` entries, TTL `30` days. Deleting a Bot removes its entry.

### 3.2 `ChatMessageStream` Per-Bot Isolation

- Add optional props: `botId?: string`, `restoreInFlight?: boolean`, `initialWindowState?: BotChatWindowState`, `onWindowStateChange?: (next: BotChatWindowState) => void`.
- Track `initialStepIdsByBotRef: Record<string, Set<string>>` per `botId`.
- Track `windowByBotRef: Record<string, BotChatWindowState>` per `botId` and sync state immediately when `botId` changes.
- Pause top-sentinel `IntersectionObserver` expansion while `restoreInFlight` is true.

### 3.3 `BotStage` Save & Restore Protocol

- On scroll (throttled), capture the first visible `[data-step-id]` row inside `chatScrollRef` as `anchorStepId` + relative `anchorOffsetPx`, along with `scrollTop` and `scrollHeight`, and persist to `flock:bot_view_state:v1`.
- On Bot switch:
  1. Increment `restoreGenRef` to cancel any in-flight restore (handles rapid `A → B → C → A`).
  2. Set `restoreInFlightRef.current = true` (disables auto-scroll and IO expansion).
  3. Restore `centerTab`, `inspectorMaximized`, and `activeFileTabPath` for the target Bot.
  4. Use `useLayoutEffect` + up to 10 `rAF` retries to locate `[data-step-id="<anchorStepId>"]` and apply `el.scrollTop = anchorTop + anchorOffsetPx`.
  5. If the anchor step is missing and `bot.steps_has_more` is true, paginate older history up to a bounded cap; otherwise fall back to saved `scrollTop` (or bottom if none).
  6. Release `restoreInFlightRef`.
- Do NOT overwrite persisted `dynamicTabs` when `bot.id` changes; only auto-ensure a tab when the user changes `rightPane`.

### 3.4 `App.tsx` Persistence

- Initialize `selectedBotId` from `loadLastSelectedBotId()`; once `bots` loads, keep it if valid, otherwise fall back to `bots[0].id`.
- Persist `selectedBotId` via `saveLastSelectedBotId()` on change.
- Clean up view state entry via `removeBotViewState(botId)` on Bot deletion.

## 4. Edge Cases & Security

- Corrupted JSON or storage quota error → silently fall back to empty map.
- Deleted anchor step → fall back to saved `scrollTop` or latest message.
- Rapid switching (`A → B → C → A`) → generation token cancels stale retries.
- `StrictMode` double mount → all effects and refs are idempotent.

## 5. Acceptance Criteria & Verification

- [ ] Switching Bots restores per-Bot `centerTab`, virtual message window, and scroll position via `anchorStepId` + offset.
- [ ] Historical steps of the newly selected Bot do NOT falsely trigger new-message entry animations.
- [ ] Switching Bots does NOT overwrite `flock:inspector_tabs_v1` with an unrelated Bot's `rightPane`.
- [ ] `lastSelectedBotId` survives page/app reload when the Bot still exists.
- [ ] Unit tests cover LRU eviction, TTL expiration, corruption safety, and roundtrip persistence.
- [ ] `pnpm --filter @flock/desktop typecheck && pnpm --filter @flock/desktop test:unit && pnpm --filter @flock/desktop build && pnpm --filter @flock/desktop build:web` passes.
