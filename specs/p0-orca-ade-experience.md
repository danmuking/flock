# Spec: P0 Core ADE Experience (Orca-Inspired)

## 1. Goal & Background
Close the top 3 P0 product gaps between Flock and mainstream ADEs (Orca, Cursor, Claude Code):
1. **Structured Conversation Stream**: Render AI replies with rich GFM Markdown (headings, tables, lists, blockquotes, copyable fenced code blocks) and group tool/activity steps into sleek collapsible cards.
2. **Per-Turn Checkpoint & Rewind**: Automatically snapshot each Bot's Git worktree before every user turn (capturing both tracked and untracked files without polluting the user's Git index) and allow one-click Rewind to restore workspace files and conversation state.
3. **Multimodal Image Input**: Support `Cmd+V` clipboard screenshot paste, drag-and-drop, and file-picker image uploads in the Chat Composer, saved cleanly into `.flock/attachments/` (excluded from `git status`) and rendered as thumbnails inside user messages while passing local paths to the Agent CLI.

## 2. Contract / Interface Changes
### Rust Daemon (`crates/flock-daemon`)
- **`protocol.rs`**:
  - `BotCheckpoint { id, step_id, label, commit_sha, created_at }` added to `BotState.checkpoints: Vec<BotCheckpoint>` (`#[serde(default)]`).
  - `StepAttachment { id, filename, mime_type, path, data_url? }` added to `BotTimelineStep.attachments: Vec<StepAttachment>` (`#[serde(default)]`).
  - `SendMessageRequest { text, attachments: Vec<StepAttachment> }`.
  - `UploadAttachmentRequest { filename, mime_type, data_base64 }` -> `UploadAttachmentResponse { id, filename, mime_type, path, rel_path, size_bytes }`.
- **`workspace.rs`**:
  - `create_git_checkpoint(workdir, checkpoint_id, label) -> Result<String, String>` using a temporary `GIT_INDEX_FILE` + `git write-tree` + `git commit-tree` + `git update-ref refs/flock/checkpoints/<id>`.
  - `restore_git_checkpoint(workdir, commit_sha) -> Result<(), String>` using `git read-tree --reset -u <sha>` + `git clean -fd`.
  - `save_bot_attachment(workdir, filename, mime_type, bytes) -> Result<UploadAttachmentResponse, String>` saving under `<workdir>/.flock/attachments/` and ensuring `.flock/` is listed in git's info/exclude.
- **`storage.rs`**:
  - Persist `checkpoints` table and optional `attachments_json` column on `bot_steps` (migrated safely with `ALTER TABLE` ignore-if-exists).
- **`bot_manager.rs` & `main.rs`**:
  - Auto-create checkpoint on every `send_message` turn (linked to the new user `step.id`).
  - `POST /api/bots/{id}/checkpoints/{checkpoint_id}/rewind` -> restores worktree + rewinds steps after checkpoint + refreshes diff + broadcasts `BotUpdated`.
  - `POST /api/bots/{id}/attachments` -> saves image attachment (up to 10 MB) and returns metadata.
  - `POST /api/bots/{id}/message` accepts optional `attachments` and appends local image paths for Agent CLI consumption.

### Desktop / Web UI (`apps/desktop`)
- **`ChatMessageStream.tsx`**:
  - Markdown rendering via `marked` + HTML sanitization + interactive Copy button on fenced code blocks.
  - Collapsible activity/tool cards for intermediate steps (`system`, `guard`, `approval`, tool-like `bot` steps).
  - Inline `Rewind` action on user bubbles linked to a `BotCheckpoint` + confirmation popover.
  - Attached image thumbnails inside user bubbles with click-to-zoom lightbox.
- **`BotStage.tsx`**:
  - Replace raw chat bubble loop with `ChatMessageStream`.
  - Add `Checkpoints` quick-rewind popover in the stage header when checkpoints exist.
  - Upgrade Chat Composer with `Cmd+V` image paste, drag-and-drop overlay, `ImagePlus` upload button, and removable attachment thumbnails.

## 3. Acceptance Criteria & Verification
- Unit tests verify:
  - `create_git_checkpoint` + `restore_git_checkpoint` capture and restore both tracked modifications and untracked files cleanly.
  - `save_bot_attachment` saves image files inside `.flock/attachments/` and keeps `git status` clean.
  - `BotManager::rewind_to_checkpoint` restores workspace files and truncates subsequent timeline steps.
- `cargo clippy --all-targets -- -D warnings` passes with 0 warnings; `cargo test` passes 100%.
- `pnpm --filter @flock/desktop typecheck && build && build:web` passes cleanly.
- Live browser verification + updated screenshots in `docs/UI_SHOWCASE.md`.
