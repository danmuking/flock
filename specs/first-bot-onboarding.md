# Spec: First-Launch Onboarding — Create First Bot

- Status: Approved
- Owner: Flock ADE

## 1. Goal & Background
When a user launches Flock with zero Bots (`bots.length === 0`), showing an empty 256px left Bot sidebar next to the composer feels unfinished and unfocused.
Instead, enter a dedicated full-canvas **Create your first Bot** onboarding flow until the first Bot is created, then automatically transition into the full 3-pane ADE workspace.

## 2. Non-Goals & Constraints
- Keep the `38px` draggable top titlebar visible during onboarding so macOS window dragging, traffic lights, Theme toggle, and Settings (CLI detection / remote server setup) remain accessible.
- Do not duplicate form logic: reuse `NewBotStage` with `isFirstBot?: boolean`.

## 3. Contract / Interface
- `App.tsx`:
  - `const isOnboarding = bots.length === 0`.
  - When `isOnboarding` is true, hide `BotSidebar` and render `<NewBotStage isFirstBot ... />` centered across the full workspace width.
  - Display a subtle connection indicator in the top titlebar during onboarding.
  - Once the first Bot is created (`bots.length > 0`), `BotSidebar` mounts automatically and the newly created Bot is selected in `BotStage`.
- `NewBotStage.tsx`:
  - Accepts `isFirstBot?: boolean`.
  - In onboarding mode, displays a `Welcome to Flock` badge, `Create your first Bot` heading, concise setup subtitle, and `Create First Bot` submit label.

## 4. Acceptance Criteria & Verification
- [ ] With 0 Bots, left sidebar is hidden and centered First-Bot onboarding screen is shown.
- [ ] Creating the first Bot automatically unlocks the full 3-pane ADE workspace with the new Bot active.
- [ ] Settings modal and top titlebar dragging remain accessible during onboarding.
- [ ] `pnpm --filter @flock/desktop typecheck && pnpm --filter @flock/desktop build && pnpm --filter @flock/desktop build:web` passes.
