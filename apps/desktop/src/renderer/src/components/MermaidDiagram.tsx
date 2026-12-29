import React, { useEffect, useId, useMemo, useState } from 'react'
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
    const [fullscreen, setFullscreen] = useState(false)
    const [copied, setCopied] = useState(false)

    const diagramLabel = useMemo(() => detectDiagramLabel(trimmed), [trimmed])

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
    }, [cacheKey, isDark, reactId, trimmed])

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
                    onClick={() => setZoom((z) => Math.max(50, z - 15))}
                    className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                    title="Zoom out"
                  >
                    <ZoomOut className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom(100)}
                    className="rounded px-1 font-mono text-[10px] text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                    title="Reset zoom"
                  >
                    {zoom}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom((z) => Math.min(200, z + 15))}
                    className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                    title="Zoom in"
                  >
                    <ZoomIn className="h-3 w-3" />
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
            <div className="max-h-[560px] overflow-auto bg-white p-4 dark:bg-[#0F0F12]">
              <div
                className="inline-block min-w-full origin-top-left transition-transform"
                style={
                  zoom === 100
                    ? undefined
                    : { transform: `scale(${zoom / 100})` }
                }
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
            className="fixed inset-0 z-50 flex flex-col bg-black/60 p-6 backdrop-blur-xs"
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
                    onClick={() => setZoom((z) => Math.max(40, z - 20))}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-black/[0.08] text-neutral-600 hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                    title="Zoom out"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom(100)}
                    className="rounded-lg border border-black/[0.08] px-2 py-1 font-mono text-[11px] text-neutral-600 hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                  >
                    {zoom}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom((z) => Math.min(250, z + 20))}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-black/[0.08] text-neutral-600 hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                    title="Zoom in"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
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
              <div className="min-h-0 flex-1 overflow-auto p-6">
                <div
                  className="inline-block min-w-full origin-top-left transition-transform"
                  style={
                    zoom === 100
                      ? undefined
                      : { transform: `scale(${zoom / 100})` }
                  }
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
