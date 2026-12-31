# Spec: UI Responsiveness & Send Resilience

## 1. Goal & Background

Under heavy Hub activity (240+ Bots, 16 concurrent coding Bots, 135–376 steps/min), two independent issues combine into a perceived UI freeze and lost messages:

1. **Silent send failures**:
   - `useDaemon.ts` `send()` drops outbound WebSocket commands silently when `readyState !== WebSocket.OPEN`.
   - `BotStage.tsx` clears the composer input immediately without checking send success.
   - `main.rs` logs `dispatch_command` errors only via `warn!("Command error: {err}")` without sending an error event back to the client.
2. **Renderer main-thread saturation**:
   - `useDaemon.ts` flushes `bot_updated` batches on every single `requestAnimationFrame` (~60Hz) instead of coalescing bursts over a 100ms window, starving user input events.
   - `main.rs` `handle_socket` forwards every `BotUpdated` immediately instead of keeping the WS snapshot and updates lightweight for unselected Bots.
3. **Observability & daemon lifecycle**:
   - No renderer main-thread watchdog exists to surface a stalled UI banner with a one-click reload.
   - `apps/desktop/src/main/index.ts` `ensureRustDaemon()` can skip spawning when the local port already responds or after checking health cleanly.

## 2. Non-Goals & Constraints

- Do NOT kill or interrupt active daemon workers; all changes are source-level and verified via tests/builds.
- Keep `selectSession` urgent (do **not** re-wrap Bot selection in `startTransition`, which previously caused Bot switching to be starved under heavy streaming).
- Keep full backward compatibility with existing WebSocket clients and REST API consumers.

## 3. Contract / Interface

### 3.1 Daemon Protocol (`crates/flock-daemon/src/protocol.rs` & `main.rs`)

- Add `ServerEvent::CommandError { command: String, error: String }` (`type: "command_error"`).
- In `handle_socket`, when `dispatch_command` returns `Err(err)`, send `ServerEvent::CommandError { command, error }` back over the same WebSocket connection (using an `mpsc::UnboundedSender<ServerEvent>` shared with `send_task`).
- Mirror `ServerEvent::CommandError` in `apps/desktop/src/renderer/src/types/protocol.ts`.

### 3.2 Frontend Send Resilience (`useDaemon.ts`, `BotStage.tsx`, `App.tsx`)

- `send(payload: unknown): boolean`:
  - Returns `true` if sent immediately over an open WebSocket.
  - Returns `false` if WebSocket is not `OPEN`.
  - When a `send_message` payload cannot be sent immediately, enqueue it into a bounded pending queue (deduplicated by `client_msg_id`), trigger an immediate visible error/status notice (`lastCommandError`), and automatically flush the queue on `ws.onopen`.
- `sendMessage(...)`:
  - Returns `boolean` (`true` = dispatched over open WS, `false` = queued offline pending reconnect).
  - In `BotStage.tsx`, only clear the composer input immediately when `onSendMessage(...)` returns `true`; when `false`, show a toast (`连接断开，消息已暂存，重连后将自动发送`) and keep the draft safe.
- Handle `msg.type === 'command_error'` in `useDaemon.ts` by exposing `lastCommandError` (`{ id: number; command: string; error: string } | null`) and `clearCommandError()`, rendered as a dismissible toast banner in `App.tsx`.

### 3.3 Rendering Load Reduction (`useDaemon.ts`)

- Coalesce `bot_updated` batches on a **100ms timer** (`BOT_UPDATE_FLUSH_MS = 100`) instead of every `requestAnimationFrame` (60Hz → max 10Hz), keeping `startTransition` around the background `setBots` update while keeping user clicks (`selectSession`) urgent!
- Also keep `BotUpdated` batch merging structural-sharing safe (`prev` returned unchanged when nothing changed).
- Cap per-flush batch processing cleanly and avoid unnecessary array allocations when incoming updates are identical.

### 3.4 Watchdog & Daemon Spawn Guard

- **Renderer Watchdog (`App.tsx`)**:
  - Lightweight 1s `setInterval` heartbeat comparing wall-clock drift (`Date.now() - lastTick`). If the main thread stalls for `>= 3000ms`, surface a slim non-blocking banner (`UI 响应缓慢或曾卡顿 · 重载`) with a reload button and dismiss button.
- **Desktop Daemon Guard (`apps/desktop/src/main/index.ts`)**:
  - Before spawning a local daemon in `ensureRustDaemon`, check `isDaemonHealthy()` when `desiredKey === 'local'` even on `forceRestart === false`, avoiding duplicate spawns when a daemon is already bound to `DAEMON_PORT`.

## 4. Edge Cases & Security

- Pending offline queue is capped (e.g. max 50 messages) to prevent unbounded memory growth.
- `CommandError` messages are plain text strings rendered safely as React text (no HTML injection).
- `send_task` in `main.rs` serializes broadcast events and direct `CommandError` replies through a single sender loop, preventing concurrent WS write errors.

## 5. Acceptance Criteria & Verification

- [ ] `dispatch_command` errors emit `ServerEvent::CommandError` directly to the issuing WS client.
- [ ] Calling `send()` while WS is closed returns `false`, queues `send_message` with `client_msg_id`, notifies UI, and flushes on reconnect.
- [ ] `BotStage` shows a toast and does not silently lose the message when offline.
- [ ] `bot_updated` batches are throttled to 100ms instead of every rAF frame.
- [ ] Watchdog surfaces a reload banner after a >=3s main-thread stall.
- [ ] `cargo test --manifest-path crates/flock-daemon/Cargo.toml` passes.
- [ ] `cargo clippy --manifest-path crates/flock-daemon/Cargo.toml --all-targets -- -D warnings` passes.
- [ ] `pnpm --filter @flock/desktop typecheck && pnpm --filter @flock/desktop test:unit && pnpm --filter @flock/desktop build && pnpm --filter @flock/desktop build:web` passes.
