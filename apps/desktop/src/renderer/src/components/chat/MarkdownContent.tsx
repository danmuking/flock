import React, { Suspense, useMemo, useState } from 'react'
import { Check, Copy, Eye, Hash, Loader2, WrapText } from 'lucide-react'
import { renderCachedMarkdownHtml, splitMarkdownBlocks } from './markdownUtils'
import { formatCodeLangLabel, highlightCode } from './codeHighlight'

const MermaidDiagram = React.lazy(() =>
  import('../MermaidDiagram').then((m) => ({ default: m.MermaidDiagram }))
)

const LARGE_CODE_LINE_THRESHOLD = 120
const LARGE_CODE_CHAR_THRESHOLD = 6000
const COLLAPSED_PREVIEW_LINES = 60

const NO_DEFAULT_LINE_NUM_LANGS = new Set([
  'bash',
  'sh',
  'zsh',
  'shell',
  'console',
  'diff',
  'patch',
  'text',
  'txt',
  'plaintext',
  ''
])

function tableElementToTsv(table: HTMLTableElement): string {
  const rows = Array.from(table.querySelectorAll('tr'))
  return rows
    .map((tr) =>
      Array.from(tr.querySelectorAll('th, td'))
        .map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim())
        .join('\t')
    )
    .join('\n')
}

