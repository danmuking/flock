import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { RemoteFolderBrowser } from '../RemoteFolderBrowser'

describe('RemoteFolderBrowser', () => {
  it('falls back cleanly without red error banner and navigates into subdirectories without resetting', async () => {
    const mockList = vi.fn(async (path?: string, _nodeId?: string) => {
      if (path === '/Users/yilin/code/meeting-pa') {
        throw new Error('Cannot open directory `/Users/yilin/code/meeting-pa`: No such file or directory')
      }
      if (path === '/root/code') {
        return {
          current_path: '/root/code',
          parent_path: '/root',
          entries: [{ name: 'meeting-pa', path: '/root/code/meeting-pa', is_git: true }]
        }
      }
      return {
        current_path: '/root',
        parent_path: '/',
        entries: [{ name: 'code', path: '/root/code', is_git: false }]
      }
    })

    const onSelect = vi.fn()
    const { rerender } = render(
      <RemoteFolderBrowser
        open
        nodeId="hub"
        nodeLabel="Dev27 Hub"
        initialPath="/Users/yilin/code/meeting-pa"
        onListDirectories={mockList}
        onSelect={onSelect}
        onClose={vi.fn()}
      />
    )

    // Fallback to /root succeeded without showing the missing-path error banner
    await screen.findByText('code')
    expect(screen.queryByText(/No such file or directory/)).not.toBeInTheDocument()

    // Navigate into /root/code
    fireEvent.click(screen.getByText('code'))
    await screen.findByText('meeting-pa')

    // Re-render with a fresh callback identity -> must NOT reset back to /root
    rerender(
      <RemoteFolderBrowser
        open
        nodeId="hub"
        nodeLabel="Dev27 Hub"
        initialPath="/Users/yilin/code/meeting-pa"
        onListDirectories={(...args) => mockList(...args)}
        onSelect={onSelect}
        onClose={vi.fn()}
      />
    )
    await waitFor(() => {
      expect(screen.getByText('meeting-pa')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Select This Folder' }))
    expect(onSelect).toHaveBeenCalledWith('/root/code')
  })
})
