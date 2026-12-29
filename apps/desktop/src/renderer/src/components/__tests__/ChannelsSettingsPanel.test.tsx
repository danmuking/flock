import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ChannelConfig } from '../../types/protocol'
import { ChannelsSettingsPanel } from '../ChannelsSettingsPanel'

const sampleChannel: ChannelConfig = {
  id: 'ch-1',
  kind: 'wecom',
  name: 'WeCom Ops',
  enabled: true,
  config: { token: 'tok' },
  created_at: '2026-12-29T10:00:00Z',
  updated_at: '2026-12-29T10:00:00Z'
}

describe('ChannelsSettingsPanel', () => {
  it('renders existing channels, creates a webhook channel, and shows its callback URL', async () => {
    const onCreateChannel = vi.fn().mockResolvedValue({
      id: 'ch-2',
      kind: 'webhook',
      name: 'CI Alerts',
      enabled: true,
      config: { secret: 'sec-1' },
      created_at: '2026-12-29T10:05:00Z',
      updated_at: '2026-12-29T10:05:00Z'
    })

    render(
      <ChannelsSettingsPanel
        serverUrl="http://127.0.0.1:17420"
        onFetchChannels={vi.fn().mockResolvedValue([sampleChannel])}
        onCreateChannel={onCreateChannel}
        onUpdateChannel={vi.fn()}
        onDeleteChannel={vi.fn()}
        onFetchBindings={vi.fn().mockResolvedValue([])}
        onDeleteBinding={vi.fn()}
      />
    )

    await screen.findByText('WeCom Ops')
    expect(
      screen.getByText('http://127.0.0.1:17420/api/channels/ch-1/wecom')
    ).toBeInTheDocument()

    fireEvent.change(
      screen.getByPlaceholderText('Channel name (e.g. Ops Group)'),
      { target: { value: 'CI Alerts' } }
    )
    fireEvent.change(
      screen.getByPlaceholderText('HMAC / Bearer secret (optional)'),
      { target: { value: 'sec-1' } }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add Channel' }))

    await waitFor(() => {
      expect(onCreateChannel).toHaveBeenCalledWith({
        kind: 'webhook',
        name: 'CI Alerts',
        enabled: true,
        config: { secret: 'sec-1' }
      })
    })
    await screen.findByText('CI Alerts')
  })
})
