# Spec: Cursor-Style Centered Settings Modal

- Status: Approved
- Owner: Flock ADE

## 1. Goal & Background
Previously, opening Settings replaced the center stage while keeping the outer `BotSidebar` visible, producing two adjacent vertical sidebars (`BotSidebar` + Settings category nav) that felt visually deep and cramped.
Refactor Settings into a **Cursor-style centered modal dialog** floating over the workspace with a subtle backdrop blur.

## 2. Non-Goals & Constraints
- Do not change any existing Settings functionality (General, Agents & Defaults, Orchestration & Core, Shortcuts, Remote Server Connection, live daemon `max_concurrency`).
- Do not modify Rust daemon APIs.

## 3. Contract / Interface
### Frontend (`SettingsPage.tsx` & `App.tsx`)
- `SettingsPage` accepts `open: boolean` and renders `null` when closed.
- When `open === true`, renders a fixed full-screen overlay (`z-50`, centered flex container, subtle dimmed backdrop `bg-slate-950/35 backdrop-blur-[2px]`).
- Clicking the backdrop or pressing `Esc` closes the modal (`onClose`).
- Clicking inside the modal card calls `e.stopPropagation()` so it stays open.
- Modal card dimensions: `w-full max-w-[820px] h-[600px] max-h-[84vh] rounded-2xl shadow-2xl overflow-hidden` with internal 196px left category rail and scrollable right content panel.
- In `App.tsx`, `<main>` always renders `selectedBot ? <BotStage /> : <NewBotStage />`, while `<SettingsPage open={settingsOpen} ... />` mounts alongside drawers/modals.

## 4. Edge Cases & Security
- `⌘,` toggles `settingsOpen` on/off; `Esc` closes Settings when Command Palette is not open.
- Opening `ExtensionsDrawer` or `RoutinesDrawer` from inside Settings closes the Settings modal cleanly so drawers don't stack awkwardly behind the modal.

## 5. Acceptance Criteria & Verification
- [ ] Settings opens as a centered modal over the active Bot or New Bot stage (no nested double-sidebar).
- [ ] Backdrop click, `×` button, `⌘,`, and `Esc` all close the modal cleanly.
- [ ] `pnpm --filter @flock/desktop typecheck && pnpm --filter @flock/desktop build` passes.
