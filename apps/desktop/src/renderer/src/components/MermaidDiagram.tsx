import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Check,
  Code2,
  Copy,
  Eye,
  Maximize2,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'

const SVG_CACHE_MAX = 64
const svgCache = new Map<string, string>()

function getCachedSvg(key: string): string | undefined {
  const hit = svgCache.get(key)
  if (hit !== undefined) {
    svgCache.delete(key)
    svgCache.set(key, hit)
  }
  return hit
}

function setCachedSvg(key: string, svg: string): void {
  svgCache.set(key, svg)
  while (svgCache.size > SVG_CACHE_MAX) {
    const oldest = svgCache.keys().next().value
    if (oldest === undefined) break
    svgCache.delete(oldest)
  }
}

let mermaidLoader: Promise<typeof import('mermaid').default> | null = null
let lastInitTheme: 'light' | 'dark' | null = null
let renderSerial = 0

async function loadMermaid(isDark: boolean) {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid').then((m) => m.default)
  }
  const mermaid = await mermaidLoader
  const themeKey: 'light' | 'dark' = isDark ? 'dark' : 'light'
  if (lastInitTheme !== themeKey) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: isDark ? 'dark' : 'neutral',
      fontFamily:
        '-apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
      sequence: {
        useMaxWidth: false,
        diagramMarginX: 24,
        diagramMarginY: 16,
        actorMargin: 44,
        messageMargin: 36,
        boxMargin: 10,
        noteMargin: 12,
        mirrorActors: true,
        wrap: true
      },
      flowchart: {
        useMaxWidth: false,
        curve: 'basis'
      }
    })
    lastInitTheme = themeKey
  }
  return mermaid
}

function detectDiagramLabel(code: string): string {
  const first = code
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('%%'))
  if (!first) return 'MERMAID'
  if (/^sequenceDiagram\b/i.test(first)) return 'SEQUENCE DIAGRAM'
  if (/^(flowchart|graph)\b/i.test(first)) return 'FLOWCHART'
  if (/^stateDiagram/i.test(first)) return 'STATE DIAGRAM'
  if (/^erDiagram\b/i.test(first)) return 'ER DIAGRAM'
  if (/^classDiagram\b/i.test(first)) return 'CLASS DIAGRAM'
  if (/^gantt\b/i.test(first)) return 'GANTT'
  if (/^pie\b/i.test(first)) return 'PIE CHART'
  return 'MERMAID'
}

function useIsDarkTheme(): boolean {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : false
  )

  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    const update = () => setIsDark(root.classList.contains('dark'))
    update()
    const observer = new MutationObserver(update)
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])

  return isDark
}

const MIN_ZOOM = 20
const MAX_ZOOM = 400

function clampZoom(z: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z)))
}

function parseSvgNaturalWidth(svgMarkup: string): number | null {
  const viewBox = svgMarkup.match(/viewBox\s*=\s*["'][\d.\s-]+\s+[\d.\s-]+\s+([\d.]+)\s+[\d.]+["']/i)
  if (viewBox) {
    const w = Number.parseFloat(viewBox[1])
    if (Number.isFinite(w) && w > 0) return w
  }
  const widthAttr = svgMarkup.match(/<svg[^>]*\bwidth\s*=\s*["']([\d.]+)(?:px)?["']/i)
  if (widthAttr) {
    const w = Number.parseFloat(widthAttr[1])
    if (Number.isFinite(w) && w > 0) return w
  }
  return null
}

function usePinchAndPan(
  ref: React.RefObject<HTMLDivElement | null>,
  enabled: boolean,
  onZoomChange: (updater: (prev: number) => number) => void
) {
  const dragRef = useRef<{
    active: boolean
    startX: number
    startY: number
    scrollLeft: number
    scrollTop: number
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 })

  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return

    const onWheel = (e: WheelEvent) => {
      // macOS trackpad pinch-to-zoom arrives as wheel with ctrlKey === true
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      e.stopPropagation()
      const factor = Math.exp(-e.deltaY * 0.01)
      onZoomChange((prev) => clampZoom(prev * factor))
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [ref, enabled, onZoomChange])

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const el = ref.current
    if (!el) return
    if (el.scrollWidth <= el.clientWidth + 2 && el.scrollHeight <= el.clientHeight + 2) {
      return
    }
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop
    }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }, [ref])

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return
    const el = ref.current
    if (!el) return
    el.scrollLeft = dragRef.current.scrollLeft - (e.clientX - dragRef.current.startX)
    el.scrollTop = dragRef.current.scrollTop - (e.clientY - dragRef.current.startY)
  }, [ref])

  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current.active = false
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId)
    } catch {
      // ignore if not captured
    }
  }, [])

  return { onPointerDown, onPointerMove, onPointerUp }
}

interface MermaidDiagramProps {
  code: string
}

