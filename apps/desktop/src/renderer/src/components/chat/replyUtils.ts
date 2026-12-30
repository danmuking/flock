import type { StepAttachment, StepReplyTo } from '../../types/protocol'

/** Matches Orca's NATIVE_CHAT_REPLY_TARGETS_MAX = 30. */
export const REPLY_TARGETS_MAX = 30
export const REPLY_TARGETS_STORAGE_KEY = 'flock:reply-targets:v1'

export interface StoredReplyTarget extends StepReplyTo {
  client_id?: string
  saved_at?: number
}

/**
 * Strips a leading Flock or Orca reply-quote preamble so quoting a message that
 * itself quoted an earlier message keeps only the message's own words.
 */
function stripLeadingNestedQuote(text: string): string {
  const normalized = text.trimStart()
  if (
    !normalized.startsWith('[Replying to previous message from ') &&
    !normalized.startsWith('> Replying to ')
  ) {
    return text
  }
  const lines = normalized.replaceAll('\r\n', '\n').split('\n')
  let idx = 1
  while (idx < lines.length && lines[idx].trimStart().startsWith('>')) {
    idx += 1
  }
  if (idx < lines.length && lines[idx].trim() === '') {
    idx += 1
  }
  return lines.slice(idx).join('\n')
}

function stripLeadingMarkdownMarker(line: string): string {
  return line.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+)/, '')
}

/**
 * Orca-aligned (`nativeChatReplyOwnWords`) excerpt cleanup:
 * removes nested reply preambles, code-fence delimiters (preserving code indentation),
 * and leading Markdown headings/blockquotes/list bullets outside code blocks.
 */
export function cleanReplyExcerpt(raw: string): string {
  const own = stripLeadingNestedQuote(raw)
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  const out: string[] = []

  for (const line of own.replaceAll('\r\n', '\n').split('\n')) {
    const trimmedStart = line.trimStart()
    const match = trimmedStart.match(/^(`{3,}|~{3,})/)
    if (match) {
      const marker = match[1]
      const ch = marker[0]
      if (!inFence) {
        inFence = true
        fenceChar = ch
        fenceLen = marker.length
        continue
      }
      if (
        ch === fenceChar &&
        marker.length >= fenceLen &&
        trimmedStart.slice(marker.length).trim() === ''
      ) {
        inFence = false
        continue
      }
    }

    if (inFence) {
      out.push(line)
    } else {
      const cleaned = stripLeadingMarkdownMarker(line)
      if (out.length > 0) {
        out.push(cleaned)
      } else if (cleaned.trim()) {
        out.push(cleaned.trimStart())
      }
    }
  }
  return out.join('\n').trimEnd()
}

export function formatReplyAttachmentExcerpt(
  attachments?: StepAttachment[] | null
): string {
  if (!attachments || attachments.length === 0) return ''
  const names = attachments
    .map((a) => a.filename?.trim())
    .filter((n): n is string => Boolean(n))
  if (names.length === 0) return '[Attachment]'
  return `[Attachment: ${names.join(', ')}]`
}

export function buildClientReplyExcerpt(
  text: string,
  attachments?: StepAttachment[] | null,
  maxChars = 160
): string {
  const cleaned = text.trim()
    ? cleanReplyExcerpt(text)
    : formatReplyAttachmentExcerpt(attachments)
  const chars = Array.from(cleaned)
  if (chars.length <= maxChars) return cleaned
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('').trimEnd()}…`
}

export function loadSavedReplyTargets(): Record<string, StoredReplyTarget> {
  if (typeof window === 'undefined' || !window.localStorage) return {}
  try {
    const raw = window.localStorage.getItem(REPLY_TARGETS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    const out: Record<string, StoredReplyTarget> = {}
    for (const [botId, value] of Object.entries(parsed)) {
      if (
        value &&
        typeof value === 'object' &&
        typeof (value as StoredReplyTarget).step_id === 'string' &&
        typeof (value as StoredReplyTarget).excerpt === 'string'
      ) {
        out[botId] = value as StoredReplyTarget
      }
    }
    return out
  } catch {
    return {}
  }
}

export function persistReplyTargets(
  map: Record<string, StoredReplyTarget | null | undefined>
): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    const entries = Object.entries(map).filter(
      (entry): entry is [string, StoredReplyTarget] =>
        Boolean(entry[1] && entry[1].step_id)
    )
    entries.sort((a, b) => (b[1].saved_at ?? 0) - (a[1].saved_at ?? 0))
    const trimmed = Object.fromEntries(entries.slice(0, REPLY_TARGETS_MAX))
    window.localStorage.setItem(
      REPLY_TARGETS_STORAGE_KEY,
      JSON.stringify(trimmed)
    )
  } catch {
    // Ignore quota / private-mode storage errors
  }
}