const CopyableCodeBlock: React.FC<{
  code: string
  lang?: string
  unclosed?: boolean
}> = ({ code, lang, unclosed }) => {
  const cleanLang = (lang ?? '').trim().toLowerCase()
  const isPreviewable =
    cleanLang === 'html' || cleanLang === 'htm' || cleanLang === 'svg'

  const lines = useMemo(() => code.split('\n'), [code])
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [wrapLines, setWrapLines] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const [showLineNumbers, setShowLineNumbers] = useState(
    () =>
      lines.length >= 4 && !NO_DEFAULT_LINE_NUM_LANGS.has(cleanLang)
  )

  const isLarge =
    lines.length > LARGE_CODE_LINE_THRESHOLD ||
    code.length > LARGE_CODE_CHAR_THRESHOLD
  const displayCode = useMemo(() => {
    if (!isLarge || expanded) return code
    const preview = lines.slice(0, COLLAPSED_PREVIEW_LINES).join('\n')
    return preview.length > 3200 ? `${preview.slice(0, 3200)}\n…` : preview
  }, [code, isLarge, expanded, lines])

  const displayLineCount = useMemo(
    () => displayCode.split('\n').length,
    [displayCode]
  )
  const highlighted = useMemo(
    () => highlightCode(displayCode, lang),
    [displayCode, lang]
  )
  const langLabel = useMemo(() => formatCodeLangLabel(lang), [lang])

  const previewSrcDoc = useMemo(() => {
    if (!showPreview || !isPreviewable) return ''
    if (cleanLang === 'svg') {
      return `<!doctype html><html><body style="margin:0;padding:16px;display:flex;align-items:center;justify-content:center;background:#fff;">${code}</body></html>`
    }
    return code
  }, [showPreview, isPreviewable, cleanLang, code])

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="my-2.5 min-w-0 max-w-full overflow-hidden rounded-lg border border-black/[0.08] bg-[#FAFAFA] dark:border-white/[0.09] dark:bg-[#111114]">
      <div className="flex items-center justify-between border-b border-black/[0.06] bg-black/[0.02] px-3 py-1.5 text-[10.5px] text-neutral-500 dark:border-white/[0.06] dark:bg-white/[0.025] dark:text-neutral-400">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10.5px] font-medium tracking-wide text-neutral-600 dark:text-neutral-300">
            {langLabel}
          </span>
          {unclosed && (
            <span className="inline-flex items-center gap-1 rounded bg-sky-500/10 px-1.5 py-0.5 text-[9.5px] font-medium text-sky-600 dark:text-sky-400">
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
              streaming…
            </span>
          )}
          {(isLarge || lines.length >= 8) && (
            <span className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono text-[9.5px] text-neutral-500 dark:bg-white/[0.06] dark:text-neutral-400">
              {lines.length} lines
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {isPreviewable && !unclosed && (
            <button
              type="button"
              onClick={() => setShowPreview((v) => !v)}
              title={showPreview ? 'Show source' : 'Preview HTML / SVG'}
              className={`flock-press inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium transition-colors ${
                showPreview
                  ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100'
              }`}
            >
              <Eye className="h-2.5 w-2.5" />
              Preview
            </button>
          )}
          {lines.length >= 2 && !showPreview && (
            <button
              type="button"
              onClick={() => setShowLineNumbers((v) => !v)}
              title={showLineNumbers ? 'Hide line numbers' : 'Show line numbers'}
              className={`flock-press inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium transition-colors ${
                showLineNumbers
                  ? 'bg-black/[0.08] text-neutral-900 dark:bg-white/[0.12] dark:text-white'
                  : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100'
              }`}
            >
              <Hash className="h-2.5 w-2.5" />
            </button>
          )}
          {!showPreview && (
            <button
              type="button"
              onClick={() => setWrapLines((v) => !v)}
              title={wrapLines ? 'Disable line wrap' : 'Wrap long lines'}
              className={`flock-press inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium transition-colors ${
                wrapLines
                  ? 'bg-black/[0.08] text-neutral-900 dark:bg-white/[0.12] dark:text-white'
                  : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100'
              }`}
            >
              <WrapText className="h-2.5 w-2.5" />
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="flock-press inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
          >
            {copied ? (
              <>
                <Check className="flock-copy-pop h-2.5 w-2.5 text-emerald-500" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-2.5 w-2.5" />
                Copy
              </>
            )}
          </button>
        </div>
      </div>

      {showPreview && isPreviewable ? (
        <iframe
          sandbox=""
          srcDoc={previewSrcDoc}
          title={`${langLabel} preview`}
          className="flock-fade-up h-64 w-full border-0 bg-white"
        />
      ) : (
        <div className="flex max-w-full overflow-x-auto">
          {showLineNumbers && !wrapLines && (
            <div
              aria-hidden="true"
              className="select-none border-r border-black/[0.05] bg-black/[0.015] py-3 pl-3 pr-2.5 text-right font-mono text-[var(--chat-code-size,12.5px)] leading-[1.6] text-neutral-400 dark:border-white/[0.06] dark:bg-white/[0.015] dark:text-neutral-600"
            >
              {Array.from({ length: displayLineCount }, (_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
          )}
          <pre
            className={`min-w-0 flex-1 px-3.5 py-3 font-mono text-[var(--chat-code-size,12.5px)] leading-[1.6] text-neutral-800 dark:text-neutral-200 ${
              wrapLines
                ? 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]'
                : 'overflow-x-visible'
            }`}
          >
            <code dangerouslySetInnerHTML={{ __html: highlighted.html }} />
          </pre>
        </div>
      )}

      {isLarge && !showPreview && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-center border-t border-black/[0.06] bg-black/[0.02] py-1.5 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:border-white/[0.06] dark:bg-white/[0.02] dark:text-neutral-300 dark:hover:bg-white/[0.06] dark:hover:text-white"
        >
          {expanded
            ? '收起代码块'
            : `展开全部（共 ${lines.length} 行）`}
        </button>
      )}
    </div>
  )
}

export const MarkdownContent: React.FC<{
  text: string
  onOpenArtifact?: (target: string) => void
}> = React.memo(({ text, onOpenArtifact }) => {
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text])
  const annotateArtifacts = Boolean(onOpenArtifact)

  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const targetEl = e.target as HTMLElement | null
    if (!targetEl) return

    const copyBtn = targetEl.closest(
      'button[data-copy-table="1"]'
    ) as HTMLButtonElement | null
    if (copyBtn) {
      e.preventDefault()
      const table = copyBtn
        .closest('.flock-table-wrap')
        ?.querySelector('table') as HTMLTableElement | null
      if (table) {
        void navigator.clipboard?.writeText(tableElementToTsv(table))
        copyBtn.textContent = 'Copied'
        window.setTimeout(() => {
          copyBtn.textContent = 'Copy'
        }, 1400)
      }
      return
    }

    if (!onOpenArtifact) return
    const anchor = targetEl.closest('a[href]') as HTMLAnchorElement | null
    if (anchor) {
      const href = anchor.getAttribute('href')?.trim()
      if (href && href !== '#') {
        e.preventDefault()
        onOpenArtifact(href)
      }
      return
    }
    const codeEl = targetEl.closest(
      'code[data-artifact-target]'
    ) as HTMLElement | null
    if (codeEl && !codeEl.closest('pre')) {
      const target = codeEl.getAttribute('data-artifact-target')?.trim()
      if (target) {
        e.preventDefault()
        onOpenArtifact(target)
      }
    }
  }

  if (blocks.length === 0) {
    return (
      <p className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {text}
      </p>
    )
  }

  return (
    <div
      onClick={handleContainerClick}
      className="flex min-w-0 max-w-full flex-col gap-1"
    >
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          if (
            (block.lang ?? '').trim().toLowerCase() === 'mermaid' &&
            !block.unclosed
          ) {
            return (
              <Suspense
                key={idx}
                fallback={
                  <div className="my-2 flex items-center gap-2 rounded-lg border border-black/[0.06] bg-[#FAFAFA] px-3 py-2 text-[11px] text-neutral-500 dark:border-white/[0.08] dark:bg-[#0F0F12]">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Rendering diagram…
                  </div>
                }
              >
                <MermaidDiagram code={block.content} />
              </Suspense>
            )
          }
          return (
            <CopyableCodeBlock
              key={idx}
              code={block.content}
              lang={block.lang}
              unclosed={block.unclosed}
            />
          )
        }
        const annotated = renderCachedMarkdownHtml(
          block.content,
          annotateArtifacts
        )
        return (
          <div
            key={idx}
            className="flock-md-prose min-w-0 max-w-full break-words text-[var(--chat-font-size,14px)] leading-[var(--chat-line-height,1.65)] text-neutral-800 [overflow-wrap:anywhere] dark:text-neutral-200 [&_a]:break-all [&_a]:cursor-pointer [&_a]:text-sky-600 [&_a]:decoration-sky-500/40 [&_a]:underline [&_a]:underline-offset-[3px] hover:[&_a]:decoration-sky-500 dark:[&_a]:text-sky-400 dark:[&_a]:decoration-sky-400/40 [&_blockquote]:my-2.5 [&_blockquote]:rounded-r-lg [&_blockquote]:border-l-[2.5px] [&_blockquote]:border-neutral-300/90 [&_blockquote]:bg-black/[0.02] [&_blockquote]:px-3.5 [&_blockquote]:py-1.5 [&_blockquote]:text-neutral-600 dark:[&_blockquote]:border-neutral-600/80 dark:[&_blockquote]:bg-white/[0.025] dark:[&_blockquote]:text-neutral-400 [&_code]:break-all [&_code]:rounded-[5px] [&_code]:border [&_code]:border-black/[0.06] [&_code]:bg-black/[0.04] [&_code]:px-1.5 [&_code]:py-[1px] [&_code]:font-mono [&_code]:text-[calc(var(--chat-code-size,12.5px)*0.94)] [&_code]:text-neutral-900 dark:[&_code]:border-white/[0.08] dark:[&_code]:bg-white/[0.07] dark:[&_code]:text-neutral-100 [&_h1]:mb-2 [&_h1]:mt-3.5 [&_h1]:border-b [&_h1]:border-black/[0.06] [&_h1]:pb-1.5 [&_h1]:text-[1.2em] [&_h1]:font-semibold [&_h1]:tracking-tight dark:[&_h1]:border-white/[0.08] [&_h2]:mb-1.5 [&_h2]:mt-3 [&_h2]:text-[1.08em] [&_h2]:font-semibold [&_h2]:tracking-tight [&_h3]:mb-1 [&_h3]:mt-2.5 [&_h3]:text-[1em] [&_h3]:font-semibold [&_hr]:my-3 [&_hr]:border-black/[0.07] dark:[&_hr]:border-white/[0.08] [&_li]:my-0.5 [&_li]:leading-[var(--chat-line-height,1.65)] [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:marker:text-neutral-400 dark:[&_ol]:marker:text-neutral-500 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_p]:my-2 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_strong]:font-semibold [&_strong]:text-neutral-950 dark:[&_strong]:text-white [&_table]:block [&_table]:w-max [&_table]:min-w-full [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:rounded-lg [&_table]:border [&_table]:border-black/[0.08] [&_table]:border-collapse [&_table]:text-[var(--chat-table-size,13px)] dark:[&_table]:border-white/[0.09] [&_tbody_tr:hover]:bg-black/[0.02] dark:[&_tbody_tr:hover]:bg-white/[0.025] [&_td]:border-t [&_td]:border-black/[0.06] [&_td]:px-3.5 [&_td]:py-2 [&_td]:align-top dark:[&_td]:border-white/[0.07] [&_th]:whitespace-nowrap [&_th]:bg-black/[0.03] [&_th]:px-3.5 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold [&_th]:text-neutral-700 dark:[&_th]:bg-white/[0.04] dark:[&_th]:text-neutral-200 [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:marker:text-neutral-400 dark:[&_ul]:marker:text-neutral-500"
            dangerouslySetInnerHTML={{ __html: annotated }}
          />
        )
      })}
    </div>
  )
})
MarkdownContent.displayName = 'MarkdownContent'
