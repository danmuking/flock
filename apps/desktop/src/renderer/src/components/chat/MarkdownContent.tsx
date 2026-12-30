import React, { Suspense, useMemo, useState } from 'react'
import { Check, Copy, Loader2 } from 'lucide-react'
import { renderCachedMarkdownHtml, splitMarkdownBlocks } from './markdownUtils'

const MermaidDiagram = React.lazy(() =>
  import('../MermaidDiagram').then((m) => ({ default: m.MermaidDiagram }))
)

const LARGE_CODE_LINE_THRESHOLD = 120
const LARGE_CODE_CHAR_THRESHOLD = 6000
const COLLAPSED_PREVIEW_LINES = 60

const CopyableCodeBlock: React.FC<{ code: string; lang?: string }> = ({
  code,
  lang
}) => {
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const lines = useMemo(() => code.split('\n'), [code])
  const isLarge =
    lines.length > LARGE_CODE_LINE_THRESHOLD ||
    code.length > LARGE_CODE_CHAR_THRESHOLD
  const displayCode = useMemo(() => {
    if (!isLarge || expanded) return code
    const preview = lines.slice(0, COLLAPSED_PREVIEW_LINES).join('\n')
    return preview.length > 3200 ? `${preview.slice(0, 3200)}\n…` : preview
  }, [code, isLarge, expanded, lines])

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="my-2 min-w-0 max-w-full overflow-hidden rounded-xl border border-black/[0.07] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#0F0F12]">
      <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-1 text-[10px] text-neutral-400 dark:border-white/[0.06] dark:text-neutral-500">
        <div className="flex items-center gap-2">
          <span className="font-mono uppercase tracking-wider">
            {lang || 'code'}
          </span>
          {isLarge && (
            <span className="font-mono text-[10px] opacity-70">
              {lines.length} lines
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
        >
          {copied ? (
            <>
              <Check className="h-2.5 w-2.5 text-emerald-500" />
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
      <pre className="max-w-full overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-neutral-800 dark:text-neutral-200">
        <code>{displayCode}</code>
      </pre>
      {isLarge && (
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
    if (!onOpenArtifact) return
    const targetEl = e.target as HTMLElement | null
    if (!targetEl) return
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
          if ((block.lang ?? '').trim().toLowerCase() === 'mermaid') {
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
            />
          )
        }
        const annotated = renderCachedMarkdownHtml(block.content, annotateArtifacts)
        return (
          <div
            key={idx}
            className="min-w-0 max-w-full break-words text-[13px] leading-relaxed text-neutral-800 [overflow-wrap:anywhere] dark:text-neutral-200 [&_a]:break-all [&_a]:cursor-pointer [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-neutral-300 [&_blockquote]:pl-3 [&_blockquote]:text-neutral-500 dark:[&_blockquote]:border-neutral-700 dark:[&_blockquote]:text-neutral-400 [&_code]:break-all [&_code]:rounded [&_code]:bg-black/[0.055] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11.5px] dark:[&_code]:bg-white/[0.09] [&_h1]:mb-1.5 [&_h1]:mt-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mb-1 [&_h2]:mt-2 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:mb-1 [&_h3]:mt-1.5 [&_h3]:text-[13px] [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_p]:my-1.5 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_table]:my-2 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:border-collapse [&_table]:text-xs [&_td]:border [&_td]:border-black/[0.08] [&_td]:px-2 [&_td]:py-1 dark:[&_td]:border-white/[0.08] [&_th]:border [&_th]:border-black/[0.08] [&_th]:bg-[#FAFAFA] [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold dark:[&_th]:border-white/[0.08] dark:[&_th]:bg-[#0F0F12] [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5"
            dangerouslySetInnerHTML={{ __html: annotated }}
          />
        )
      })}
    </div>
  )
})
MarkdownContent.displayName = 'MarkdownContent'
