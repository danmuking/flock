import { describe, expect, it } from 'vitest'
import { formatCodeLangLabel, highlightCode } from '../codeHighlight'

describe('codeHighlight', () => {
  it('escapes HTML safely before highlighting', () => {
    const { html, highlighted } = highlightCode('const x = "<script>alert(1)</script>"', 'ts')
    expect(highlighted).toBe(true)
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('flock-tok-kw')
    expect(html).toContain('flock-tok-str')
  })

  it('highlights diffs, json keys, rust keywords, and returns friendly labels', () => {
    const diff = highlightCode('@@ -1,2 +1,2 @@\n-old\n+new', 'diff')
    expect(diff.html).toContain('flock-tok-diff-hunk')
    expect(diff.html).toContain('flock-tok-diff-del')
    expect(diff.html).toContain('flock-tok-diff-add')

    const json = highlightCode('{"enabled": true, "count": 3}', 'json')
    expect(json.html).toContain('flock-tok-key')
    expect(json.html).toContain('flock-tok-num')

    const rust = highlightCode('pub fn main() { let s = "hi"; }', 'rs')
    expect(rust.html).toContain('flock-tok-kw')
    expect(rust.html).toContain('flock-tok-fn')

    expect(formatCodeLangLabel('ts')).toBe('TypeScript')
    expect(formatCodeLangLabel('rs')).toBe('Rust')
    expect(formatCodeLangLabel('sh')).toBe('Bash')
    expect(formatCodeLangLabel('')).toBe('Code')
  })
})
