import { describe, expect, it } from 'vitest'
import {
  looksLikeArtifactTarget,
  renderCachedMarkdownHtml,
  sanitizeHtml,
  splitMarkdownBlocks
} from '../markdownUtils'

describe('markdownUtils', () => {
  it('strips script tags, inline event handlers, and javascript URLs', () => {
    const dirty =
      '<p onclick="alert(1)">ok</p><script>evil()</script><a href="javascript:alert(2)">x</a>'
    const clean = sanitizeHtml(dirty)
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('onclick=')
    expect(clean).not.toContain('javascript:')
    expect(clean).toContain('ok')
  })

  it('splits prose and fenced code blocks including mermaid', () => {
    const md = 'Intro\n\n```mermaid\nsequenceDiagram\nA->>B: Hi\n```\n\nDone'
    const blocks = splitMarkdownBlocks(md)
    expect(blocks).toHaveLength(3)
    expect(blocks[0]).toMatchObject({ type: 'prose' })
    expect(blocks[1]).toMatchObject({ type: 'code', lang: 'mermaid' })
    expect(blocks[2]).toMatchObject({ type: 'prose' })
  })

  it('detects artifact file paths and caches annotated html', () => {
    expect(looksLikeArtifactTarget('src/app/main.ts')).toBe(true)
    expect(looksLikeArtifactTarget('hello world')).toBe(false)
    const html = renderCachedMarkdownHtml('Check `src/app/main.ts` now', true)
    expect(html).toContain('data-artifact-target="src/app/main.ts"')
  })
})
