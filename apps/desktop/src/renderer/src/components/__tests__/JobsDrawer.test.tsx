import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { JobItem, JobsListResponse } from '../../types/protocol'
import { JobsDrawer } from '../JobsDrawer'

const sampleJob: JobItem = {
  id: 'job-1',
  source_id: 'local',
  source_kind: 'local',
  source_name: 'Local Todo',
  external_id: 'job-1',
  title: 'Fix login race condition',
  description: 'Guard refresh token calls',
  status: 'todo',
  priority: 'high',
  labels: [],
  writable: true,
  created_at: '2026-12-29T10:00:00Z',
  updated_at: '2026-12-29T10:00:00Z'
}

const sampleResponse: JobsListResponse = {
  jobs: [sampleJob],
  sources: [],
  providers: [],
  errors: []
}

describe('JobsDrawer', () => {
  it('dispatches a job to a selected reusable idle worker Bot', async () => {
    const onDispatchJob = vi.fn().mockResolvedValue({ botId: 'worker-42', reused: true })
    render(
      <JobsDrawer
        open
        activeBotId="lead-1"
        activeRepoPath="/tmp/repo"
        availableBots={[
          { id: 'worker-42', name: 'AuthWorker', status: 'done', node_id: 'macbook' },
          { id: 'busy-99', name: 'BusyWorker', status: 'coding', node_id: 'hub' }
        ]}
        onFetchJobs={vi.fn().mockResolvedValue(sampleResponse)}
        onCreateJob={vi.fn()}
        onUpdateJob={vi.fn()}
        onDeleteJob={vi.fn()}
        onDispatchJob={onDispatchJob}
        onCreateJobSource={vi.fn()}
        onUpdateJobSource={vi.fn()}
        onDeleteJobSource={vi.fn()}
        onClose={vi.fn()}
      />
    )

    await screen.findByText('Fix login race condition')
    const select = screen.getByLabelText('Dispatch target') as HTMLSelectElement
    // Busy worker should not appear in reusable options
    expect(select.textContent).toContain('AuthWorker (macbook)')
    expect(select.textContent).not.toContain('BusyWorker')

    fireEvent.change(select, { target: { value: 'worker-42' } })
    fireEvent.click(screen.getByTitle('Dispatch to selected Worker Bot'))

    await waitFor(() => {
      expect(onDispatchJob).toHaveBeenCalledWith(sampleJob, {
        parent_bot_id: 'lead-1',
        target_bot_id: 'worker-42',
        repo_path: '/tmp/repo'
      })
    })
  })
})
