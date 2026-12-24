# Spec: Unified Draggable Top Titlebar & macOS Traffic Light Clearance

- Status: Approved
- Owner: Flock ADE

## 1. Goal & Background
On macOS Electron (`titleBarStyle: 'hiddenInset'`), the native red/yellow/green traffic light buttons overlapped the `Flock` brand title in the top-left of `BotSidebar`, and there was no unified full-width top bar—leaving most of the upper window non-draggable.

## 2. Non-Goals & Constraints
- Preserve the minimalist Geist Light / Stealth Dark aesthetic (`#FAFAFA` / `#0F0F12`, 6% hairline divider, ghost buttons).
- Keep Web / Server Edition looking balanced without awkward empty left padding (only reserve `78px` left clearance when `window.flockNative?.platform === 'darwin'`).

## 3. Contract / Interface
- `apps/desktop/src/main/index.ts`: set `trafficLightPosition: { x: 14, y: 12 }` on macOS so native traffic lights sit vertically centered inside the `38px` top bar.
- `apps/desktop/src/renderer/src/index.css`: define `.titlebar-drag` (`-webkit-app-region: drag; user-select: none;`) and `.titlebar-no-drag` (`-webkit-app-region: no-drag;`) outside `@layer base`.
- `apps/desktop/src/renderer/src/App.tsx`: render a unified `38px` full-width top titlebar (`titlebar-drag`) above the 3-pane workspace with:
  - Left: `pl-[78px]` on macOS Electron (`pl-3.5` on web/Linux), `Flock` brand + active Bot count.
  - Center: draggable empty space with subtle current context title (`selectedBot.name` or `New Bot`).
  - Right (`titlebar-no-drag`): ghost `⌘K`, Theme toggle, Settings `⌘,`, and `HUD` buttons.
- `apps/desktop/src/renderer/src/components/BotSidebar.tsx`: remove the redundant top logo/search header now handled by the unified titlebar.

## 4. Acceptance Criteria & Verification
- [ ] Zero overlap between macOS traffic lights and `Flock` title.
- [ ] Entire top bar (except interactive buttons) drags the Electron window smoothly.
- [ ] `pnpm --filter @flock/desktop typecheck && build && build:web` passes.
