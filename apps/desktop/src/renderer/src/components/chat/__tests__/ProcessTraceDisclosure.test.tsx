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

  it('folds low-signal exploration by default while surfacing high-signal edits collapsed', () => {
    const steps = [
      makeStep({
        id: 's1',
        kind: 'tool',
        text: 'Read file src/main.rs',
        timestamp: '2026-12-29T10:00:00Z'
      }),
      makeStep({
        id: 's2',
        kind: 'thinking',
        text: 'Extract helper before updating call sites.',
        timestamp: '2026-12-29T10:00:04Z'
      }),
      makeStep({
        id: 's3',
        kind: 'tool',
        text: 'Edited src/app.tsx (+12 -3)',
        timestamp: '2026-12-29T10:00:10Z'
      })
    ]
    expect(isActivityStep(steps[0])).toBe(true)

    render(<ProcessTraceDisclosure steps={steps} isLive={false} />)

    // Low-signal explore group starts collapsed and expands on click
    const exploreToggle = screen.getByRole('button', { name: /Explored 1 file/i })
    expect(exploreToggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(exploreToggle)
    expect(exploreToggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(/src\/main\.rs|main\.rs/)).toBeInTheDocument()

    // High-signal thinking step starts expanded and can collapse
    const thoughtToggle = screen.getByRole('button', { name: /Thought for 10s/i })
    expect(thoughtToggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(/Extract helper before updating call sites/)).toBeInTheDocument()

    // High-signal edit card is visible inline with +12 -3 and starts collapsed by default
    const editCardButton = screen.getByRole('button', { name: /src\/app\.tsx/i })
    expect(editCardButton).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(editCardButton)
    expect(editCardButton).toHaveAttribute('aria-expanded', 'true')
  })

  it('suppresses bare Edit placeholders, folds repeated identical rows, and disables empty detail expansion', () => {
    const steps = [
      makeStep({ id: 'e1', kind: 'tool', text: 'Edit [in_progress]' }),
      makeStep({ id: 'e2', kind: 'tool', text: 'Edit /root/code/guide.html' }),
      makeStep({ id: 'e3', kind: 'tool', text: 'Edit [in_progress]' }),
      makeStep({ id: 'e4', kind: 'tool', text: 'Edit /root/code/guide.html' }),
      makeStep({ id: 'b1', kind: 'tool', text: 'Bash [in_progress]' }),
      makeStep({ id: 'b2', kind: 'tool', text: 'Bash [in_progress]' }),
      makeStep({ id: 'b3', kind: 'tool', text: 'Bash [in_progress]' })
    ]

    render(<ProcessTraceDisclosure steps={steps} isLive={false} />)

    expect(screen.queryByText(/in_progress/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/^Edit$/)).not.toBeInTheDocument()
    expect(screen.queryByText(/^Bash$/)).not.toBeInTheDocument()

    expect(screen.getByText('/root/code/guide.html')).toBeInTheDocument()
    expect(screen.getByText('×2')).toBeInTheDocument()

    expect(screen.getByText('shell command')).toBeInTheDocument()
    expect(screen.getByText('×3')).toBeInTheDocument()

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
