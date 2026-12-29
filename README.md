# Flock

**Flock** is a minimal, multi-bot Agentic Development Environment (ADE) powered by a **Rust Core Daemon** and an **Electron + React** desktop shell.

Unlike heavyweight IDE-first ADEs, Flock removes extra conceptual overhead (manual worktrees, ticket boards, embedded editors) and focuses exclusively on **parallel Bots** equipped with both **hands (CLI coding agents)** and **eyes (isolated headless Chromium CDP live vision & on-screen annotation)**.

## Architecture

```text
┌─────────────────────────────────────────────────────────────┐
│  apps/desktop  (Electron + React + Tailwind + Motion)       │
│  - Bot Wall (live CDP frames, inline approvals, summaries)  │
│  - Focus & Annotate View (75% live browser + 25% timeline)  │
│  - Minimal Review & Merge drawer                            │
│  - HUD Pill Mode & ⌘K Command Bar                           │
└──────────────────────────────┬──────────────────────────────┘
                               │  WebSocket + REST (127.0.0.1:17420)
┌──────────────────────────────▼──────────────────────────────┐
│  crates/flock-daemon  (Single static Rust binary)           │
│  - bot_manager: concurrent PTY orchestration (Claude/Codex) │
│  - cdp:         isolated headless Chromium per Bot (CDP)    │
│  - vision:      DOM selector + screenshot + console errors  │
│  - cli_parser:  Claude Code / Codex status & [y/n] detector │
│  - workspace:   invisible git worktree, Diff & 1-click Merge│
│  - storage:     embedded SQLite persistence (~/.flock/)     │
│  - sandbox:     OS-level Seatbelt / bubblewrap + Guard      │
└─────────────────────────────────────────────────────────────┘
```

## Key Capabilities

- **Browser-Level Skydive Vision (CDP)**: Each Bot gets its own isolated headless Chromium instance (zero interference with your host mouse/keyboard). Draw a box anywhere on the live viewport to automatically capture the **CSS selector**, **element text**, **JPEG screenshot**, and **console errors**, and inject them straight into the Bot.
- **Zero-Concept Worktrees & One-Click Merge**: Every Bot works in a hidden `.flock/worktrees/` branch automatically. Open **Review & Merge** to inspect modified files and merge cleanly back to `main` with automatic cleanup.
- **Claude Code / Codex Native Signals**: Parses PTY streams into clean one-line summaries and surfaces interactive `[y/n]` approval prompts directly on the Bot card and HUD pill.
- **SQLite Persistence**: Bots, timelines, and visual annotations survive restarts (`~/.flock/flock.db`, override via `FLOCK_DB_PATH`).
- **OS Sandboxing & Command Guard**: Supports macOS `sandbox-exec` (Seatbelt) and Linux `bwrap` write confinement alongside a destructive shell command guard.

## Quick Start

### 1. Run the Rust Core Daemon

```bash
pnpm dev:daemon
```

The daemon listens on `http://127.0.0.1:17420` (WebSocket at `ws://127.0.0.1:17420/ws`).

### 2. Run the Desktop App

```bash
pnpm install
pnpm dev:desktop
```

The Electron app automatically detects a running `flock-daemon` (or spawns the bundled Rust binary on startup).

### 3. Connect Claude Code / Codex to Flock's Built-in MCP Server

Every Bot receives `FLOCK_BOT_ID` and `FLOCK_MCP_URL=http://127.0.0.1:17420/mcp` automatically. Point any MCP client at `http://127.0.0.1:17420/mcp` to use:
- `flock_browser_navigate`
- `flock_browser_click`
- `flock_browser_type`
- `flock_browser_screenshot`
- `flock_browser_console_errors`

### 4. Multi-Device Mode (Cloud Server Hub + Mac Node + iPhone PWA)

Run your cloud Linux server as the central **Flock Hub**, connect your **Mac** outbound over a reverse WebSocket tunnel (no public IP or port-forwarding needed on your Mac), and control both devices from **iPhone Safari** (Add to Home Screen for standalone PWA mode):

1. **Cloud Server (Hub + Web UI + Server-side Agents)**:
   ```bash
   pnpm --filter @flock/desktop build:web
   flock-daemon serve --host 0.0.0.0 --port 17420 --token "<strong-secret>" --web-dir apps/desktop/dist-web --name "Cloud Server"
   ```
2. **Mac (Remote DeviceNode running local Mac Agents)**:
   ```bash
   # Headless remote node:
   flock-daemon node --hub "https://your-server-domain" --token "<strong-secret>" --name "MacBook Pro" --workdir ~/projects

   # Or hybrid mode (run local Flock Desktop AND connect to the Cloud Hub simultaneously):
   flock-daemon serve --hub "https://your-server-domain" --token "<strong-secret>" --name "MacBook Pro"
   ```
3. **iPhone (Remote Control)**:
   - Open `https://your-server-domain` in iPhone Safari, enter your `<strong-secret>` token, and tap **Share → Add to Home Screen**.
   - Switch between **Cloud Server** and **MacBook Pro** in the Devices bar, create Bots on either machine, or ask the Lead Bot to orchestrate across devices automatically via `flock_list_nodes` and `flock_spawn_bot(node_id=...)`.

### 5. Package & Verify

```bash
pnpm test:daemon
pnpm --filter @flock/desktop typecheck
pnpm --filter @flock/desktop build
pnpm --filter @flock/desktop build:web
pnpm package:desktop
```

## License

MIT