export const MermaidDiagram: React.FC<MermaidDiagramProps> = React.memo(
  ({ code }) => {
    const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
    const isDark = useIsDarkTheme()
    const trimmed = code.trim()
    const cacheKey = `${isDark ? 'dark' : 'light'}:${trimmed}`

    const [svg, setSvg] = useState<string | null>(
      () => getCachedSvg(cacheKey) ?? null
    )
    const [renderError, setRenderError] = useState<string | null>(null)
    const [viewMode, setViewMode] = useState<'diagram' | 'code'>('diagram')
    const [zoom, setZoom] = useState<number>(100)
    const [autoFittedKey, setAutoFittedKey] = useState<string | null>(null)
    const [fullscreen, setFullscreen] = useState(false)
    const [copied, setCopied] = useState(false)

    const inlineViewportRef = useRef<HTMLDivElement | null>(null)
    const modalViewportRef = useRef<HTMLDivElement | null>(null)
    const [nearViewport, setNearViewport] = useState<boolean>(
      () =>
        Boolean(getCachedSvg(cacheKey)) ||
        typeof IntersectionObserver === 'undefined'
    )

    useEffect(() => {
      if (nearViewport) return
      const el = inlineViewportRef.current
      if (!el || typeof IntersectionObserver === 'undefined') {
        setNearViewport(true)
        return
      }
      const io = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            setNearViewport(true)
            io.disconnect()
          }
        },
        { rootMargin: '320px 0px' }
      )
      io.observe(el)
      return () => io.disconnect()
    }, [nearViewport])

    const diagramLabel = useMemo(() => detectDiagramLabel(trimmed), [trimmed])

    const inlinePan = usePinchAndPan(
      inlineViewportRef,
      Boolean(svg && viewMode === 'diagram'),
      setZoom
    )
    const modalPan = usePinchAndPan(modalViewportRef, Boolean(fullscreen && svg), setZoom)

    const fitToContainer = useCallback(
      (container: HTMLDivElement | null, markup: string | null) => {
        if (!container || !markup) return
        const naturalW = parseSvgNaturalWidth(markup)
        const availW = container.clientWidth - 32
        if (naturalW && availW > 120 && naturalW > availW) {
          setZoom(clampZoom((availW / naturalW) * 100))
        } else {
          setZoom(100)
        }
      },
      []
    )

    useEffect(() => {
      if (!svg || viewMode !== 'diagram' || autoFittedKey === cacheKey) return
      const id = window.requestAnimationFrame(() => {
        fitToContainer(inlineViewportRef.current, svg)
        setAutoFittedKey(cacheKey)
      })
      return () => window.cancelAnimationFrame(id)
    }, [svg, viewMode, cacheKey, autoFittedKey, fitToContainer])

    useEffect(() => {
      const cached = getCachedSvg(cacheKey)
      if (cached) {
        setSvg(cached)
        setRenderError(null)
        return
      }
      if (!trimmed) {
        setSvg(null)
        return
      }
      if (!nearViewport && !fullscreen) {
        return
      }

      let cancelled = false
      // Slight debounce prevents thrashing while a diagram is still streaming token-by-token
      const timer = window.setTimeout(async () => {
        try {
          const mermaid = await loadMermaid(isDark)
          const id = `flock-mmd-${reactId}-${++renderSerial}`
          const result = await mermaid.render(id, trimmed)
          if (cancelled) return
          setCachedSvg(cacheKey, result.svg)
          setSvg(result.svg)
          setRenderError(null)
        } catch (err) {
          if (cancelled) return
          const msg =
            err instanceof Error ? err.message : 'Unable to parse Mermaid diagram'
          setRenderError(msg)
        } finally {
          // Clean up any stray offscreen render node mermaid may leave behind on error
          document
            .querySelectorAll(`[id^="dflock-mmd-${reactId}"]`)
            .forEach((el) => el.remove())
        }
      }, 80)

      return () => {
        cancelled = true
        window.clearTimeout(timer)
      }
    }, [cacheKey, isDark, reactId, trimmed, nearViewport, fullscreen])

    useEffect(() => {
      if (!fullscreen) return
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setFullscreen(false)
      }
      window.addEventListener('keydown', onKey)
      return () => window.removeEventListener('keydown', onKey)
    }, [fullscreen])

    const handleCopy = () => {
      void navigator.clipboard?.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }

    const showCode = viewMode === 'code' || (!svg && Boolean(renderError))

    return (
      <>
        <div className="my-2 overflow-hidden rounded-xl border border-black/[0.08] bg-white dark:border-white/[0.09] dark:bg-[#0F0F12]">
          {/* Header toolbar */}
          <div className="flex items-center justify-between gap-2 border-b border-black/[0.06] bg-[#FAFAFA] px-3 py-1.5 text-[10.5px] text-neutral-500 dark:border-white/[0.06] dark:bg-[#141418] dark:text-neutral-400">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] font-medium tracking-wider uppercase text-neutral-500 dark:text-neutral-400">
                {diagramLabel}
              </span>
              {renderError && !svg && (
                <span
                  className="truncate text-[10px] text-amber-600 dark:text-amber-400"
                  title={renderError}
                >
                  · Syntax preview unavailable
                </span>
              )}
            </div>

            <div className="flex items-center gap-1">
              {svg && viewMode === 'diagram' && (
                <>
                  <button
                    type="button"
                    onClick={() => setZoom((z) => clampZoom(z - 15))}
                    className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                    title="Zoom out (or pinch)"
                  >
                    <ZoomOut className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom(100)}
                    className="rounded px-1 font-mono text-[10px] text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                    title="Reset zoom to 100%"
                  >
                    {zoom}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom((z) => clampZoom(z + 15))}
                    className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                    title="Zoom in (or pinch)"
                  >
                    <ZoomIn className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => fitToContainer(inlineViewportRef.current, svg)}
                    className="rounded px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                    title="Fit diagram width"
                  >
                    Fit
                  </button>
                  <button
                    type="button"
                    onClick={() => setFullscreen(true)}
                    className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                    title="Expand diagram fullscreen"
                  >
                    <Maximize2 className="h-3 w-3" />
                  </button>
                </>
              )}

              {svg && (
                <button
                  type="button"
                  onClick={() =>
                    setViewMode((m) => (m === 'diagram' ? 'code' : 'diagram'))
                  }
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                  title={showCode ? 'Show rendered diagram' : 'View Mermaid source'}
                >
                  {showCode ? (
                    <>
                      <Eye className="h-3 w-3" />
                      Diagram
                    </>
                  ) : (
                    <>
                      <Code2 className="h-3 w-3" />
                      Code
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={handleCopy}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
              >
                {copied ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-500" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Diagram / Code Body */}
          {showCode ? (
            <pre className="max-h-[420px] overflow-auto bg-[#FAFAFA] p-3 font-mono text-[11.5px] leading-relaxed text-neutral-800 dark:bg-[#0D0D10] dark:text-neutral-200">
              <code>{code}</code>
            </pre>
          ) : svg ? (
            <div
              ref={inlineViewportRef}
              onPointerDown={inlinePan.onPointerDown}
              onPointerMove={inlinePan.onPointerMove}
              onPointerUp={inlinePan.onPointerUp}
              onPointerCancel={inlinePan.onPointerUp}
              onDoubleClick={() => {
                if (zoom === 100) {
                  fitToContainer(inlineViewportRef.current, svg)
                } else {
                  setZoom(100)
                }
              }}
              title="Pinch to zoom · Drag to pan · Double-click to toggle Fit/100%"
              className="max-h-[560px] cursor-grab overflow-auto bg-white p-4 active:cursor-grabbing dark:bg-[#0F0F12]"
            >
              <div
                className="inline-block min-w-full"
                style={{ zoom: zoom / 100 } as React.CSSProperties}
                dangerouslySetInnerHTML={{ __html: svg }}
              />
            </div>
          ) : (
            <div className="flex items-center justify-center py-8 text-xs text-neutral-400 dark:text-neutral-500">
              Rendering diagram…
            </div>
          )}
        </div>

        {/* Fullscreen Lightbox Modal */}
        {fullscreen && svg && (
          <div
            onClick={() => setFullscreen(false)}
            className="fixed inset-0 z-50 flex flex-col bg-black/60 p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-black/[0.1] bg-white shadow-2xl dark:border-white/[0.12] dark:bg-[#0F0F12]"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-black/[0.07] px-4 py-2.5 dark:border-white/[0.08]">
                <span className="font-mono text-xs font-medium tracking-wider uppercase text-neutral-600 dark:text-neutral-300">
                  {diagramLabel}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setZoom((z) => clampZoom(z - 20))}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-black/[0.08] text-neutral-600 hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                    title="Zoom out (or pinch)"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom(100)}
                    className="rounded-lg border border-black/[0.08] px-2 py-1 font-mono text-[11px] text-neutral-600 hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                    title="Reset zoom to 100%"
                  >
                    {zoom}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom((z) => clampZoom(z + 20))}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-black/[0.08] text-neutral-600 hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                    title="Zoom in (or pinch)"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => fitToContainer(modalViewportRef.current, svg)}
                    className="rounded-lg border border-black/[0.08] px-2 py-1 font-mono text-[11px] text-neutral-600 hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                    title="Fit diagram width"
                  >
                    Fit
                  </button>
                  <button
                    type="button"
                    onClick={() => setFullscreen(false)}
                    className="ml-1 flex h-7 w-7 items-center justify-center rounded-lg text-neutral-500 hover:bg-black/[0.06] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-white"
                    title="Close (Esc)"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div
                ref={modalViewportRef}
                onPointerDown={modalPan.onPointerDown}
                onPointerMove={modalPan.onPointerMove}
                onPointerUp={modalPan.onPointerUp}
                onPointerCancel={modalPan.onPointerUp}
                onDoubleClick={() => {
                  if (zoom === 100) {
                    fitToContainer(modalViewportRef.current, svg)
                  } else {
                    setZoom(100)
                  }
                }}
                className="min-h-0 flex-1 cursor-grab overflow-auto p-6 active:cursor-grabbing"
              >
                <div
                  className="inline-block min-w-full"
                  style={{ zoom: zoom / 100 } as React.CSSProperties}
                  dangerouslySetInnerHTML={{ __html: svg }}
                />
              </div>
            </div>
          </div>
        )}
      </>
    )
  }
)
MermaidDiagram.displayName = 'MermaidDiagram'
