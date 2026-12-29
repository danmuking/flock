import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { BotTimelineStep } from '../../../types/protocol'
import {
  formatTraceDuration,
  getFileTypeBadge,
  isActivityStep,
  ProcessTraceDisclosure
} from '../ProcessTraceDisclosure'

function makeStep(overrides: Partial<BotTimelineStep>): BotTimelineStep {
  return {
    id: overrides.id ?? 'step-1',
    kind: overrides.kind ?? 'tool',
    text: overrides.text ?? 'Read file src/main.rs',
    timestamp: overrides.timestamp ?? new Date('2026-12-29T10:00:00Z').toISOString(),
    ...overrides
  }
}

describe('ProcessTraceDisclosure', () => {
  it('formats durations cleanly and identifies file type badges', () => {
    expect(formatTraceDuration(45)).toBe('45s')
    expect(formatTraceDuration(125)).toBe('2m 5s')
    expect(getFileTypeBadge('App.tsx')?.label).toBe('TS')
    expect(getFileTypeBadge('main.rs')?.label).toBe('R')
  })

  it('classifies tool steps as activity and toggles disclosure details on click', () => {
    const steps = [
      makeStep({
        id: 's1',
        kind: 'tool',
        text: 'Read file src/main.rs',
        timestamp: '2026-12-29T10:00:00Z'
      }),
      makeStep({
        id: 's2',
        kind: 'tool',
        text: 'Edited src/app.tsx (+12 -3)',
        timestamp: '2026-12-29T10:00:10Z'
      })
    ]
    expect(isActivityStep(steps[0])).toBe(true)

    render(<ProcessTraceDisclosure steps={steps} isLive={false} />)
    const toggle = screen.getByRole('button')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(/src\/main\.rs|main\.rs/)).toBeInTheDocument()
  })
})
