# Flock

**Flock** is an open-source, multi-bot **Agentic Development Environment (ADE)** powered by a single **Rust core daemon** and an **Electron + React** desktop/web shell.

Run parallel coding Bots across your local machine and remote devices—each equipped with its own isolated git worktree, persistent Markdown memory, headless Chromium live vision, MCP tools, and Orca-style task orchestration & worker reuse.

[![CI](https://github.com/danmuking/flock/actions/workflows/ci.yml/badge.svg)](https://github.com/danmuking/flock/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

---

## Highlights

- **Multi-Bot Orchestration & Worker Reuse**:
  - Lead Bots coordinate specialized child Workers via built-in MCP tools (`flock_spawn_bot`, `flock_dispatch_send`, `flock_list_bots`, `flock_get_bot_diff`, `flock_reply_message`).
  - Automatic reuse context surfaces idle/done Workers (keeping their existing git worktree and CLI session) instead of spawning duplicates.
  - Supports `Strict`, `CoordinatorFirst`, and `Direct` coordinator modes.
- **Slash Skills (`/`) & Context Mentions (`@`)**:
  - Type **`/`** in the composer to run `/compact` or invoke enabled skills (`/<skill-name>`), auto-discovered from `.agents/skills`, `.flock/skills`, `.claude/skills`, `.cursor/skills`, `.codex/skills`, and `.codebuddy/skills`.
  - Type **`@`** to attach context: `@file:<path>`, `@bot:<name>`, `@diff`, and `@errors`.
- **Multi-Device Distributed Mode (Hub + Remote Nodes + Mobile PWA)**:
  - Run a central **Cloud Hub** (`flock-daemon serve`) with Web UI and connect your **Mac / Linux** machines outbound over reverse WebSocket tunnels (`flock-daemon node` or hybrid `serve --hub`).
  - Manage and dispatch Bots across machines seamlessly; offline nodes automatically degrade from reusable pools.
- **Pluggable Jobs / Todo Drawer**:
  - Built-in local Todo list plus pluggable external providers (**GitHub Issues** and **HTTP JSON Webhook feeds**).
  - Dispatch any Job directly to a **new Worker Bot** or **reuse an existing idle/done Worker** (local or remote).
- **Per-Bot Markdown Memory System**:
  - Each Bot has its own isolated memory home (`SOUL.md`, `USER.md`, `MEMORY.md`, `memory/*.md`) with path/secret validation, atomic writes, history/undo, and scheduled Tidy-up.
- **Live Browser Vision & On-Screen Annotation (CDP)**:
  - Isolated headless Chromium viewport per Bot. Draw regions on the preview to capture CSS selectors, DOM text, screenshots, and console errors directly into the Bot prompt.
- **Clean ADE Workspace**:
  - Invisible per-Bot git worktrees, inline diff review, 1-click merge/PR, CodeMirror editor, Mermaid diagrams (lazy-loaded with pinch-to-zoom/pan), sandboxed HTML preview, and interactive `xterm.js` terminal.
- **MCP Server & Custom HTTP Auth Headers**:
  - Connect Claude Code, Cursor, Codex, CodeBuddy, or any MCP client to Flock's built-in `/mcp` endpoint, and configure protected external HTTP MCP servers with custom auth headers.
- **Usage Tracking & Account Signals**:
  - Built-in CLI account quota probing (including macOS Keychain OAuth token reading and in-memory refresh for Cursor).

---

## Architecture

```text
┌────────────────────────────────────────────────────────────────┐
│  apps/desktop  (Electron + React 19 + Vite + Tailwind)         │
│  - BotSidebar (Devices filter, Bot tree, Jobs & Routines)      │
│  - BotStage (Chat stream, Slash / & Mention @, Composer)       │
│  - chat/ (MarkdownContent + lazy Mermaid, ProcessTrace, Mail)  │
│  - Right Workbench (Review/Diff, Code, Preview, Terminal, Bot) │
│  - Vitest + React Testing Library unit/component suite         │
└───────────────────────────────┬────────────────────────────────┘
                                │  WebSocket + REST (127.0.0.1:17420)
┌───────────────────────────────▼────────────────────────────────┐
│  crates/flock-daemon  (Single static Rust binary)              │
│  - bot_manager/  orchestration, browser, git_ops, extensions   │
│  - routes/       extensions, files, jobs, memory HTTP handlers │
│  - node_hub / node_client  reverse WS multi-device tunneling   │
│  - bot_memory    per-Bot Markdown memory + history/undo/tidy   │
│  - mcp           built-in MCP server & cross-node delegation   │
│  - extensions    `/` skills, `@` mentions, MCP auth headers    │
│  - jobs          pluggable Todo / GitHub / Webhook providers   │
│  - cdp / vision  isolated headless Chromium & annotations      │
│  - workspace     git worktrees, checkpoints, diff, merge, PR   │
│  - storage       embedded SQLite (~/.flock/flock.db)           │
└────────────────────────────────────────────────────────────────┘
```

---

## Quick Start

### Prerequisites

- **Rust** (stable, with `cargo` and `clippy`)
- **Node.js 22+** and **pnpm**
- Optional: one or more coding CLIs (`claude`, `codex`, `cursor-agent`, `codebuddy`, etc.)

### 1. Install dependencies

```bash
pnpm install
```

### 2. Run the Rust core daemon

```bash
pnpm dev:daemon
```

Listens on `http://127.0.0.1:17420` (WebSocket: `ws://127.0.0.1:17420/ws`, MCP: `http://127.0.0.1:17420/mcp`).

### 3. Run the desktop app

```bash
pnpm dev:desktop
```

Or run the web UI dev server:

```bash
pnpm --filter @flock/desktop dev:web
```

---

## Multi-Device Setup (Hub + Node + Mobile PWA)

1. **Cloud Server (Hub + Web UI)**:
   ```bash
   pnpm --filter @flock/desktop build:web
   flock-daemon serve \
     --host 0.0.0.0 --port 17420 \
     --token "<strong-secret>" \
     --web-dir apps/desktop/dist-web \
     --name "Cloud Server"
   ```
2. **Mac / Secondary Machine (Remote Node)**:
   ```bash
   # Headless remote worker node:
   flock-daemon node \
     --hub "https://your-server-domain" \
     --token "<strong-secret>" \
     --name "MacBook Pro" \
     --workdir ~/projects

   # Or hybrid mode (local Desktop + joined to Hub):
   flock-daemon serve \
     --hub "https://your-server-domain" \
     --token "<strong-secret>" \
     --name "MacBook Pro"
   ```
3. **iPhone / Mobile**:
   Open `https://your-server-domain` in Safari, enter your token, and use **Share → Add to Home Screen** for standalone PWA control.

For Docker / server deployment details, see [SERVER_DEPLOY.md](SERVER_DEPLOY.md).

---

## Built-in MCP Tools

Every Bot automatically receives `FLOCK_BOT_ID` and `FLOCK_MCP_URL=http://127.0.0.1:17420/mcp`:

- **Orchestration**: `flock_list_nodes`, `flock_list_bots`, `flock_spawn_bot`, `flock_dispatch_send`, `flock_message_bot`, `flock_reply_message`, `flock_get_bot_diff`
- **Browser Vision**: `flock_browser_navigate`, `flock_browser_click`, `flock_browser_type`, `flock_browser_screenshot`, `flock_browser_console_errors`

---

## Development & Verification

```bash
# Rust tests & clippy
cargo test --manifest-path crates/flock-daemon/Cargo.toml
cargo clippy --manifest-path crates/flock-daemon/Cargo.toml --all-targets -- -D warnings

# Frontend typecheck, unit tests, and builds
pnpm --filter @flock/desktop typecheck
pnpm --filter @flock/desktop test:unit
pnpm --filter @flock/desktop build
pnpm --filter @flock/desktop build:web

# Full verification runner (includes isolated ports & timeouts)
pnpm test:verify

# Bundle & package desktop app
pnpm package:desktop
```

---

## Project Structure

```text
flock/
├── apps/desktop/              # Electron + React 19 desktop/web app
│   └── src/renderer/src/      # Components, hooks, types, Vitest tests
├── crates/flock-daemon/       # Rust core daemon binary
│   └── src/
│       ├── bot_manager/       # Bot lifecycle, orchestration, browser, git_ops
│       ├── routes/            # Domain HTTP handlers (extensions, files, jobs, memory)
│       └── ...                # node_hub, node_client, bot_memory, mcp, jobs, storage
├── scripts/                   # Verification runner & utility scripts
├── specs/                     # Design & behavioral specifications
├── Dockerfile
├── docker-compose.yml
└── SERVER_DEPLOY.md
```

---

## Contributing

Contributions are welcome! Before opening a pull request, please ensure:
- `cargo test` and `cargo clippy --all-targets -- -D warnings` pass in `crates/flock-daemon`.
- `pnpm --filter @flock/desktop typecheck && pnpm --filter @flock/desktop test:unit && pnpm --filter @flock/desktop build` pass.

---

## License

Released under the [MIT License](LICENSE).
