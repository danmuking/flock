# Spec: Right Inspector Declarative Registry & Modular Architecture

## 1. Goal & Background

Flock's right sidebar (Inspector) currently lives almost entirely inside `apps/desktop/src/renderer/src/components/BotStage.tsx` (~4,500 lines):

1. **Scattered hardcoding across 6+ locations**: Adding a single new right-sidebar panel requires editing `RightPaneMode`, `InspectorDynamicTab['kind']`, the `useEffect` auto-tab ensurer, `closeDynamicTab` fallback logic, the top tab bar's icon/badge ternary chains, the `+` launcher dropdown, the `allowMaximize` guard (`rightPane !== 'code'`), and a ~450-line chained ternary body renderer.
2. **Inline JSX bloat**: `review` (~200 lines) and `preview` (~155 lines) are inlined directly inside `BotStage.tsx` rather than encapsulated as standalone pane components.
3. **Inconsistent capabilities**:
   - Only `code` can currently be maximized (`BotStage.tsx:491`), even though `review`, `preview`, and `terminal` benefit equally from full-width expansion.
   - `CommandPalette.tsx` (`⌘K`) has no commands to open or toggle Inspector panels.
   - `RightPaneMode` and `InspectorDynamicTab['kind']` are out of sync (`file` / `files` / `search` all map to `rightPane === 'code'`).

The goal of this refactor is to extract the Right Inspector out of `BotStage.tsx` into a self-contained, declarative module under `apps/desktop/src/renderer/src/components/inspector/`, so that adding a new panel requires only creating a pane component and registering one `InspectorPanelDef` entry.

## 2. Non-Goals & Constraints

- **No backend / Rust daemon protocol changes**: This is a pure frontend architecture refactor; all existing WebSocket / HTTP daemon methods remain unchanged.
- **No new feature panels in this phase**: Existing 6 panels (`tasks`, `memory`, `review`, `preview`, `code`, `terminal`) are migrated with full behavioral parity. New panels (e.g., Trace, Git History, Env/MCP) will be added in subsequent specs on top of this registry.
- **Zero persistence breakage**: Must remain 100% backward-compatible with existing `localStorage` keys and schemas:
  - `flock:inspector_tabs_v1` (per-Bot dynamic tabs)
  - `flock:inspector_width_pct` (split pane width percentage, clamped `26`–`76`, default `50`)
  - `flock:bot_view_state:v1` (`rightPane`, `activeFileTabPath`, `inspectorMaximized` in `utils/botViewState.ts`)
- **Zero visual regression**: Preserve Geist Monochrome Light (`#FFFFFF` / `#FAFAFA`) and Stealth Dark (`#09090B` / `#0F0F12`) styling, `h-10` top bar alignment, macOS traffic-light `pl-[76px]` offset when maximized with left sidebar closed, Framer Motion `layoutId="bot-stage-right-tab"` active pill, drag-and-drop tab reordering, and middle-click close.
- **No breaking import changes**: Re-export `RightPaneMode` from `BotStage.tsx` (sourced from `components/inspector/types.ts`) so existing imports in `App.tsx` continue working seamlessly.

## 3. Contract / Interface

### 3.1 Directory Structure

```text
apps/desktop/src/renderer/src/components/inspector/
├── types.ts                  # Core types: InspectorPanelId, RightPaneMode, InspectorTab, InspectorPanelDef, InspectorPanelContext
├── registry.tsx               # Declarative INSPECTOR_PANELS, INSPECTOR_LAUNCHER_ENTRIES & pure lookup helpers
├── useInspectorTabs.ts       # Per-Bot dynamic tabs hook (open, openFile, close, reorder, persistence, auto-ensure)
├── InspectorTabBar.tsx       # Top h-10 bar: pinned tabs, dynamic tabs, + launcher popover, maximize/close actions
├── InspectorShell.tsx        # Split resize handle + <aside> shell + InspectorTabBar + ErrorBoundary/Suspense panel host
├── panels/
│   ├── ReviewInspectorPane.tsx   # Extracted from BotStage.tsx (DiffViewer + Visual Trace + Verify/PR/Merge footer)
│   └── PreviewInspectorPane.tsx  # Extracted from BotStage.tsx (Skydive URL bar + Interact/Annotate + AnnotationCanvas)
├── index.ts                  # Public barrel exports
└── __tests__/
    └── inspectorRegistry.test.ts # Unit tests for registry lookups, tab lifecycle, persistence & maximize policy
```

