import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  OrchestrationMailCard,
  parseOrchestrationMailText
} from '../OrchestrationMailCard'

describe('OrchestrationMailCard (Timeline Thread Rail)', () => {
  it('renders single worker_done entry without left accent border and supports Inspect Diff & artifact open', () => {
    const onInspectBotDiff = vi.fn()
    const onOpenArtifact = vi.fn()
    const longBody = Array.from(
      { length: 8 },
      (_, i) => `Detailed line ${i + 1}: verified protocol handlers and offline HTML output.`
    ).join('\n')

    const parsed = parseOrchestrationMailText(
      `[WORKER_DONE (succeeded) FROM giarvis-safety-strike-html (bot-123456)]: HTML 图鉴已交付\n${longBody}\nFiles modified: /root/code/meeting-pa/.flock/giarvis-safety-strike-guide.html`
    )
    expect(parsed).not.toBeNull()

    const { container } = render(
      <OrchestrationMailCard
        entries={parsed!}
        timestamp="2026-12-31T17:33:33Z"
        onInspectBotDiff={onInspectBotDiff}
        onOpenArtifact={onOpenArtifact}
      />
    )

    // Uses timeline layout instead of legacy colored left accent bar
    expect(container.querySelector('[data-orchestration-timeline="1"]')).toBeTruthy()
    expect(container.innerHTML).not.toContain('border-l-2')

    expect(screen.getByText('giarvis-safety-strike-html')).toBeTruthy()
    expect(screen.getByText('succeeded')).toBeTruthy()
    expect(screen.getByText('HTML 图鉴已交付')).toBeTruthy()

    // Long body starts collapsed and toggles open/closed
    const expandBtn = screen.getByRole('button', { name: '显示全文' })
    fireEvent.click(expandBtn)
    expect(screen.getByRole('button', { name: '收起正文' })).toBeTruthy()

    // Inspect Diff action
    fireEvent.click(screen.getByRole('button', { name: 'Inspect Diff' }))
    expect(onInspectBotDiff).toHaveBeenCalledWith('bot-123456')

    // Artifact chip displays basename and opens full path
    const fileBtn = screen.getByRole('button', {
      name: /giarvis-safety-strike-guide\.html/
    })
    fireEvent.click(fileBtn)
    expect(onOpenArtifact).toHaveBeenCalledWith(
      '/root/code/meeting-pa/.flock/giarvis-safety-strike-guide.html'
    )
  })

  it('supports inline reply for worker question entries', async () => {
    const onReplyOrchestration = vi.fn().mockResolvedValue(undefined)
    const parsed = parseOrchestrationMailText(
      `[QUESTION FROM mac-worker | msg_id=msg-42]: Should we include screenshots?\nFound 2 untracked PNGs.`
    )
    expect(parsed).not.toBeNull()

    render(
      <OrchestrationMailCard
        entries={parsed!}
        timestamp="2026-12-31T17:41:12Z"
        onReplyOrchestration={onReplyOrchestration}
      />
    )

    const input = screen.getByPlaceholderText('Reply to mac-worker…')
    fireEvent.change(input, { target: { value: 'Yes, include them.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }))

    await waitFor(() => {
      expect(onReplyOrchestration).toHaveBeenCalledWith(
        'msg-42',
        'Yes, include them.'
      )
    })
    expect(screen.getByText(/Reply sent — worker woken/)).toBeTruthy()
  })
})
