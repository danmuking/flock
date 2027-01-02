import React, { useEffect, useState } from 'react'
import { ErrorBoundary } from '../ErrorBoundary'
import { InspectorTabBar } from './InspectorTabBar'
import { getInspectorPanel } from './registry'
import type {
  InspectorLauncherActions,
  InspectorPanelContext,
  InspectorTab,
  RightPaneMode
} from './types'

export const INSPECTOR_WIDTH_STORAGE_KEY = 'flock:inspector_width_pct'
export const INSPECTOR_READING_WIDTH_STORAGE_KEY =
  'flock:inspector_reading_width_pct'

const DEFAULT_NORMAL_WIDTH_PCT = 50
const DEFAULT_READING_WIDTH_PCT = 70

// Keep aligned with detectRichPreviewKind in FilePreview.tsx without statically
// importing FilePreview (which would pull MermaidDiagram into the main bundle).
const PREVIEWABLE_EXTENSIONS = new Set([
  'md',
  'mdx',
  'html',
  'htm',
  'svg',
  'csv',
  'tsv',
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'ico',
  'bmp',
  'avif'
])

function isPreviewableFilePath(filePath: string | null): boolean {
  if (!filePath) return false
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
  return PREVIEWABLE_EXTENSIONS.has(ext)
}

function readStoredWidth(
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  try {
    const raw = window.localStorage.getItem(key)
    const num = raw ? Number(raw) : NaN
    return Number.isFinite(num) ? Math.min(max, Math.max(min, num)) : fallback
  } catch {
    return fallback
  }
}

const PaneLoadingFallback: React.FC<{ label?: string }> = ({ label }) => (
  <div className="flex h-full w-full items-center justify-center bg-white text-xs text-neutral-400 dark:bg-[#09090B] dark:text-neutral-500">
    {label ? `Loading ${label}…` : 'Loading…'}
  </div>
)

export interface InspectorShellProps {
  splitContainerRef: React.RefObject<HTMLDivElement | null>
  rightPane: RightPaneMode
  inspectorMaximized: boolean
  leftSidebarOpen: boolean
  isMacDesktop: boolean
  botNodeId: string
  dynamicTabs: InspectorTab[]
  activeFileTabPath: string | null
  dirtyFilePathSet: Set<string>
  launcherNodeId: string
  setLauncherNodeId: (nodeId: string) => void
  onSelectPane: (pane: RightPaneMode) => void
  onCloseTab: (tabId: string) => void
  onReorderTab: (sourceId: string, targetId: string) => void
  onToggleMaximize: () => void
  launcherActions: InspectorLauncherActions
  panelContext: InspectorPanelContext
}

