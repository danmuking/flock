import { describe, expect, it } from 'vitest'
import type { BotState, BotTimelineStep } from '../../types/protocol'
import {
  isBotSnapshotEqual,
  mergeWindowedBotUpdate,
  setBoundedRecord,
  trimStepsToBudget
} from '../botStateMerge'

function makeStep(id: string, text = id): BotTimelineStep {
  return {
    id,
    kind: 'action',
    text,
    timestamp: '2027-01-01T00:00:00Z'
  }
}

function makeBot(overrides: Partial<BotState> = {}): BotState {
  return {
    id: 'bot-1',
    name: 'worker',
    goal: 'test',
    runtime: 'cursor_cli',
    sandbox_mode: 'auto_approve',
    coordinator_mode: 'strict_manager',
    status: 'idle',
    workdir: '/tmp/work',
    steps: [],
    steps_total: 0,
    steps_has_more: false,
    checkpoints: [],
    annotations: [],
    queued_prompts: [],
    created_at: '2027-01-01T00:00:00Z',
    updated_at: '2027-01-01T00:00:00Z',
    ...overrides
  } as BotState
}

describe('botStateMerge helpers', () => {
  it('returns identical reference when snapshots are equal', () => {
    const prev = makeBot({ steps: [makeStep('s1'), makeStep('s2')], steps_total: 2 })
    const incoming = makeBot({ steps: [makeStep('s1'), makeStep('s2')], steps_total: 2 })
    expect(isBotSnapshotEqual(prev, incoming)).toBe(true)
    expect(mergeWindowedBotUpdate(prev, incoming)).toBe(prev)
  })

  it('preserves loaded steps when a metadata-only background update arrives', () => {
    const prev = makeBot({
      steps: [makeStep('s1'), makeStep('s2')],
      steps_total: 2,
      steps_has_more: false,
      summary: 'old'
    })
    const incoming = makeBot({
      steps: [],
      steps_total: 3,
      steps_has_more: true,
      summary: 'new'
    })
    const merged = mergeWindowedBotUpdate(prev, incoming)
    expect(merged.summary).toBe('new')
    expect(merged.steps.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(merged.steps_total).toBe(3)
    expect(merged.steps_has_more).toBe(false)
  })

  it('preserves older loaded history prefix when live window update overlaps', () => {
    const prev = makeBot({
      steps: [makeStep('s1'), makeStep('s2'), makeStep('s3')],
      steps_total: 3,
      steps_has_more: false
    })
    const incoming = makeBot({
      steps: [makeStep('s2'), makeStep('s3'), makeStep('s4')],
      steps_total: 4,
      steps_has_more: true,
      updated_at: '2027-01-01T00:01:00Z'
    })
    const merged = mergeWindowedBotUpdate(prev, incoming)
    expect(merged.steps.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4'])
    expect(merged.steps_total).toBe(4)
  })

  it('enforces bounded LRU eviction in setBoundedRecord', () => {
    let rec: Record<string, number> = {}
    rec = setBoundedRecord(rec, 'a', 1, 2)
    rec = setBoundedRecord(rec, 'b', 2, 2)
    rec = setBoundedRecord(rec, 'a', 10, 2) // refresh 'a'
    rec = setBoundedRecord(rec, 'c', 3, 2) // should evict 'b'
    expect(Object.keys(rec)).toEqual(['a', 'c'])
    expect(rec.a).toBe(10)
  })

  it('keeps single oversized step in trimStepsToBudget', () => {
    const single = [makeStep('s1', 'x'.repeat(10))]
    expect(trimStepsToBudget(single)).toBe(single)
  })
})
