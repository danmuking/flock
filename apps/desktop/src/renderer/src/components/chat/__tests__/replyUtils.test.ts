import { describe, expect, it } from 'vitest'
import {
  buildClientReplyExcerpt,
  cleanReplyExcerpt,
  formatReplyAttachmentExcerpt,
  loadSavedReplyTargets,
  persistReplyTargets,
  REPLY_TARGETS_MAX
} from '../replyUtils'

describe('replyUtils (Orca-aligned)', () => {
  it('strips nested quotes, code fences (keeping indent), and markdown markers', () => {
    const input = [
      '[Replying to previous message from You (step-1)]:',
      '> earlier prompt',
      '',
      '# Heading',
      '- bullet',
      '```ts',
      '  const value = 42',
      '```',
      '> note'
    ].join('\n')

    expect(cleanReplyExcerpt(input)).toBe(
      ['Heading', 'bullet', '  const value = 42', 'note'].join('\n')
    )
  })

  it('formats pure-attachment excerpts with filenames', () => {
    expect(
      formatReplyAttachmentExcerpt([
        {
          id: '1',
          filename: 'spec.md',
          mime_type: 'text/markdown',
          path: '/tmp/spec.md'
        },
        {
          id: '2',
          filename: 'ui.png',
          mime_type: 'image/png',
          path: '/tmp/ui.png'
        }
      ])
    ).toBe('[Attachment: spec.md, ui.png]')
    expect(buildClientReplyExcerpt('   ', [], 160)).toBe('')
  })

  it('persists reply targets with LRU cap of 30', () => {
    const map: Record<
      string,
      { step_id: string; author_label: string; excerpt: string; saved_at: number }
    > = {}
    for (let i = 0; i < REPLY_TARGETS_MAX + 5; i += 1) {
      map[`bot-${i}`] = {
        step_id: `step-${i}`,
        author_label: 'You',
        excerpt: `msg ${i}`,
        saved_at: i + 1
      }
    }
    persistReplyTargets(map)
    const loaded = loadSavedReplyTargets()
    expect(Object.keys(loaded).length).toBe(REPLY_TARGETS_MAX)
    expect(loaded['bot-0']).toBeUndefined()
    expect(loaded[`bot-${REPLY_TARGETS_MAX + 4}`]?.step_id).toBe(
      `step-${REPLY_TARGETS_MAX + 4}`
    )
  })
})