export const InspectorShell: React.FC<InspectorShellProps> = ({
  splitContainerRef,
  rightPane,
  inspectorMaximized,
  leftSidebarOpen,
  isMacDesktop,
  botNodeId,
  dynamicTabs,
  activeFileTabPath,
  dirtyFilePathSet,
  launcherNodeId,
  setLauncherNodeId,
  onSelectPane,
  onCloseTab,
  onReorderTab,
  onToggleMaximize,
  launcherActions,
  panelContext
}) => {
  const isReadingMode =
    rightPane === 'code' && isPreviewableFilePath(activeFileTabPath)

  const [normalWidthPct, setNormalWidthPct] = useState<number>(() =>
    readStoredWidth(INSPECTOR_WIDTH_STORAGE_KEY, DEFAULT_NORMAL_WIDTH_PCT, 26, 85)
  )
  const [readingWidthPct, setReadingWidthPct] = useState<number>(() =>
    readStoredWidth(
      INSPECTOR_READING_WIDTH_STORAGE_KEY,
      DEFAULT_READING_WIDTH_PCT,
      26,
      85
    )
  )
  const [draggingSplit, setDraggingSplit] = useState(false)

  useEffect(() => {
    if (!draggingSplit) return
    const onMove = (e: MouseEvent | PointerEvent) => {
      const rect = splitContainerRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      const rightWidth = rect.right - e.clientX
      const rawPct = (rightWidth / rect.width) * 100
      const pct = Math.min(85, Math.max(26, rawPct))
      const rounded = Math.round(pct * 10) / 10
      if (isReadingMode) {
        setReadingWidthPct(rounded)
      } else {
        setNormalWidthPct(rounded)
      }
    }
    const onUp = () => {
      setDraggingSplit(false)
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onUp)
    return () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onUp)
    }
  }, [draggingSplit, isReadingMode, splitContainerRef])

  useEffect(() => {
    try {
      window.localStorage.setItem(
        INSPECTOR_WIDTH_STORAGE_KEY,
        String(normalWidthPct)
      )
    } catch {
      // Ignore storage quota errors
    }
  }, [normalWidthPct])

  useEffect(() => {
    try {
      window.localStorage.setItem(
        INSPECTOR_READING_WIDTH_STORAGE_KEY,
        String(readingWidthPct)
      )
    } catch {
      // Ignore storage quota errors
    }
  }, [readingWidthPct])

  if (rightPane === 'hidden') return null

  const activePanel = getInspectorPanel(rightPane) ?? getInspectorPanel('code')
  const effectiveWidthPct = isReadingMode ? readingWidthPct : normalWidthPct

  return (
    <>
      {/* Full-viewport transparent shield while dragging so iframes (HTML/PDF/Live Preview) never swallow mouse events */}
      {draggingSplit && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[9999] cursor-col-resize select-none"
        />
      )}

      {/* Draggable Split Resize Handle */}
      {!inspectorMaximized && (
        <div
          onPointerDown={(e) => {
            e.preventDefault()
            setDraggingSplit(true)
          }}
          onMouseDown={(e) => {
            e.preventDefault()
            setDraggingSplit(true)
          }}
          onDoubleClick={() => {
            if (isReadingMode) {
              setReadingWidthPct(DEFAULT_READING_WIDTH_PCT)
            } else {
              setNormalWidthPct(DEFAULT_NORMAL_WIDTH_PCT)
            }
          }}
          title={
            isReadingMode
              ? 'Drag to resize reading width · Double-click to reset (70%)'
              : 'Drag to resize · Double-click to reset (50%)'
          }
          className={`group relative z-20 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center transition-colors ${
            draggingSplit
              ? 'bg-neutral-900/20 dark:bg-white/25'
              : 'bg-transparent hover:bg-black/[0.08] dark:hover:bg-white/[0.12]'
          }`}
        >
          <div className="h-8 w-0.5 rounded-full bg-black/[0.1] opacity-0 transition-opacity group-hover:opacity-100 dark:bg-white/[0.2]" />
        </div>
      )}

      {/* RIGHT COLLAPSIBLE INSPECTOR */}
      <aside
        style={
          inspectorMaximized ? undefined : { width: `${effectiveWidthPct}%` }
        }
        className={`flex min-w-0 flex-col border-l border-black/[0.06] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#09090B] ${
          inspectorMaximized
            ? 'flex-1 border-l-0'
            : draggingSplit
              ? 'shrink-0'
              : 'shrink-0 transition-[width] duration-200 ease-out'
        }`}
      >
        <InspectorTabBar
          bot={panelContext.bot}
          botNodeId={botNodeId}
          nodes={panelContext.nodes}
          childTasksCount={panelContext.childTasks.length}
          rightPane={rightPane}
          inspectorMaximized={inspectorMaximized}
          leftSidebarOpen={leftSidebarOpen}
          isMacDesktop={isMacDesktop}
          dynamicTabs={dynamicTabs}
          activeFileTabPath={activeFileTabPath}
          dirtyFilePathSet={dirtyFilePathSet}
          launcherNodeId={launcherNodeId}
          setLauncherNodeId={setLauncherNodeId}
          onSelectPane={onSelectPane}
          onOpenFileTab={panelContext.openFileTab}
          onCloseTab={onCloseTab}
          onReorderTab={onReorderTab}
          onToggleMaximize={onToggleMaximize}
          launcherActions={launcherActions}
        />

        <div
          className={`flex min-h-0 flex-1 flex-col overflow-hidden ${
            draggingSplit ? 'pointer-events-none select-none' : ''
          }`}
        >
          <ErrorBoundary
            label="Inspector"
            resetKey={`${panelContext.bot.id}:${rightPane}`}
          >
            <React.Suspense
              fallback={
                <PaneLoadingFallback label={activePanel?.label ?? rightPane} />
              }
            >
              {activePanel?.render(panelContext)}
            </React.Suspense>
          </ErrorBoundary>
        </div>
      </aside>
    </>
  )
}
