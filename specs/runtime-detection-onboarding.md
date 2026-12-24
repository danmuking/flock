# Spec: Orca-Style CLI Runtime Detection & Onboarding

- Status: Approved
- Owner: Flock ADE

## 1. Goal & Background
Users may not have every supported AI CLI (`agy`, `codebuddy`, `cursor-agent`/`agent`, `claude`, `codex`, `gemini`, `opencode`, `aider`) installed locally or on their remote Flock server.
Adopt Orca's clean BYOS (Bring Your Own Subscription) pattern:
- Never silently install CLIs or intercept credentials; reuse each CLI's native login state.
- Hydrate common user/Homebrew/Node/Cargo `PATH` directories so macOS `.app` launches detect CLIs reliably.
- Split `Settings → Agents & Defaults` into **Installed** and **Available to install** with a live **Refresh** button and 1-click copyable install commands.
- Keep `NewBotStage` focused on installed runtimes, showing a quiet inline install hint if a missing runtime is selected or no AI CLIs are detected.

## 2. Non-Goals & Constraints
- Do not auto-execute shell installers from the UI.
- Do not store or proxy third-party OAuth tokens.

## 3. Contract / Interface
### Backend (`crates/flock-daemon`)
- New module `src/runtimes.rs`:
  - `hydrated_search_paths() -> Vec<PathBuf>` (merges `PATH` + `~/.local/bin`, `~/.npm-global/bin`, `~/.volta/bin`, `~/.cargo/bin`, `~/.bun/bin`, `/opt/homebrew/bin`, `/usr/local/bin`).
  - `detect_runtimes() -> Vec<RuntimeInfo>`.
- New endpoint `GET /api/runtimes` (protected by `require_auth_middleware`):
  - Returns JSON array of `RuntimeInfo`:
    `{ id, label, description, binary, installed, resolved_path, install_cmd, docs_url }`.

### Frontend (`apps/desktop/src/renderer/src`)
- `useDaemon`: adds `fetchRuntimes()`.
- `App.tsx`: loads `runtimes` on connect and passes `runtimes` + `onRefreshRuntimes` to `SettingsPage` and `NewBotStage`.
- `SettingsPage.tsx` (`Agents & Defaults`):
  - **Installed** group with `Refresh` button, emerald dot, resolved path, and default selection.
  - **Available to install** group with 1-line copyable install command and docs link.
- `NewBotStage.tsx`:
  - Groups dropdown by **Installed** vs **Not Installed** (auto-preferring an installed AI runtime if default is missing).
  - Shows a compact monochrome install hint bar when selected runtime is not installed.

## 4. Edge Cases & Security
- `Shell` (`$SHELL` / `bash`) is always available as a fallback.
- Remote server mode: `GET /api/runtimes` probes the remote server's host PATH, so remote users see what is installed on the server.

## 5. Acceptance Criteria & Verification
- [ ] `GET /api/runtimes` returns live installation status for all 9 runtimes.
- [ ] `Settings → Agents & Defaults` splits into **Installed** and **Available to install** with working **Refresh** and **Copy** buttons.
- [ ] `NewBotStage` surfaces installed runtimes first and shows install command when an uninstalled runtime is selected.
- [ ] `cargo test --manifest-path crates/flock-daemon/Cargo.toml` passes.
- [ ] `pnpm --filter @flock/desktop typecheck && build && build:web` passes.
