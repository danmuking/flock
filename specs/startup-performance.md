# Startup Performance Optimization Spec

> Status: Implemented
> Scope: Splash Screen Pre-rendering + 100x Cold-Start Historical Bot Loading

## 1. Problem Statement

Two startup bottlenecks degraded perceived and actual launch speed:

1. **Live CPU-bound Splash Animation (`FlockSplash.tsx`)**: On every cold launch, the splash screen ran a 60fps Canvas 2D Boids simulation (64 agents, quadratic neighbor forces, glow blurs, bridge threads, and Bezier ribbon compositing) on the main thread right when Electron, React, and WebSocket hydration were competing for CPU.
2. **Slow Cold-Start Historical Bot Loading**:
   - **Electron Main Process (`apps/desktop/src/main/index.ts`)**: `await ensureRustDaemon()` blocked `createWindow()` and polled `/api/health` every `200ms`.
   - **Rust Daemon Startup (`storage.rs`, `bot_manager/mod.rs`)**: `Storage::load_all_bots()` executed $3N + 1$ SQLite queries and loaded every historical `bot_steps` row (including large `attachments_json` base64 blobs) into RAM before `TcpListener::bind()`. Combined with per-bot `latest_dispatch_id_for_worker`, boot executed $4N + 2$ SQL queries.
   - **WebSocket Snapshot (`main.rs`, `bot_manager/mod.rs`)**: On WS connect, the daemon serialized a `snapshot` containing up to 80 hydrated steps for *every* historical bot (producing multi-megabyte JSON payloads for users with many bots).
   - **Frontend Connection & Hydration (`useDaemon.ts`, `BotStage.tsx`)**:
     - Fixed `2500ms` WS reconnect backoff meant a single early connection refusal during daemon boot stalled UI hydration for 2.5 seconds.
     - No local metadata cache meant the sidebar stayed empty until WS snapshot completed.
     - `BotStage.tsx` auto-fetched up to 5 sequential pages (`MAX_AUTO_LOAD_PAGES = 5`) on bot open/switch, and `fetchOlderSteps` returned `false` when `bot.steps.length === 0`.

## 2. Design & Architecture

### 2.1 Pre-rendered Startup Splash Animation

- **Asset Generation Script**: `scripts/prerender-splash.py` renders the exact Flock brand F Bezier geometry, 64-agent Boids convergence, bridge threads, luminous F ribbon, and radial ambient bloom at `512×512` (60fps, 2.2s = 132 frames) into H.264 MP4 (`yuv420p`, `-movflags +faststart`, `-crf 20`) for both themes:
  - `apps/desktop/src/renderer/public/splash-dark.mp4` (`#060608` Stealth Dark)
  - `apps/desktop/src/renderer/public/splash-light.mp4` (`#F8F8FA` Geist Monochrome Light)
- **Player Component (`FlockSplash.tsx`)**:
  - Replaces the live Canvas 2D Boids loop with a hardware-decoded `<video autoPlay muted playsInline preload="auto">` centered on the matching theme background.
  - Resolves video URLs relative to `import.meta.env.BASE_URL` (`./splash-dark.mp4` / `./splash-light.mp4` fallback) so both Electron `file://` and Web UI subpath hosting work.
  - Preserves `"Flock"` wordmark reveal at `1240ms`, exit at `2150ms` + `420ms` CSS fade/scale transition, click/Esc immediate skip, `prefers-reduced-motion`, and `sessionStorage` once-per-session behavior.
  - Graceful `onError` fallback renders the static Flock icon + wordmark if video decoding fails.

### 2.2 O(1) Daemon Cold Start & Lazy Step Loading

- **`Storage::load_all_bots_summary()` (`crates/flock-daemon/src/storage.rs`)**:
  - Replaces the $3N + 1$ boot query loop with **4 constant SQL queries** ($O(1)$ query count regardless of bot count $N$):
    1. `SELECT ... FROM bots ORDER BY created_at DESC`
    2. `SELECT bot_id, COUNT(*) FROM bot_steps GROUP BY bot_id` (populates `steps_total` and `steps_has_more = count > 0`, leaving `steps: Vec::new()`)
    3. `SELECT ... FROM bot_checkpoints ORDER BY created_at ASC` (grouped in memory)
    4. `SELECT ... FROM bot_annotations ORDER BY created_at ASC` (grouped in memory)
  - **`Storage::load_latest_dispatch_ids()`**: 1 bulk SQL query (`SELECT worker_bot_id, id FROM bot_dispatches ORDER BY created_at DESC, rowid DESC`), replacing $N$ per-bot queries. Total daemon boot SQL queries drop from **$4N + 2$** to **5 constant queries**, with **0 `bot_steps` rows read** before TCP bind.
  - **`Storage::load_bot_steps_page(bot_id, before_step_id, limit)`**: Indexed SQLite keyset pagination using `(timestamp, rowid)` via `idx_bot_steps_bot_ts`. Returns `StepsPageResponse` (`steps`, `total`, `has_more`) with wire-safe `hydrate_step_for_wire` attachment stripping in `<1ms`.
