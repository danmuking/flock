# Spec: New Bot Configuration Modal

- Status: Approved
- Owner: Flock ADE

## 1. Goal & Background
Putting the Bot Name input inside/above the chat composer mixes Bot creation/configuration with chatting.
Instead, creating a Bot (`+ New Bot`, `⌘N`, or first-launch onboarding) opens a dedicated **New Bot Configuration Modal** where the user configures Bot Name, Agent Runtime, Project Folder (with live Git branch), OS Sandbox, and optional Preview URL / Dependency / Initial Prompt. Once created, the user enters the Bot's clean chat dialog (`BotStage`) directly.

## 2. Non-Goals & Constraints
- Keep `Bot Name` strictly required in both `NewBotModal` and backend `BotManager::create_bot`.
- Preserve full backwards compatibility for MCP `flock_spawn_bot`, CLI `spawn`, and Routines that pass an initial `goal`.

## 3. Contract / Interface
### Backend (`crates/flock-daemon`)
- `protocol.rs`: `CreateBotRequest.goal` gets `#[serde(default)]`.
- `bot_manager.rs`:
  - `create_bot`: if `req.goal.trim().is_empty()`, provision the worktree and create the Bot in `BotStatus::Idle` (`summary: "Ready — send a message to start"`, `steps: vec![]`) without starting execution yet.
  - `send_message`: if `entry.state.goal.trim().is_empty()`, populate `entry.state.goal` with the first user message.

### Frontend (`apps/desktop/src/renderer/src`)
- New component `NewBotModal.tsx`: centered Geist Light / Stealth Dark modal (`max-w-[520px]`) with:
  - Required **Bot Name** input (auto-focused).
  - **Agent Runtime** selector (Orca-style Installed / Not Installed + inline install copy bar if missing + Refresh).
  - **Project Folder** picker/input + live **Git Branch** badge (`GET /api/workspace/info`).
  - **Strict OS Sandbox** toggle.
  - Optional collapsible fields: **Preview URL**, **Chain after Bot**, and **Initial Task (optional)**.
- `App.tsx`:
  - `+ New Bot` and `⌘N` open `NewBotModal`.
  - When `bots.length === 0`, show a minimal Welcome empty state with a primary **Create First Bot** button and open `NewBotModal` cleanly.

## 4. Acceptance Criteria & Verification
- [ ] Bot Name is configured exclusively inside `NewBotModal`, never above the chat dialog box.
- [ ] Creating a Bot without an initial goal lands in `BotStage` in `Idle` state; sending the first chat message starts the Bot cleanly.
- [ ] `cargo test --manifest-path crates/flock-daemon/Cargo.toml` passes (including `creates_idle_bot_when_goal_is_empty`).
- [ ] `pnpm --filter @flock/desktop typecheck && build && build:web` passes.
