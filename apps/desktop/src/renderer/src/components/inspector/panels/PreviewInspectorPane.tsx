import React from 'react'
import {
  Crosshair,
  Globe,
  MousePointerClick,
  PanelRightClose,
  RefreshCw
} from 'lucide-react'
import type {
  BotState,
  BrowserAction,
  NormalizedRect
} from '../../../types/protocol'

const AnnotationCanvas = React.lazy(() =>
  import('../../AnnotationCanvas').then((m) => ({
    default: m.AnnotationCanvas
  }))
)

export interface PreviewInspectorPaneProps {
  bot: BotState
  urlInput: string
  setUrlInput: (url: string) => void
  handleUrlSubmit: (e: React.FormEvent) => void
  interactMode: 'interact' | 'annotate'
  setInteractMode: (mode: 'interact' | 'annotate') => void
  previewScale: 'fit' | 'actual'
  setPreviewScale: React.Dispatch<React.SetStateAction<'fit' | 'actual'>>
  reloadKey: number
  setReloadKey: React.Dispatch<React.SetStateAction<number>>
  viewportFrame?: string
  viewportRef: React.RefObject<HTMLDivElement | null>
  hasLiveUrl: boolean
  handleCdpClick: (e: React.MouseEvent<HTMLImageElement>) => void
  handleCdpWheel: (e: React.WheelEvent<HTMLImageElement>) => void
  handleCdpKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void
  onBrowserInteract: (action: BrowserAction) => void
  onClearHighlights: () => void
  onSendAnnotation: (rect: NormalizedRect, note: string, url?: string) => void
  onHidePanel: () => void
}

export const PreviewInspectorPane: React.FC<PreviewInspectorPaneProps> = ({
  bot,
  urlInput,
  setUrlInput,
  handleUrlSubmit,
  interactMode,
  setInteractMode,
  previewScale,
  setPreviewScale,
  reloadKey,
  setReloadKey,
  viewportFrame,
  viewportRef,
  hasLiveUrl,
  handleCdpClick,
  handleCdpWheel,
  handleCdpKeyDown,
  onBrowserInteract,
  onClearHighlights,
  onSendAnnotation,
  onHidePanel
}) => {
  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-slate-200/80 bg-white px-3 dark:border-white/10 dark:bg-slate-900/70">
        <form
          onSubmit={handleUrlSubmit}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-[#FAFAFA] px-2 py-1 dark:border-white/10 dark:bg-slate-950/80"
        >
          <Globe className="h-3 w-3 shrink-0 text-slate-400" />
          <input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="http://localhost:5173"
            className="w-full bg-transparent text-[11px] text-slate-800 placeholder:text-slate-400 focus:outline-none dark:text-slate-200"
          />
        </form>

        <div className="flex shrink-0 items-center rounded-md border border-slate-200/90 bg-[#FAFAFA] p-0.5 text-[10px] dark:border-white/10 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setInteractMode('interact')}
            title="Forward clicks & wheel to page (hold Alt + wheel to scroll panel)"
            className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${
              interactMode === 'interact'
                ? 'bg-white font-medium text-neutral-900 shadow-2xs dark:bg-white/10 dark:text-white'
                : 'text-slate-500'
            }`}
          >
            <MousePointerClick className="h-2.5 w-2.5" />
            Click
          </button>
          <button
            type="button"
            onClick={() => setInteractMode('annotate')}
            title="Draw visual annotations (wheel scrolls preview panel)"
            className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${
              interactMode === 'annotate'
                ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                : 'text-slate-500'
            }`}
          >
            <Crosshair className="h-2.5 w-2.5" />
            Draw
          </button>
        </div>

        {viewportFrame && (
          <button
            type="button"
            onClick={() =>
              setPreviewScale((s) => (s === 'fit' ? 'actual' : 'fit'))
            }
            className="shrink-0 rounded-md border border-slate-200/90 bg-[#FAFAFA] px-1.5 py-0.5 font-mono text-[10px] text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-white/10"
            title="Toggle between Fit-to-pane and scrollable 100% viewport"
          >
            {previewScale === 'fit' ? 'Fit' : '100%'}
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            if (bot.cdp_connected) {
              onBrowserInteract({ action: 'reload' })
            } else {
              setReloadKey((k) => k + 1)
            }
          }}
          className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-white/5"
          title="Reload preview"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onHidePanel}
          className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-white/5"
          title="Hide right panel"
        >
          <PanelRightClose className="h-3.5 w-3.5" />
        </button>
      </div>

      <div
        ref={viewportRef}
        tabIndex={0}
        onKeyDown={handleCdpKeyDown}
        className={`relative flex min-h-0 flex-1 overflow-auto bg-zinc-100 outline-none dark:bg-[#09090B] ${
          previewScale === 'actual' && viewportFrame
            ? 'items-start justify-start p-3'
            : 'items-center justify-center'
        }`}
      >
        {viewportFrame ? (
          <div
            className={
              previewScale === 'actual'
                ? 'relative aspect-[16/10] w-[1024px] shrink-0'
                : 'relative aspect-[16/10] max-h-full w-full'
            }
          >
            <img
              src={viewportFrame}
              alt={`${bot.name} CDP viewport`}
              onClick={handleCdpClick}
              onWheel={handleCdpWheel}
              draggable={false}
              className={`h-full w-full select-none object-fill ${
                interactMode === 'interact'
                  ? 'cursor-pointer'
                  : 'cursor-crosshair'
              }`}
            />
            <AnnotationCanvas
              active={interactMode === 'annotate'}
              annotations={bot.annotations}
              botHighlights={bot.bot_highlights ?? []}
              onClearHighlights={onClearHighlights}
              onSubmit={(rect, note) =>
                onSendAnnotation(rect, note, bot.preview_url)
              }
            />
          </div>
        ) : hasLiveUrl ? (
          <div className="relative h-full min-h-[320px] w-full">
            <iframe
              key={`${bot.preview_url}-${reloadKey}`}
              src={bot.preview_url}
              title={bot.name}
              className="h-full w-full border-0 bg-white"
            />
            <AnnotationCanvas
              active={interactMode === 'annotate'}
              annotations={bot.annotations}
              botHighlights={bot.bot_highlights ?? []}
              onClearHighlights={onClearHighlights}
              onSubmit={(rect, note) =>
                onSendAnnotation(rect, note, bot.preview_url)
              }
            />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 px-6 text-center text-zinc-400">
            <Globe className="h-8 w-8 opacity-40" />
            <p className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
              Attach a Live Preview URL
            </p>
            <p className="max-w-xs text-[11px] text-zinc-500">
              Enter your local dev server URL above (e.g.{' '}
              <code>http://localhost:5173</code>) to inspect and draw visual
              annotations straight into the AI chat.
            </p>
          </div>
        )}
      </div>
    </>
  )
}