- **`BotManager` Lazy Hydration (`crates/flock-daemon/src/bot_manager/mod.rs`)**:
  - `LiveBotEntry` tracks `steps_loaded: bool` (`false` for bots restored via summary, `true` for newly created bots or after explicit full hydration).
  - `ensure_bot_steps_loaded(bot_id)` lazily loads full steps from SQLite only for mutations requiring complete history (`rewind_to_checkpoint`, `compact_bot`).
  - `push_step_to_entry(entry, step)` keeps `steps_total` and `steps_has_more` accurate whenever live steps are appended to an unloaded bot.
  - `list_bot_steps` serves directly from memory when `steps_loaded == true`, otherwise delegates directly to `storage.load_bot_steps_page(...)`.
  - `get_bot_step` checks in-memory steps first and falls back to `storage.get_step(bot_id, step_id)`.
  - `list_bots_for_snapshot(active_bot_id, limit)` returns all bots sorted by `created_at DESC` with `steps: []` (metadata-only), hydrating the latest `limit` (80) steps **only** for the single active bot (`active_bot_id` if present, else the most recent bot).
- **`steps_window.rs`**:
  - `window_bot_state` preserves `bot.steps_total` and `bot.steps_has_more` when `entry.state.steps` is partial/empty, and supports `limit == 0` for metadata-only serialization.

### 2.3 Active-Bot WebSocket Snapshot & Parallel Electron Boot

- **WebSocket Endpoint (`crates/flock-daemon/src/main.rs`)**:
  - `GET /ws?active_bot_id=<id>` accepts optional `active_bot_id` query parameter and calls `manager.list_bots_for_snapshot(active_bot_id.as_deref(), DEFAULT_STEPS_WINDOW_LIMIT)`.
- **Electron Main Process (`apps/desktop/src/main/index.ts`)**:
  - Launches `void ensureRustDaemon()` in parallel without blocking `createWindow()`, so the window and pre-rendered splash open at `t=0ms`.
  - Tightens daemon health polling to `25ms` intervals (up to 160 attempts = 4s) with a `300ms` per-probe timeout.
- **Frontend (`serverUrl.ts`, `useDaemon.ts`, `BotStage.tsx`)**:
  - `toWebSocketUrl(httpBase, token, activeBotId?)` passes `active_bot_id` on WS handshake (sourced from `flock:last_selected_bot_id`).
  - `useDaemon.ts` hydrates initial sidebar metadata from `localStorage` (`flock:bots_cache_v1`, stripped of steps/checkpoints/annotations, capped at 200 bots) at `t=0ms` while keeping `snapshotLoaded = false` until the live WS snapshot arrives.
  - Replaces fixed `2500ms` reconnect delay with exponential backoff `[50, 100, 200, 400, 800, 1500, 2500]` ms (reset on open) and avoids blocking local `127.0.0.1`/`localhost` WS connect behind a synchronous `/api/health` round-trip.
  - `fetchOlderSteps(botId, limit)` supports initial hydration when `bot.steps.length === 0 && bot.steps_has_more` (omitting `before_step_id`), and `markBotActive(botId)` immediately triggers initial hydration on bot switch.
  - `mergeWindowedBotUpdate` preserves already-hydrated client steps if a metadata-only update (`steps: []`, `steps_has_more: true`) arrives.
  - `BotStage.tsx` only auto-loads the initial page when `bot.steps.length === 0 && bot.steps_has_more` (instead of eagerly fetching 5 pages on open), and shows a lightweight loading state instead of the empty-bot placeholder while hydrating.

## 3. Verification Plan

- Rust unit tests: `cargo test --manifest-path crates/flock-daemon/Cargo.toml`
  - Verify `load_all_bots_summary` returns exact `steps_total`, `steps_has_more`, checkpoints, and annotations with empty `steps`.
  - Verify `load_bot_steps_page` keyset pagination (`before_step_id = None` and `Some(...)`) matches chronological order and `has_more`.
  - Verify `load_latest_dispatch_ids` returns latest dispatch per worker bot.
- Frontend checks:
  - `pnpm --filter @flock/desktop typecheck`
  - `pnpm --filter @flock/desktop test:unit`
  - `pnpm --filter @flock/desktop build`
  - `pnpm --filter @flock/desktop build:web`
- Splash assets:
  - Verify `splash-dark.mp4` and `splash-light.mp4` exist, are valid H.264 `yuv420p` with `faststart`, and stay lightweight (`< 300 KB` each).
