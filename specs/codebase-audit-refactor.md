# Spec: Codebase Audit & Structural Refactoring

## 1. Audit Summary
Review of `apps/desktop` and `crates/flock-daemon` after rapid feature iterations identified four categories of accumulated degradation:

1. **Orphaned Dead Components (~109 KB)**:
   - `BotWall.tsx`, `CommandBar.tsx`, `ExtensionsDrawer.tsx`, `FocusView.tsx`, and `NewBotStage.tsx` are no longer imported anywhere.
   - `CommandPalette.tsx` and `App.tsx` still pass an unused `onGoToWall` prop.
2. **Duplicated Runtime Metadata**:
   - `FALLBACK_RUNTIMES` is duplicated across `SettingsPage.tsx`, `NewBotModal.tsx`, and `RoutinesDrawer.tsx`.
3. **UI/UX Regressions & Theme Drift**:
   - `BotStage.tsx` renders an empty Objective card with a legacy blue border (`border-blue-100/90`) when a Bot is newly created in `Idle` state (`goal === ""`).
   - Global Theme / Settings / HUD buttons are duplicated in both the top titlebar (`App.tsx`) and `BotSidebar.tsx` footer.
   - Top titlebar Settings toggle does not dismiss `NewBotModal` or `RoutinesDrawer` or reset `settingsTab`.
   - Residual `slate-*` / `zinc-*` / `blue-*` classes in `SettingsPage.tsx`, `BotStage.tsx`, and `BotSidebar.tsx` diverge from Geist Light (`#FFFFFF`/`#FAFAFA`/`neutral-*`) + Stealth Dark (`#09090B`/`#0F0F12`).
4. **Rust Clippy Warnings (12 warnings)**:
   - Unnecessary `sort_by`, `&PathBuf` instead of `&Path`, complex tuple/map types in `cdp.rs` and `runtimes.rs`, derivable `Default` impls and large enum variant in `protocol.rs`, single-char `push_str` in `scheduler.rs`, manual char match in `extensions.rs`.

## 2. Refactoring Plan
1. Delete the 5 orphaned components and remove unused `onGoToWall` prop.
2. Consolidate `FALLBACK_RUNTIMES` + `getModelsForRuntime` into `apps/desktop/src/renderer/src/utils/models.ts`.
3. Fix `BotStage.tsx` empty-goal state (clean minimal ready state when `goal` is empty, monochrome Objective card when populated).
4. Deduplicate global controls: keep Theme / Settings / HUD in the unified top titlebar, keep `BotSidebar` footer clean (`Automations` + live daemon status).
5. Ensure modal mutual exclusion in `App.tsx` when opening Settings, New Bot, or Automations.
6. Normalize residual `slate-*`/`zinc-*`/`blue-*` classes in active core views to Geist Light / Stealth Dark `neutral-*`.
7. Resolve all 12 `cargo clippy --all-targets` warnings cleanly.

## 3. Acceptance Criteria
- `cargo clippy --manifest-path crates/flock-daemon/Cargo.toml --all-targets` passes with **0 warnings**.
- `cargo test --manifest-path crates/flock-daemon/Cargo.toml` passes all **27/27** tests.
- `pnpm --filter @flock/desktop typecheck && build && build:web` passes with **0 errors**.
