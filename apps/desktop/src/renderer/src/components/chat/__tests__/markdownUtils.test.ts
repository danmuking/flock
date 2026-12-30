import { describe, expect, it } from 'vitest'
import {
  looksLikeArtifactTarget,
  renderCachedMarkdownHtml,
  sanitizeHtml,
  splitMarkdownBlocks
} from '../markdownUtils'

describe('markdownUtils', () => {
  it('strips script tags, inline event handlers, and javascript URLs via whitelist sanitizer', () => {
    const dirty =
      '<p onclick="alert(1)">ok</p><script>evil()</script><svg onload="alert(3)"></svg><a href="javascript:alert(2)">x</a>'
    const clean = sanitizeHtml(dirty)
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('onclick=')
    expect(clean).not.toContain('onload=')
    expect(clean).not.toContain('javascript:')
    expect(clean).toContain('ok')
  })

  it('splits prose and fenced code blocks including mermaid', () => {
    const md = 'Intro\n\n```mermaid\nsequenceDiagram\nA->>B: Hi\n```\n\nDone'
    const blocks = splitMarkdownBlocks(md)
    expect(blocks).toHaveLength(3)
    expect(blocks[0]).toMatchObject({ type: 'prose' })
    expect(blocks[1]).toMatchObject({ type: 'code', lang: 'mermaid', unclosed: false })
    expect(blocks[2]).toMatchObject({ type: 'prose' })
  })

  it('handles unclosed streaming fences, tilde fences, and nested fences', () => {
    const streaming = 'Working:\n\n```ts\nconst a = 1\nconst b = 2'
    const sBlocks = splitMarkdownBlocks(streaming)
    expect(sBlocks).toHaveLength(2)
    expect(sBlocks[1]).toMatchObject({
      type: 'code',
      lang: 'ts',
      content: 'const a = 1\nconst b = 2',
      unclosed: true
    })

    const nested = '````md\n```js\nconsole.log(1)\n```\n````'
    const nBlocks = splitMarkdownBlocks(nested)
    expect(nBlocks).toHaveLength(1)
    expect(nBlocks[0]).toMatchObject({
      type: 'code',
      lang: 'md',
      content: '```js\nconsole.log(1)\n```',
      unclosed: false
    })

    const tilde = '~~~py\nprint("hi")\n~~~'
    const tBlocks = splitMarkdownBlocks(tilde)
    expect(tBlocks).toHaveLength(1)
    expect(tBlocks[0]).toMatchObject({ type: 'code', lang: 'py', unclosed: false })
  })

  it('transforms GFM alerts and wraps tables with copy button', () => {
    const alertHtml = renderCachedMarkdownHtml('> [!WARNING]\n> Watch out', false)
    expect(alertHtml).toContain('flock-alert-warning')
    expect(alertHtml).toContain('Warning')
    expect(alertHtml).toContain('Watch out')

    const tableHtml = renderCachedMarkdownHtml('| A | B |\n| --- | --- |\n| 1 | 2 |', false)
    expect(tableHtml).toContain('flock-table-wrap')
    expect(tableHtml).toContain('data-copy-table="1"')
  })

  it('detects artifact file paths and caches annotated html', () => {
    expect(looksLikeArtifactTarget('src/app/main.ts')).toBe(true)
    expect(looksLikeArtifactTarget('hello world')).toBe(false)
    const html = renderCachedMarkdownHtml('Check `src/app/main.ts` now', true)
    expect(html).toContain('data-artifact-target="src/app/main.ts"')
  })
})