### 3.2 Core Types (`components/inspector/types.ts`)

```ts
export type InspectorPanelId =
  | 'tasks'
  | 'memory'
  | 'review'
  | 'preview'
  | 'code'
  | 'terminal'

export type RightPaneMode = 'hidden' | InspectorPanelId

/**
 * Backward-compatible with persisted `flock:inspector_tabs_v1` entries.
 * `file`, `files`, and `search` all resolve to the `code` panel.
 */
export type InspectorTabKind =
  | 'file'
  | 'files'
  | 'search'
  | Exclude<InspectorPanelId, 'code'>

export interface InspectorTab {
  id: string
  kind: InspectorTabKind
  label: string
  path?: string
  nodeId?: string
  /** Optional metadata for future multi-instance or parameterized panels */
  meta?: Record<string, unknown>
}

export type InspectorLauncherGroup = 'workspace' | 'inspect' | 'system'

export interface InspectorPanelDef {
  /** Unique panel identifier matching RightPaneMode (excluding 'hidden') */
  id: InspectorPanelId
  /** Display label in tab bar & Command Palette */
  label: string
  /** Optional tooltip description */
  title?: string
  /** Lucide icon component */
  icon: React.ComponentType<{ className?: string }>
  /** Always visible on the left of the tab bar (cannot be closed) */
  pinned?: boolean
  /** Whether the panel supports full-width maximize toggle */
  allowMaximize: boolean
  /** Whether the panel can open multiple instances in the future */
  allowMultiple?: boolean
  /** Optional dynamic badge count (e.g., child task count, diff file count) */
  getBadge?: (ctx: InspectorPanelBadgeContext) => number | string | null
  /** Render the panel body */
  render: (ctx: InspectorPanelContext) => React.ReactNode
}

export interface InspectorLauncherEntry {
  id: string
  label: string
  group: InspectorLauncherGroup
  icon: React.ComponentType<{ className?: string }>
  shortcut?: string
  /** Invoked when selected from the `+` launcher dropdown */
  onLaunch: (actions: InspectorLauncherActions, nodeId: string) => void
}
```

### 3.3 Built-in Panel Matrix (`components/inspector/registry.tsx`)

| Panel ID   | Label      | Pinned | `allowMaximize` | Badge Source           | Body Component         |
| ---------- | ---------- | ------ | --------------- | ---------------------- | ---------------------- |
| `tasks`    | `Tasks`    | Yes    | `false`         | `childTasks.length`    | `TasksInspectorPane`   |
| `memory`   | `Bot 设置` | Yes    | `false`         | —                      | `BotSettingsPane`      |
| `review`   | `Review`   | No     | `true`          | `bot.diff_files`       | `ReviewInspectorPane`  |
| `preview`  | `Preview`  | No     | `true`          | —                      | `PreviewInspectorPane` |
| `terminal` | `Terminal` | No     | `true`          | —                      | `TerminalPane`         |
| `code`     | `Files`    | No     | `true`          | dirty dot on `file`    | `CodeWorkspace`        |

Helper functions exported by `registry.tsx`:
- `getInspectorPanel(id: RightPaneMode): InspectorPanelDef | undefined`
- `getPinnedPanels(): InspectorPanelDef[]`
- `isPanelMaximizable(pane: RightPaneMode): boolean`
- `resolveTabPanelId(tab: Pick<InspectorTab, 'kind'>): InspectorPanelId`
- `isTabActive(tab: InspectorTab, rightPane: RightPaneMode, activeFileTabPath: string | null): boolean`
- `getTabIcon(kind: InspectorTabKind): React.ComponentType<{ className?: string }>`

### 3.4 `useInspectorTabs` Hook (`components/inspector/useInspectorTabs.ts`)

