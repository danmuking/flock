# Spec: Workspace Folder & Git Branch Bar Above Dialog Composer

- Status: Approved
- Owner: Flock ADE

## 1. Goal & Background
Users need immediate visibility into **which folder and Git branch** a prompt or follow-up message will execute against, directly above the dialog input box—both when creating a new Bot (`NewBotStage`) and when chatting with an active Bot (`BotStage`).

## 2. Non-Goals & Constraints
- Keep the visual presentation ultra-minimal (Geist Light / Stealth Dark), borderless or hairline-separated, never adding noisy boxes.
- Do not block typing or dispatching while workspace info is loading.

## 3. Contract / Interface
### Backend (`crates/flock-daemon`)
- `protocol.rs`: `WorkspaceGitInfo { path: String, folder_name: String, is_git_repo: bool, branch: Option<String> }`.
- `workspace.rs`: `inspect_workspace_git_info(path: Option<&str>) -> WorkspaceGitInfo`:
  - Resolves `path` (or `std::env::current_dir()` if omitted/empty).
  - Runs `git -C <dir> rev-parse --abbrev-ref HEAD` to detect the active branch when inside a git repo.
- `main.rs`: `GET /api/workspace/info?path=<optional>` (protected by `require_auth_middleware`).

### Frontend (`apps/desktop/src/renderer/src`)
- `useDaemon.ts`: `fetchWorkspaceInfo(path?: string): Promise<WorkspaceGitInfo | null>`.
- `NewBotStage.tsx`:
  - Queries `fetchWorkspaceInfo(repoPath || undefined)` on connect / `repoPath` change.
  - Renders a compact **Folder + Git Branch** bar directly above the prompt `<form>` (clicking the folder opens the project selector).
- `BotStage.tsx`:
  - Renders a compact **Folder + Git Branch** bar directly above the chat composer `<form>` using `bot.workdir` (basename + full path tooltip) and `bot.branch`.

## 4. Acceptance Criteria & Verification
- [ ] `GET /api/workspace/info` returns accurate `folder_name`, `path`, `is_git_repo`, and `branch`.
- [ ] Unit test verifies `inspect_workspace_git_info` on a real git repo and a non-git folder.
- [ ] `NewBotStage` displays folder and git branch above the prompt box and updates live when changing project path.
- [ ] `BotStage` displays the Bot's worktree folder and git branch directly above the chat input box.
- [ ] `cargo test`, `typecheck`, `build`, and `build:web` all pass.
