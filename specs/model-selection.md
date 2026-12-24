# Spec: Agent Model Selection

## 1. Goal
Allow users to choose and customize the AI model for each Bot, Scheduled Automation, and global default, passing the selected model cleanly to the underlying Agent CLI (`--model <id>`).

## 2. Backend Design (`crates/flock-daemon`)
1. **Runtime Model Catalog** (`runtimes.rs`):
   - Extend `RuntimeInfo` with `models: Vec<String>` containing curated, up-to-date models for each Agent CLI (`Antigravity`, `CodeBuddy`, `Cursor CLI`, `Claude Code`, `Codex`, `Gemini CLI`, `OpenCode`, `Aider`; empty for `Shell`).
2. **Protocol & Persistence** (`protocol.rs`, `storage.rs`):
   - Add optional `model: Option<String>` to `BotState`, `CreateBotRequest`, `Routine`, `CreateRoutineRequest`, and `UpdateRoutineRequest`.
   - Add idempotent SQLite migrations (`ALTER TABLE bots ADD COLUMN model TEXT`, `ALTER TABLE routines ADD COLUMN model TEXT`).
3. **CLI Execution** (`bot_manager.rs`, `scheduler.rs`):
   - Update `resolve_runtime_command` to append `--model <model>` when a non-empty `model` is configured (and `runtime` is not `Shell`/`Simulated` and no custom command override already specifies `--model`).
   - Expose `PATCH /api/bots/{id}/model` so users can switch a Bot's model from the chat workspace; when changed, update persisted `state.model` and reset any idle PTY handle so the next prompt launches with the new `--model`.
   - Pass `routine.model` when `RoutineScheduler` dispatches a scheduled Bot.

## 3. Frontend UI (`apps/desktop`)
1. **`NewBotModal.tsx`**: Pair **Agent Runtime** with a **Model** selector (`Default (CLI Auto)` + runtime-specific model presets + `Custom model ID…` input).
2. **`BotStage.tsx`**: Show an inline **Model** selector in the composer bar (next to Folder & Git Branch) so users can inspect or switch models mid-conversation.
3. **`RoutinesDrawer.tsx`**: Include **Model** selection in the Automation editor and show the model badge in the list/inspector.
4. **`SettingsPage.tsx` (`Agents & Defaults`)**: Allow configuring a global `defaultModel` (with presets for the selected default runtime or custom input).
5. **`BotSidebar.tsx`**: Display the selected model subtly alongside the runtime label when set.

## 4. Acceptance Criteria
- Creating a Bot with a selected or custom model persists `model` and launches the CLI with `--model <id>`.
- Switching models in `BotStage` updates the Bot via `PATCH /api/bots/{id}/model`.
- Creating/editing an Automation with a model persists and forwards it to dispatched Bots.
- `cargo test`, `pnpm --filter @flock/desktop typecheck`, `build`, and `build:web` all pass.