Manages per-Bot dynamic tabs and exposes:
- `dynamicTabs`: `InspectorTab[]` for the current `botId`
- `activeFileTabPath`: `string | null` for the current `botId`
- `dirtyFilePathSet`: `Set<string>` for the current `botId`
- `setDirtyFilePaths(paths: string[])`
- `setActiveFileTabPath(path: string | null)`
- `openTab(tab: InspectorTab)`
- `openFileTab(filePath: string, requestLoad?: boolean, nodeId?: string)`
- `closeTab(tabId: string)` — removes tab; if closing the active tab, activates the adjacent dynamic tab or falls back to `'tasks'`.
- `reorderTab(sourceId: string, targetId: string)`
- Auto-ensures a dynamic tab exists when `rightPane` transitions to a non-pinned panel (`review`, `preview`, `terminal`, or `code` without `activeFileTabPath`), without mutating persisted tabs on `botId` switches.

### 3.5 `CommandPalette` Integration (`components/CommandPalette.tsx` + `App.tsx`)

- Add optional props to `CommandPaletteProps`:
  - `onOpenInspectorPanel?: (pane: InspectorPanelId) => void`
  - `onToggleInspector?: () => void`
- Dynamically populate an `"Inspector"` group in `CommandPalette` by iterating over `INSPECTOR_PANELS` (e.g., `Open Inspector: Tasks`, `Open Inspector: Review`, `Open Inspector: Files`, etc.) plus `Toggle Right Sidebar` (`⌘\`).

## 4. Edge Cases & Security

- **Corrupted or legacy `localStorage` data**: `useInspectorTabs` sanitizes parsed `flock:inspector_tabs_v1` entries (`try/catch`, validates object/array shape and required `id`/`kind`/`label` strings) and ignores storage quota errors on write.
- **Maximize guard transition**: When switching from a maximizable panel (e.g., `code` or `review`) to a non-maximizable panel (`tasks`, `memory`, or `hidden`), `inspectorMaximized` automatically resets to `false` via `isPanelMaximizable(rightPane)`.
- **Bot switching isolation**: Switching `bot.id` must NOT inject the previous Bot's `rightPane` into the new Bot's `dynamicTabs` (preserving the guarantee from `specs/per-bot-view-state.md`).
- **Rapid close / empty dynamic tabs**: Closing the last dynamic tab while it is active clears `activeFileTabPath` and falls back to `'tasks'`; closing an inactive tab never alters `rightPane` or `activeFileTabPath`.
- **Error isolation**: Each panel renders inside `<ErrorBoundary label="Inspector" resetKey={`${bot.id}:${rightPane}`}>` and `<React.Suspense>` so a crash in one panel cannot break `BotStage` or other panels.

## 5. Acceptance Criteria & Verification

- [x] `specs/right-inspector-system.md` is created and reflects the implemented contracts.
- [x] `apps/desktop/src/renderer/src/components/inspector/` contains `types.ts`, `registry.tsx`, `useInspectorTabs.ts`, `InspectorTabBar.tsx`, `InspectorShell.tsx`, `panels/ReviewInspectorPane.tsx`, `panels/PreviewInspectorPane.tsx`, and `index.ts`.
- [x] `BotStage.tsx` delegates the right sidebar shell, resize handle, tab bar, `+` launcher, and panel rendering to `InspectorShell` + `useInspectorTabs` with zero duplicate tab/launcher/panel switch code.
- [x] `code`, `review`, `preview`, and `terminal` all support full-width maximize; `tasks` and `memory` cleanly exit maximize when selected.
- [x] `CommandPalette` (`⌘K`) lists Inspector panel commands generated from `INSPECTOR_PANELS` and `Toggle Right Sidebar`.
- [x] Unit tests in `components/inspector/__tests__/inspectorRegistry.test.ts` cover registry lookups, `isPanelMaximizable`, `isTabActive`, `resolveTabPanelId`, tab open/close/fallback/reorder, and corrupted localStorage resilience.
- [x] All verification commands pass with exit code 0:
  - `pnpm --filter @flock/desktop typecheck`
  - `pnpm --filter @flock/desktop test:unit`
  - `pnpm --filter @flock/desktop build`
  - `pnpm --filter @flock/desktop build:web`
