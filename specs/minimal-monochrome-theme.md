# Spec: Minimal Monochrome Theme System (Geist Light + Stealth Dark)

- Status: Approved
- Owner: Flock ADE

## 1. Goal & Background
Replace the Cool Slate + Cobalt Blue theme and heavy bordered boxes/pills with an ultra-minimal, high-craft dual theme system:
- **Light Mode (A · Geist Monochrome)**: `#FFFFFF` main canvas, `#FAFAFA` sidebar, `#0A0A0A` monochrome ink primary actions, `rgba(0,0,0,0.06)` hairline dividers, borderless ghost secondary controls.
- **Dark Mode (C · Stealth Studio)**: `#09090B` main canvas, `#0F0F12` sidebar, `#121216` elevated cards, `#F4F4F5` high-contrast monochrome primary actions (dark text), `rgba(255,255,255,0.07)` hairline glass dividers.

## 2. Non-Goals & Constraints
- Preserve all existing ADE functionality, shortcuts, and 3-pane layout.
- Retain subtle semantic colors **only** for 6px status dots (emerald active, amber approval, rose error) and git diff `+/-` telemetry.

## 3. Contract / Interface
### Visual Rules
1. **No loud saturated CTA blocks**: Primary buttons (`Dispatch`, `Save & Reconnect`, active toggles) use `bg-neutral-950 text-white` (Light) / `bg-neutral-100 text-neutral-950` (Dark).
2. **Ghost secondary chrome**: Toolbar buttons (`Project`, `Preview`, `Chain`, `MCP`, `Routines`, `Settings`, `⌘K`, `HUD`) drop heavy borders in favor of `hover:bg-black/[0.05] dark:hover:bg-white/[0.06]`.
3. **Hairline hierarchy**: Replace `border-slate-200` with `border-black/[0.06] dark:border-white/[0.07]` for dividers and `border-black/[0.09] dark:border-white/[0.09]` for floating inputs/modals.

## 4. Edge Cases & Security
- High contrast maintained in both Light and Dark modes (WCAG AA+).
- Theme preference remains persisted in `localStorage` (`flock:theme`).

## 5. Acceptance Criteria & Verification
- [ ] Light mode matches Geist Monochrome (`#FFFFFF` / `#FAFAFA` / `#0A0A0A`).
- [ ] Dark mode matches Stealth Studio (`#09090B` / `#0F0F12` / `#F4F4F5`).
- [ ] Sidebar, NewBotStage, BotStage, Settings modal, Drawers, and RemoteAuthGate use consistent borderless ghost chrome and monochrome primary actions.
- [ ] `pnpm --filter @flock/desktop typecheck && pnpm --filter @flock/desktop build && pnpm --filter @flock/desktop build:web` passes.
