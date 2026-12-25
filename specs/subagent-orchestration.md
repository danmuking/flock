# Spec: Sub-Agent Spawning (CLI/Model) & Automatic Result Handoff

## 1. Goal
Complete Flock's Lead/Worker sub-agent orchestration so that:
1. Main (Lead) Agents can spawn sub-agents specifying **any supported Agent CLI (`runtime`) and AI `model`** via both MCP (`flock_spawn_bot`) and CLI (`flock-daemon spawn`).
2. Every spawned sub-agent is rendered as a **collapsible Task node nested in a tree underneath its parent Bot** in `BotSidebar` (not as a peer Bot), while still supporting click-to-inspect in `BotStage` with a `Parent Bot > Task` breadcrumb and a `Delegated Tasks` tree card inside the parent Bot's stage.
3. When a sub-agent reaches `BotStatus::Done`, Flock **automatically sends its completion report (summary, branch, diff stats, and latest output) back to its `parent_bot_id`** — both in the Lead Bot's timeline and directly into its live PTY stdin.

## 2. Contract Changes
- **MCP `flock_spawn_bot` (`crates/flock-daemon/src/mcp.rs`)**:
  - `runtime` enum: `["antigravity", "codebuddy", "cursor_cli", "claude_code", "codex", "gemini_cli", "open_code", "aider", "shell", "simulated"]`.
  - `model`: optional string passed via `--model <id>`.
- **CLI `flock-daemon spawn` (`crates/flock-daemon/src/main.rs`)**:
  - Support `--runtime <rt>`, `--model <model>`, `--repo <path>` alongside `--name`, `--parent`, `--after`.
- **Automatic Parent Notification (`crates/flock-daemon/src/bot_manager.rs`)**:
  - Track `notified_parent: bool` on `LiveBotEntry` (reset when a new user message resumes the worker).
  - On `BotStatus::Done`, refresh diff stats and automatically call `message_bot(Some(worker_id), parent_id, report)`.
- **UI (`BotSidebar.tsx`, `BotStage.tsx`, `TaskPanel.tsx`, `App.tsx`)**:
  - `BotSidebar`: Render root Bots at top level (with overall `done/total` task count badge). **Only delegated tasks that the user has clicked into (`openedTaskIds`, persisted in `localStorage`)** are rendered in the nested collapsible tree underneath their parent Bot, each displaying its live `TaskStatusIcon` + explicit running status badge (`Thinking`, `Coding`, `Inspecting`, `Queued`, `Waiting`, `Done`, `Error`) and a hover `×` to hide it from the sidebar without deleting the task.
  - `TaskPanel` (`PinnedTasksBar` + `TasksInspectorPane`):
    - **Pinned Tasks Bar** anchored directly above the Chat Composer (Cursor-style), staying visible during long conversations with live running/completed/waiting counts, lifecycle icons, inline Approve/Deny/Stop actions, and click-to-inspect.
    - **Side-by-side `Tasks` Inspector Pane** (`Tasks | Preview | Code`) allowing users to monitor all delegated tasks, manually dispatch new sub-tasks (choosing CLI + Model), view live task steps, approve/stop, or reply inline without leaving the parent Bot's conversation — plus a `Full View` jump button.
  - `BotStage`: Show clickable `Parent Bot > [Task] Name` breadcrumb when inspecting a delegated Task in full view.

## 3. Acceptance Criteria
- `flock_spawn_bot` schema exposes all 10 runtimes and `model`.
- `flock-daemon spawn` forwards `--runtime`, `--model`, and `--repo` to `POST /api/bots`.
- Unit test verifies that when a Worker Bot completes, its Parent Bot automatically receives the completion report message.
- Sub-agents render as nested collapsible Tasks under their parent Bot in `BotSidebar`, never as flat peer Bots.
- Parent Bot maintains a Cursor-style persistent `PinnedTasksBar` above the composer and a side-by-side `Tasks` Inspector Pane.
- `cargo clippy --all-targets -- -D warnings`, `cargo test`, and `pnpm --filter @flock/desktop typecheck && build && build:web` all pass.
