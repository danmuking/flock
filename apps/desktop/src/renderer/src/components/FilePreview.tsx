import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import { MermaidDiagram } from './MermaidDiagram'
import { Download, Minus, Plus, RotateCcw, Search } from 'lucide-react'

export type PreviewModeKind = 'markdown' | 'image' | 'svg' | 'pdf' | 'csv' | 'html'

export function detectRichPreviewKind(
  path: string,
  fileKind?: 'text' | 'image' | 'pdf'
): PreviewModeKind | null {
  if (fileKind === 'image') return 'image'
  if (fileKind === 'pdf') return 'pdf'
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'md' || ext === 'mdx') return 'markdown'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'svg') return 'svg'
  if (ext === 'csv' || ext === 'tsv') return 'csv'
  if (ext === 'pdf') return 'pdf'
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'ico', 'bmp', 'avif'].includes(ext)) {
    return 'image'
  }
  return null
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function sanitizeHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<(iframe|object|embed|form)[\s\S]*?>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(iframe|object|embed|meta|base)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/href\s*=\s*(['"])\s*javascript:[^'"]*\1/gi, 'href="#"')
    .replace(/src\s*=\s*(['"])\s*javascript:[^'"]*\1/gi, '')
}

function parseDelimited(text: string, delimiter: ',' | '\t'): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(field)
      field = ''
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  // Drop trailing blank line
  while (
    rows.length > 0 &&
    rows[rows.length - 1].length === 1 &&
    rows[rows.length - 1][0] === ''
  ) {
    rows.pop()
  }
  return rows
}

function base64ToBlobUrl(b64: string, mime: string): string {
  const bin = window.atob(b64)
  const len = bin.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  const blob = new Blob([bytes], { type: mime })
  return URL.createObjectURL(blob)
}

const LARGE_MARKDOWN_BYTES = 400_000
const CSV_PAGE_SIZE = 200

interface FilePreviewProps {
  path: string
  content: string
  previewKind: PreviewModeKind
  mimeType?: string
  sizeBytes: number
}

export const FilePreview: React.FC<FilePreviewProps> = React.memo(({
  path,
  content,
  previewKind,
  mimeType,
  sizeBytes
}) => {
  const [zoom, setZoom] = useState<'fit' | number>('fit')
  const [imgMeta, setImgMeta] = useState<{ w: number; h: number } | null>(null)
  const [tableQuery, setTableQuery] = useState('')
  const [visibleRowLimit, setVisibleRowLimit] = useState(CSV_PAGE_SIZE)
  const [renderFullMarkdown, setRenderFullMarkdown] = useState(false)
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)
  const [htmlReloadKey, setHtmlReloadKey] = useState(0)
  const imageCanvasRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{
    active: boolean
    startX: number
    startY: number
    scrollLeft: number
    scrollTop: number
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 })

  useEffect(() => {
    setZoom('fit')
    setImgMeta(null)
    setTableQuery('')
    setVisibleRowLimit(CSV_PAGE_SIZE)
    setRenderFullMarkdown(false)
  }, [path])

  useEffect(() => {
    if (previewKind !== 'image' && previewKind !== 'svg') return
    const el = imageCanvasRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      e.stopPropagation()
      const factor = Math.exp(-e.deltaY * 0.01)
      setZoom((prev) => {
        const base = typeof prev === 'number' ? prev : 100
        return Math.max(20, Math.min(500, Math.round(base * factor)))
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [previewKind, path])

  const handleImagePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      const el = imageCanvasRef.current
      if (!el) return
      if (
        el.scrollWidth <= el.clientWidth + 2 &&
        el.scrollHeight <= el.clientHeight + 2
      ) {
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
    },
    []
  )

  const handleImagePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current.active) return
      const el = imageCanvasRef.current
      if (!el) return
      el.scrollLeft =
        dragRef.current.scrollLeft - (e.clientX - dragRef.current.startX)
      el.scrollTop =
        dragRef.current.scrollTop - (e.clientY - dragRef.current.startY)
    },
    []
  )

  const handleImagePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      dragRef.current.active = false
      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId)
      } catch {
        // ignore if not captured
      }
    },
    []
  )

  useEffect(() => {
    setVisibleRowLimit(CSV_PAGE_SIZE)
  }, [tableQuery])

  useEffect(() => {
    if (previewKind !== 'pdf' || !content) {
      setPdfUrl(null)
      return
    }
    try {
      const url = base64ToBlobUrl(content, mimeType || 'application/pdf')
      setPdfUrl(url)
      return () => URL.revokeObjectURL(url)
    } catch {
      setPdfUrl(null)
      return undefined
    }
  }, [previewKind, content, mimeType])

  const isMarkdownTruncated =
    previewKind === 'markdown' &&
    !renderFullMarkdown &&
    content.length > LARGE_MARKDOWN_BYTES

  const markdownSegments = useMemo(() => {
    if (previewKind !== 'markdown') return []
    const source = isMarkdownTruncated
      ? content.slice(0, LARGE_MARKDOWN_BYTES)
      : content
    const segments: (
      | { type: 'html'; html: string }
      | { type: 'mermaid'; code: string }
    )[] = []
    const regex = /```mermaid[ \t]*\r?\n([\s\S]*?)```/gi
    let lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = regex.exec(source)) !== null) {
      if (match.index > lastIndex) {
        const chunk = source.slice(lastIndex, match.index)
        const raw = marked.parse(chunk, { gfm: true, breaks: true })
        segments.push({
          type: 'html',
          html: sanitizeHtml(typeof raw === 'string' ? raw : '')
        })
      }
      segments.push({ type: 'mermaid', code: match[1] })
      lastIndex = regex.lastIndex
    }
    if (lastIndex < source.length) {
      const tail = source.slice(lastIndex)
      const raw = marked.parse(tail, { gfm: true, breaks: true })
      segments.push({
        type: 'html',
        html: sanitizeHtml(typeof raw === 'string' ? raw : '')
      })
    }
    return segments
  }, [previewKind, content, isMarkdownTruncated])

  const tableData = useMemo(() => {
    if (previewKind !== 'csv') return null
    const isTsv = path.toLowerCase().endsWith('.tsv')
    const allRows = parseDelimited(content, isTsv ? '\t' : ',')
    if (allRows.length === 0) return { headers: [] as string[], rows: [] as string[][] }
    const [headers, ...body] = allRows
    return { headers, rows: body }
  }, [previewKind, content, path])

  const filteredRows = useMemo(() => {
    if (!tableData) return []
    const q = tableQuery.trim().toLowerCase()
    if (!q) return tableData.rows
    return tableData.rows.filter((r) =>
      r.some((cell) => cell.toLowerCase().includes(q))
    )
  }, [tableData, tableQuery])

  // 1. Markdown Preview
  if (previewKind === 'markdown') {
    return (
      <div className="h-full overflow-y-auto bg-white px-6 py-5 dark:bg-[#09090B]">
        {isMarkdownTruncated && (
          <div className="mx-auto mb-4 flex max-w-3xl items-center justify-between gap-2 rounded-lg border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <span>
              Large Markdown file ({formatFileSize(sizeBytes)}) — showing first{' '}
              {formatFileSize(LARGE_MARKDOWN_BYTES)} for smooth scrolling.
            </span>
            <button
              type="button"
              onClick={() => setRenderFullMarkdown(true)}
              className="shrink-0 rounded-md border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-100"
            >
              Render full document
            </button>
          </div>
        )}
        <article className="flock-markdown mx-auto max-w-3xl text-[13.5px] leading-7 text-neutral-800 dark:text-neutral-200 [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-neutral-300 [&_blockquote]:pl-3.5 [&_blockquote]:text-neutral-500 dark:[&_blockquote]:border-neutral-700 dark:[&_blockquote]:text-neutral-400 [&_code]:rounded [&_code]:bg-black/[0.05] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] dark:[&_code]:bg-white/[0.08] [&_h1]:mb-3 [&_h1]:border-b [&_h1]:border-black/[0.07] [&_h1]:pb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h1]:text-neutral-950 dark:[&_h1]:border-white/[0.08] dark:[&_h1]:text-neutral-50 [&_h2]:mb-2 [&_h2]:mt-6 [&_h2]:border-b [&_h2]:border-black/[0.06] [&_h2]:pb-1.5 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-neutral-950 dark:[&_h2]:border-white/[0.08] dark:[&_h2]:text-neutral-50 [&_h3]:mb-1.5 [&_h3]:mt-4 [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-neutral-900 dark:[&_h3]:text-neutral-100 [&_hr]:my-5 [&_hr]:border-black/[0.08] dark:[&_hr]:border-white/[0.08] [&_li]:my-0.5 [&_ol]:my-2.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2.5 [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-black/[0.06] [&_pre]:bg-[#FAFAFA] [&_pre]:p-3.5 [&_pre]:text-[12px] [&_pre]:leading-relaxed dark:[&_pre]:border-white/[0.08] dark:[&_pre]:bg-[#0F0F12] [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_table]:text-xs [&_td]:border [&_td]:border-black/[0.08] [&_td]:px-2.5 [&_td]:py-1.5 dark:[&_td]:border-white/[0.08] [&_th]:border [&_th]:border-black/[0.08] [&_th]:bg-[#FAFAFA] [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold dark:[&_th]:border-white/[0.08] dark:[&_th]:bg-[#0F0F12] [&_ul]:my-2.5 [&_ul]:list-disc [&_ul]:pl-5">
          {markdownSegments.map((seg, i) =>
            seg.type === 'mermaid' ? (
              <MermaidDiagram key={i} code={seg.code} />
            ) : (
              <div key={i} dangerouslySetInnerHTML={{ __html: seg.html }} />
            )
          )}
        </article>
      </div>
    )
  }

  // 1b. Sandboxed HTML Preview
  if (previewKind === 'html') {
    return (
      <div className="flex h-full flex-col bg-white dark:bg-[#09090B]">
        <div className="flex h-8 shrink-0 items-center justify-between border-b border-black/[0.06] bg-[#FAFAFA] px-3 text-[11px] text-neutral-500 dark:border-white/[0.06] dark:bg-[#0F0F12] dark:text-neutral-400">
          <div className="flex items-center gap-2 font-mono text-[10px]">
            <span>text/html</span>
            <span>{formatFileSize(sizeBytes)}</span>
            <span className="rounded bg-black/[0.05] px-1.5 py-0.5 text-[9.5px] text-neutral-500 dark:bg-white/[0.07] dark:text-neutral-400">
              sandbox
            </span>
          </div>
          <button
            type="button"
            onClick={() => setHtmlReloadKey((k) => k + 1)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] transition-colors hover:bg-black/[0.06] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
            title="Reload HTML preview"
          >
            <RotateCcw className="h-3 w-3" />
            Reload
          </button>
        </div>
        <iframe
          key={`${path}:${htmlReloadKey}`}
          title={`HTML preview: ${path}`}
          srcDoc={content}
          sandbox="allow-scripts"
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      </div>
    )
  }

  // 2. Image & SVG Preview
  if (previewKind === 'image' || previewKind === 'svg') {
    const src =
      previewKind === 'svg'
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`
        : `data:${mimeType || 'image/png'};base64,${content}`

    const numericZoom = typeof zoom === 'number' ? zoom : 100

    return (
      <div className="flex h-full flex-col bg-white dark:bg-[#09090B]">
        {/* Zoom toolbar */}
        <div className="flex h-8 shrink-0 items-center justify-between border-b border-black/[0.06] bg-[#FAFAFA] px-3 text-[11px] text-neutral-500 dark:border-white/[0.06] dark:bg-[#0F0F12] dark:text-neutral-400">
          <div className="flex items-center gap-2 font-mono text-[10px]">
            <span>{mimeType || (previewKind === 'svg' ? 'image/svg+xml' : 'image')}</span>
            {imgMeta && (
              <span>
                {imgMeta.w} × {imgMeta.h}
              </span>
            )}
            <span>{formatFileSize(sizeBytes)}</span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setZoom(Math.max(25, numericZoom - 25))}
              className="rounded p-1 hover:bg-black/[0.06] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
              title="Zoom out"
            >
              <Minus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => setZoom('fit')}
              className="rounded px-1.5 py-0.5 font-mono text-[10px] hover:bg-black/[0.06] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
              title="Fit to viewport"
            >
              {zoom === 'fit' ? 'Fit' : `${zoom}%`}
            </button>
            <button
              type="button"
              onClick={() => setZoom(Math.min(400, numericZoom + 25))}
              className="rounded p-1 hover:bg-black/[0.06] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
              title="Zoom in"
            >
              <Plus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(100)}
              className="rounded p-1 hover:bg-black/[0.06] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
              title="Actual size (100%)"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Checkerboard image canvas */}
        <div
          ref={imageCanvasRef}
          onPointerDown={handleImagePointerDown}
          onPointerMove={handleImagePointerMove}
          onPointerUp={handleImagePointerUp}
          onPointerCancel={handleImagePointerUp}
          onDoubleClick={() => setZoom((z) => (z === 'fit' ? 100 : 'fit'))}
          title="Pinch to zoom · Drag to pan · Double-click to toggle Fit/100%"
          className={`flex min-h-0 flex-1 overflow-auto p-6 ${
            zoom === 'fit'
              ? 'items-center justify-center'
              : 'cursor-grab items-start justify-start active:cursor-grabbing'
          }`}
          style={{
            backgroundImage:
              'linear-gradient(45deg, rgba(128,128,128,0.08) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.08) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.08) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.08) 75%)',
            backgroundSize: '16px 16px',
            backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px'
          }}
        >
          <img
            src={src}
            alt={path}
            draggable={false}
            onLoad={(e) => {
              const el = e.currentTarget
              if (el.naturalWidth > 0) {
                setImgMeta({ w: el.naturalWidth, h: el.naturalHeight })
              }
            }}
            style={
              zoom === 'fit'
                ? undefined
                : { width: imgMeta ? `${(imgMeta.w * zoom) / 100}px` : `${zoom}%` }
            }
            className={
              zoom === 'fit'
                ? 'max-h-full max-w-full select-none rounded-md object-contain shadow-xs'
                : 'max-w-none select-none rounded-md shadow-xs'
            }
          />
        </div>
      </div>
    )
  }

  // 3. PDF Preview
  if (previewKind === 'pdf') {
    const fileName = path.split('/').pop() || 'document.pdf'
    return (
      <div className="flex h-full flex-col bg-white dark:bg-[#09090B]">
        <div className="flex h-8 shrink-0 items-center justify-between border-b border-black/[0.06] bg-[#FAFAFA] px-3 font-mono text-[10px] text-neutral-500 dark:border-white/[0.06] dark:bg-[#0F0F12] dark:text-neutral-400">
          <span>PDF · {formatFileSize(sizeBytes)}</span>
          {pdfUrl && (
            <a
              href={pdfUrl}
              download={fileName}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[11px] font-medium text-neutral-700 hover:bg-black/[0.06] dark:text-neutral-200 dark:hover:bg-white/[0.08]"
            >
              <Download className="h-3 w-3" />
              Download
            </a>
          )}
        </div>
        {pdfUrl ? (
          <iframe
            src={pdfUrl}
            title={path}
            className="min-h-0 flex-1 w-full border-0 bg-neutral-100 dark:bg-[#09090B]"
          />
        ) : (
          <div className="flex flex-1 items-center justify-center text-xs text-neutral-400">
            Unable to render PDF preview.
          </div>
        )}
      </div>
    )
  }

  // 4. CSV / TSV Table Preview
  const headers = tableData?.headers ?? []
  return (
    <div className="flex h-full flex-col bg-white dark:bg-[#09090B]">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] bg-[#FAFAFA] px-3 dark:border-white/[0.06] dark:bg-[#0F0F12]">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Search className="h-3 w-3 shrink-0 text-neutral-400" />
          <input
            value={tableQuery}
            onChange={(e) => setTableQuery(e.target.value)}
            placeholder="Filter rows…"
            className="min-w-0 flex-1 bg-transparent text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
          />
        </div>
        <span className="shrink-0 font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
          {filteredRows.length} rows · {headers.length} cols
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {headers.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-neutral-400">
            Empty table
          </div>
        ) : (
          <table className="w-full border-collapse text-left font-mono text-[11.5px]">
            <thead className="sticky top-0 z-10 bg-[#FAFAFA] dark:bg-[#0F0F12]">
              <tr>
                <th className="w-10 border-b border-r border-black/[0.07] px-2 py-1.5 text-right text-[10px] font-normal text-neutral-400 dark:border-white/[0.08] dark:text-neutral-500">
                  #
                </th>
                {headers.map((h, i) => (
                  <th
                    key={i}
                    className="whitespace-nowrap border-b border-r border-black/[0.07] px-2.5 py-1.5 font-semibold text-neutral-800 dark:border-white/[0.08] dark:text-neutral-200"
                  >
                    {h || `Col ${i + 1}`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRows.slice(0, visibleRowLimit).map((row, rIdx) => (
                <tr
                  key={rIdx}
                  className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                >
                  <td className="border-b border-r border-black/[0.05] bg-[#FAFAFA]/60 px-2 py-1 text-right text-[10px] text-neutral-400 dark:border-white/[0.06] dark:bg-[#0F0F12]/60 dark:text-neutral-500">
                    {rIdx + 1}
                  </td>
                  {headers.map((_, cIdx) => (
                    <td
                      key={cIdx}
                      className="max-w-xs truncate border-b border-r border-black/[0.05] px-2.5 py-1 text-neutral-700 dark:border-white/[0.06] dark:text-neutral-300"
                      title={row[cIdx] ?? ''}
                    >
                      {row[cIdx] ?? ''}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {filteredRows.length > visibleRowLimit && (
          <div className="flex items-center justify-center gap-3 border-t border-black/[0.06] bg-[#FAFAFA] px-3 py-2 text-xs text-neutral-500 dark:border-white/[0.06] dark:bg-[#0F0F12] dark:text-neutral-400">
            <span>
              Showing {visibleRowLimit} of {filteredRows.length} rows
            </span>
            <button
              type="button"
              onClick={() =>
                setVisibleRowLimit((prev) => prev + CSV_PAGE_SIZE)
              }
              className="rounded-md border border-black/[0.1] bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-800 hover:bg-neutral-50 dark:border-white/[0.12] dark:bg-[#141417] dark:text-neutral-100 dark:hover:bg-white/[0.08]"
            >
              Load {Math.min(CSV_PAGE_SIZE, filteredRows.length - visibleRowLimit)}{' '}
              more
            </button>
          </div>
        )}
      </div>
    </div>
  )
})
