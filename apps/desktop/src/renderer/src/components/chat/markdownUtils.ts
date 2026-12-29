import { marked } from 'marked'

export function sanitizeHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<(iframe|object|embed|form)[\s\S]*?>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(iframe|object|embed|meta|base)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/href\s*=\s*(['"])\s*javascript:[^'"]*\1/gi, 'href="#"')
    .replace(/src\s*=\s*(['"])\s*javascript:[^'"]*\1/gi, '')
}

export interface MarkdownBlock {
  type: 'prose' | 'code'
  content: string
  lang?: string
}

/**
 * Splits a Markdown string into prose segments and fenced code blocks so each code block
 * gets its own crisp header bar + 1-click Copy button (Orca / Cursor style).
 */
export function splitMarkdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g
  let lastIdx = 0
  let match: RegExpExecArray | null

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      const prose = text.slice(lastIdx, match.index).trim()
      if (prose) blocks.push({ type: 'prose', content: prose })
    }
    blocks.push({
      type: 'code',
      lang: match[1] || 'text',
      content: match[2].replace(/\n$/, '')
    })
    lastIdx = match.index + match[0].length
  }

  if (lastIdx < text.length) {
    const rest = text.slice(lastIdx).trim()
    if (rest) blocks.push({ type: 'prose', content: rest })
  }

  return blocks
}

const ARTIFACT_EXT_RE =
  /\.(md|mdx|ts|tsx|js|jsx|mjs|cjs|rs|py|go|java|c|cpp|h|hpp|json|jsonc|yaml|yml|toml|html|htm|css|scss|svg|png|jpg|jpeg|webp|gif|pdf|csv|tsv|txt|sh|bash|zsh|sql|xml|log)(?::\d+(?::\d+)?)?(?:#L\d+(?:-L?\d+)?)?$/i

export function looksLikeArtifactTarget(raw: string): boolean {
  const t = raw.trim()
  if (!t || t.length > 260 || /\s/.test(t)) return false
  if (/^https?:\/\//i.test(t) || /^file:\/\//i.test(t) || t.startsWith('~/')) return true
  if (ARTIFACT_EXT_RE.test(t)) return true
  // Relative path with slash and a filename dot (e.g. src/app.config)
  if (/^(?:\.?\.?\/)?[\w@.-]+(?:\/[\w@.-]+)+(?::\d+)?$/.test(t) && t.includes('.')) {
    return true
  }
  return false
}

export function annotateArtifactCodeHtml(html: string): string {
  // Only annotate inline <code>...</code> (skip <pre><code>...</code></pre>)
  return html.replace(/<code(?![^>]*class=)([^>]*)>([^<]+)<\/code>/gi, (full, attrs, inner) => {
    const decoded = inner
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .trim()
    if (!looksLikeArtifactTarget(decoded)) return full
    const escapedAttr = decoded.replace(/"/g, '&quot;')
    return `<code${attrs} data-artifact-target="${escapedAttr}" class="cursor-pointer underline decoration-dotted decoration-neutral-400 underline-offset-2 transition-colors hover:text-neutral-950 hover:decoration-solid dark:decoration-neutral-500 dark:hover:text-white" title="Open ${escapedAttr} in Preview / Code">${inner}</code>`
  })
}

const MARKDOWN_HTML_CACHE_MAX = 512
const MARKDOWN_HTML_CACHE_MAX_BYTES = 8 * 1024 * 1024
const markdownHtmlCache = new Map<string, string>()
let markdownHtmlCacheBytes = 0

export function renderCachedMarkdownHtml(content: string, annotateArtifacts: boolean): string {
  const key = `${annotateArtifacts ? '1' : '0'}:${content}`
  const hit = markdownHtmlCache.get(key)
  if (hit !== undefined) {
    // Refresh insertion order for LRU behavior
    markdownHtmlCache.delete(key)
    markdownHtmlCache.set(key, hit)
    return hit
  }
  const rawHtml = marked.parse(content, { gfm: true, breaks: true })
  const safe = sanitizeHtml(typeof rawHtml === 'string' ? rawHtml : '')
  const rendered = annotateArtifacts ? annotateArtifactCodeHtml(safe) : safe
  const entryBytes = (key.length + rendered.length) * 2
  markdownHtmlCache.set(key, rendered)
  markdownHtmlCacheBytes += entryBytes
  while (
    markdownHtmlCache.size > MARKDOWN_HTML_CACHE_MAX ||
    (markdownHtmlCacheBytes > MARKDOWN_HTML_CACHE_MAX_BYTES && markdownHtmlCache.size > 1)
  ) {
    const oldest = markdownHtmlCache.entries().next().value
    if (!oldest) break
    const [oldestKey, oldestVal] = oldest
    markdownHtmlCache.delete(oldestKey)
    markdownHtmlCacheBytes -= (oldestKey.length + oldestVal.length) * 2
  }
  return rendered
}
