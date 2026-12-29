import { describe, expect, it } from 'vitest'
import type { BotState, SkillConfig } from '../../types/protocol'
import { buildMentionOptions } from '../MentionPopover'
import { buildSlashOptions, extractSlashTrigger } from '../SlashCommandPopover'

const skills: SkillConfig[] = [
  {
    id: 'sk-1',
    name: 'code-review',
    description: 'Audit code changes',
    instructions: 'Check edge cases.',
    enabled: true,
    source: 'global',
    created_at: '2026-12-29T10:00:00Z'
  },
  {
    id: 'sk-2',
    name: 'disabled-skill',
    description: 'Should stay hidden',
    instructions: '',
    enabled: false,
    source: 'global',
    created_at: '2026-12-29T10:00:00Z'
  }
]

const bots: BotState[] = []

describe('SlashCommandPopover & MentionPopover separation', () => {
  it('excludes skills from @ mention options and keeps files/context/bots', () => {
    const opts = buildMentionOptions('', ['src/app.ts'], bots, true)
    expect(opts.some((o) => o.token.startsWith('@skill:'))).toBe(false)
    expect(opts.some((o) => o.token === '@file:src/app.ts')).toBe(true)
    expect(opts.some((o) => o.token === '@diff')).toBe(true)
    expect(opts.some((o) => o.token === '@errors')).toBe(true)
  })

  it('includes enabled skills and /compact under / slash options', () => {
    const opts = buildSlashOptions('', skills, true)
    expect(opts.map((o) => o.token)).toEqual(['/compact', '/code-review'])
    expect(buildSlashOptions('rev', skills, true).map((o) => o.token)).toEqual([
      '/code-review'
    ])
  })

  it('triggers / for commands and skills without false-matching paths or URLs', () => {
    expect(extractSlashTrigger('/rev', 4)).toEqual({ start: 0, query: 'rev' })
    expect(extractSlashTrigger('please run /code', 16)).toEqual({
      start: 11,
      query: 'code'
    })
    expect(extractSlashTrigger('/usr/bin', 8)).toBeNull()
    expect(extractSlashTrigger('https://example.com', 19)).toBeNull()
  })
})
