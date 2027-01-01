import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ChatMessageStream } from '../ChatMessageStream'
import type { BotTimelineStep } from '../../types/protocol'

describe('ChatMessageStream quote & bottom-right reply UI', () => {
  it('renders user quote inside the user bubble and places Reply buttons bottom-right for both user and assistant messages', () => {
    const onReplyToStep = vi.fn()
    const onJumpToStep = vi.fn()

    const steps: BotTimelineStep[] = [
      {
        id: 'step-assistant-1',
        kind: 'assistant',
        text: 'HTML 图鉴已交付。',
        timestamp: '2026-12-31T17:33:40Z'
      },
      {
        id: 'step-user-2',
        kind: 'user',
        text: '帮我再补一下图 5 的位图拆解。',
        timestamp: '2026-12-31T17:34:10Z',
        reply_to: {
          step_id: 'step-assistant-1',
          author_label: 'WEMEET-PA',
          excerpt: 'HTML 图鉴已交付。'
        }
      }
    ]

    const { container } = render(
      <ChatMessageStream
        botId="bot-1"
        botName="wemeet-pa"
        botStatus="done"
        botSummary=""
        steps={steps}
        checkpoints={[]}
        rewindingId={null}
        onRewindCheckpoint={vi.fn().mockResolvedValue(undefined)}
        onReplyToStep={onReplyToStep}
        onJumpToStep={onJumpToStep}
      />
    )

    // Quote is nested inside the user bubble and has no legacy left accent bar
    const userBubble = container.querySelector('[data-user-bubble="1"]')
    const inlineQuote = userBubble?.querySelector('[data-inline-quote="1"]')
    expect(userBubble).toBeTruthy()
    expect(inlineQuote).toBeTruthy()
    expect(inlineQuote?.className).not.toContain('border-l-2')

    fireEvent.click(inlineQuote!)
    expect(onJumpToStep).toHaveBeenCalledWith('step-assistant-1')

    // Both assistant and user Reply actions live in bottom right-aligned action bars
    const assistantActions = container.querySelector(
      '[data-message-actions="assistant"]'
    )
    const userActions = container.querySelector('[data-message-actions="user"]')
    expect(assistantActions?.className).toContain('justify-end')
    expect(userActions?.className).toContain('justify-end')

    const replyButtons = screen.getAllByRole('button', { name: /Reply/i })
    expect(replyButtons).toHaveLength(2)

    fireEvent.click(replyButtons[0])
    expect(onReplyToStep).toHaveBeenCalledWith(steps[0])

    fireEvent.click(replyButtons[1])
    expect(onReplyToStep).toHaveBeenCalledWith(steps[1])
  })
})
