import { marked } from 'marked'

const ALLOWED_TAGS = new Set([
  'a', 'b', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'hr', 'i', 'img', 'input', 'li', 'ol', 'p', 'pre', 's', 'span',
  'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul'
])

const DROP_WITH_CONTENT_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'textarea', 'select', 'button', 'noscript'
])

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(['href', 'title', 'target', 'rel']),
  img: new Set(['src', 'alt', 'title', 'width', 'height']),
  input: new Set(['type', 'checked', 'disabled']),
  code: new Set(['class']),
  th: new Set(['align']),
  td: new Set(['align']),
  ol: new Set(['start'])
}

function isSafeUrl(raw: string): boolean {
  const val = raw.trim().replace(/[\u0000-\u0020]+/g, '').toLowerCase()
  if (!val) return false
  if (val.startsWith('javascript:') || val.startsWith('vbscript:') || val.startsWith('data:text/html')) {
    return false
  }
  return true
}

function regexSanitizeFallback(raw: string): string {
  return raw
    .replace(/<(script|style|iframe|object|embed|form|noscript)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(iframe|object|embed|meta|base|link)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/href\s*=\s*(['"])\s*(?:javascript|vbscript|data:text\/html):[^'"]*\1/gi, 'href="#"')
    .replace(/src\s*=\s*(['"])\s*(?:javascript|vbscript|data:text\/html):[^'"]*\1/gi, '')
}

/**
 * Strict whitelist HTML sanitizer (uses DOMParser when available, with regex fallback
 * for non-DOM environments).
 */
export function sanitizeHtml(raw: string): string {
  if (!raw) return ''
  if (typeof DOMParser === 'undefined') {
    return regexSanitizeFallback(raw)
  }
  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(raw, 'text/html')

    const cleanNode = (node: Node) => {
      const children = Array.from(node.childNodes)
      for (const child of children) {
        if (child.nodeType === Node.COMMENT_NODE) {
          node.removeChild(child)
          continue
        }
        if (child.nodeType !== Node.ELEMENT_NODE) {
          continue
        }
        const el = child as Element
        const tag = el.tagName.toLowerCase()
        if (DROP_WITH_CONTENT_TAGS.has(tag)) {
          node.removeChild(el)
          continue
        }
        if (!ALLOWED_TAGS.has(tag)) {
          // Unwrap disallowed tag but keep sanitized text/children
          cleanNode(el)
          while (el.firstChild) {
            node.insertBefore(el.firstChild, el)
          }
          node.removeChild(el)
          continue
        }
        const allowedForTag = ALLOWED_ATTRS[tag]
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase()
          if (name.startsWith('on') || !allowedForTag?.has(name)) {
            el.removeAttribute(attr.name)
            continue
          }
          if ((name === 'href' || name === 'src') && !isSafeUrl(attr.value)) {
            el.removeAttribute(attr.name)
            continue
          }
          if (tag === 'input' && name === 'type' && attr.value.toLowerCase() !== 'checkbox') {
            el.removeAttribute(attr.name)
            node.removeChild(el)
            break
          }
        }
        if (el.parentNode === node) {
          cleanNode(el)
        }
      }
    }

    cleanNode(doc.body)
    return doc.body.innerHTML
  } catch {
    return regexSanitizeFallback(raw)
  }
}

export interface MarkdownBlock {
  type: 'prose' | 'code'
  content: string
  lang?: string
  /** True when a fenced code block is still open (e.g. during live streaming). */
  unclosed?: boolean
}

/**
 * CommonMark-aligned line-by-line splitter supporting:
 * - backtick (```) and tilde (~~~) fences
 * - nested fences (opening fence length must be matched on close)
 * - unclosed streaming fences (rendered smoothly as code blocks with `unclosed: true`)
 */
export function splitMarkdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const normalized = text.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')

  let proseLines: string[] = []
  let codeLines: string[] = []
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  let fenceLang = 'text'

  const flushProse = () => {
    const prose = proseLines.join('\n').trim()
    if (prose) {
      blocks.push({ type: 'prose', content: prose })
    }
    proseLines = []
  }

  for (const line of lines) {
    if (!inFence) {
      const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})([^\n]*)$/)
      if (openMatch) {
        const marker = openMatch[1]
        const info = openMatch[2].trim().split(/\s+/)[0] || ''
        // CommonMark: backtick fence info strings cannot contain backticks
        if (marker[0] === '`' && openMatch[2].includes('`')) {
          proseLines.push(line)
          continue
        }
        flushProse()
        inFence = true
        fenceChar = marker[0]
        fenceLen = marker.length
        fenceLang = info || 'text'
        codeLines = []
        continue
      }
      proseLines.push(line)
    } else {
      const trimmedStart = line.replace(/^\s{0,3}/, '')
      const closeMatch = trimmedStart.match(/^(`{3,}|~{3,})\s*$/)
      if (
        closeMatch &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        blocks.push({
          type: 'code',
          lang: fenceLang,
          content: codeLines.join('\n'),
          unclosed: false
        })
        inFence = false
        codeLines = []
        continue
      }
      codeLines.push(line)
    }
  }

  if (inFence) {
    blocks.push({
      type: 'code',
      lang: fenceLang,
      content: codeLines.join('\n'),
      unclosed: true
    })
  } else {
    flushProse()
  }

  return blocks
}

const ALERT_TYPES: Record<string, { cls: string; label: string }> = {
  NOTE: { cls: 'note', label: 'Note' },
  TIP: { cls: 'tip', label: 'Tip' },
  IMPORTANT: { cls: 'important', label: 'Important' },
  WARNING: { cls: 'warning', label: 'Warning' },
  CAUTION: { cls: 'caution', label: 'Caution' }
}

/**
 * Converts GFM alert blockquotes (`> [!NOTE] ...`, `> [!WARNING] ...`, etc.)
 * into semantic `.flock-alert` callout cards.
 */
export function transformGfmAlerts(html: string): string {
  return html.replace(
    /<blockquote>\s*<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<br\s*\/?>|\s)*([\s\S]*?)<\/blockquote>/gi,
    (_full, rawKind: string, rest: string) => {
      const meta = ALERT_TYPES[rawKind.toUpperCase()]
      if (!meta) return _full
      const trimmedRest = rest.trim()
      const bodyHtml = trimmedRest ? `<p>${trimmedRest}` : ''
      return `<div class="flock-alert flock-alert-${meta.cls}" role="note"><div class="flock-alert-title">${meta.label}</div>${bodyHtml}</div>`
    }
  )
}

/**
 * Wraps rendered HTML tables with a hover Copy-table button handled via event delegation.
 */
export function wrapTablesWithCopyButton(html: string): string {
  return html.replace(/<table>([\s\S]*?)<\/table>/gi, (full) => {
    return `<div class="flock-table-wrap"><button type="button" class="flock-table-copy" data-copy-table="1" title="Copy table as TSV">Copy</button>${full}</div>`
  })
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
  const withAlerts = transformGfmAlerts(safe)
  const withTables = wrapTablesWithCopyButton(withAlerts)
  const rendered = annotateArtifacts ? annotateArtifactCodeHtml(withTables) : withTables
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
