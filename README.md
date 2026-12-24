# Flock

**Flock** is a minimal, multi-bot Agentic Development Environment (ADE) powered by a **Rust Core Daemon** and an **Electron + React** desktop shell.

Unlike heavyweight IDE-first ADEs, Flock removes extra conceptual overhead (manual worktrees, ticket boards, embedded editors) and focuses exclusively on **parallel Bots** equipped with both **hands (CLI coding agents)** and **eyes (browser-level live vision & on-screen annotation)**.

## Architecture

```text
┌──────────────────────────────────────────────────────────┐
│  apps/desktop  (Electron + React + Tailwind + Motion)    │
│  - Bot Wall (live previews, status lights, summaries)    │
│  - Focus & Annotate View (75% live browser + 25% stream) │
│  - HUD Pill Mode & ⌘K Command Bar                        │
└────────────────────────────┬─────────────────────────────┘
                             │  WebSocket JSON-RPC (127.0.0.1:17420)
┌────────────────────────────▼─────────────────────────────┐
│  crates/flock-daemon  (Single static Rust binary)        │
│  - bot_manager: concurrent PTY orchestration (Claude/etc)│
│  - workspace:   invisible git worktree isolation & merge │
│  - guard:       destructive shell command guard          │
│  - vision:      browser session & normalized annotations │
└──────────────────────────────────────────────────────────┘
```

## Quick Start

### 1. Run the Rust Core Daemon

```bash
cargo run --manifest-path crates/flock-daemon/Cargo.toml
```

The daemon listens on `http://127.0.0.1:17420` (WebSocket at `ws://127.0.0.1:17420/ws`).

### 2. Run the Desktop App

```bash
pnpm install
pnpm --filter @flock/desktop dev
```

## License

MIT
