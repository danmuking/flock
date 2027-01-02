import { describe, expect, it } from 'vitest'
import {
  getInspectorPanel,
  getPinnedPanels,
  INSPECTOR_LAUNCHER_ENTRIES,
  INSPECTOR_PANELS,
  isPanelMaximizable,
  isTabActive,
  resolveTabPanelId,
  sanitizeInspectorTabsMap,
  type InspectorTab
} from '../index'

describe('inspector declarative registry', () => {
  it('registers all built-in panels with unique IDs', () => {
    const ids = INSPECTOR_PANELS.map((p) => p.id)
    expect(ids).toEqual(['tasks', 'memory', 'review', 'preview', 'terminal', 'code'])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('returns pinned panels in declared order', () => {
    const pinned = getPinnedPanels().map((p) => p.id)
    expect(pinned).toEqual(['tasks', 'memory'])
  })

  it('looks up panels by RightPaneMode and returns undefined for hidden', () => {
    expect(getInspectorPanel('hidden')).toBeUndefined()
    expect(getInspectorPanel('review')?.label).toBe('Review')
    expect(getInspectorPanel('code')?.label).toBe('Files')
  })

  it('enforces configurable allowMaximize per panel', () => {
    expect(isPanelMaximizable('hidden')).toBe(false)
    expect(isPanelMaximizable('tasks')).toBe(false)
    expect(isPanelMaximizable('memory')).toBe(false)
    expect(isPanelMaximizable('code')).toBe(true)
    expect(isPanelMaximizable('review')).toBe(true)
    expect(isPanelMaximizable('preview')).toBe(true)
    expect(isPanelMaximizable('terminal')).toBe(true)
  })

  it('resolves tab kinds to their owning panel IDs', () => {
    expect(resolveTabPanelId({ kind: 'file' })).toBe('code')
    expect(resolveTabPanelId({ kind: 'files' })).toBe('code')
    expect(resolveTabPanelId({ kind: 'search' })).toBe('code')
    expect(resolveTabPanelId({ kind: 'review' })).toBe('review')
    expect(resolveTabPanelId({ kind: 'preview' })).toBe('preview')
    expect(resolveTabPanelId({ kind: 'terminal' })).toBe('terminal')
  })

  it('computes active tab state accurately for file, workspace, and view tabs', () => {
    const fileTab: InspectorTab = {
      id: 'file:src/App.tsx',
      kind: 'file',
      label: 'App.tsx',
      path: 'src/App.tsx'
    }
    const filesTab: InspectorTab = { id: 'files', kind: 'files', label: 'Files' }
    const reviewTab: InspectorTab = { id: 'review', kind: 'review', label: 'Review' }

    expect(isTabActive(fileTab, 'code', 'src/App.tsx')).toBe(true)
    expect(isTabActive(fileTab, 'code', 'src/main.tsx')).toBe(false)
    expect(isTabActive(fileTab, 'review', 'src/App.tsx')).toBe(false)

    expect(isTabActive(filesTab, 'code', null)).toBe(true)
    expect(isTabActive(filesTab, 'code', 'src/App.tsx')).toBe(false)

    expect(isTabActive(reviewTab, 'review', null)).toBe(true)
    expect(isTabActive(reviewTab, 'preview', null)).toBe(false)
  })

  it('exposes grouped launcher entries', () => {
    const ids = INSPECTOR_LAUNCHER_ENTRIES.map((e) => e.id)
    expect(ids).toContain('files')
    expect(ids).toContain('quick-open')
    expect(ids).toContain('terminal')
    expect(ids).toContain('search')
    expect(ids).toContain('review')
    expect(ids).toContain('preview')
  })

  it('sanitizes persisted localStorage tab maps against corrupted or unknown entries', () => {
    expect(sanitizeInspectorTabsMap(null)).toEqual({})
    expect(sanitizeInspectorTabsMap([])).toEqual({})
    expect(sanitizeInspectorTabsMap('bad')).toEqual({})

    const cleaned = sanitizeInspectorTabsMap({
      'bot-1': [
        { id: 'review', kind: 'review', label: 'Review', nodeId: 'hub' },
        { id: 'file:a.ts', kind: 'file', label: 'a.ts', path: 'a.ts' },
        { id: 'bad-kind', kind: 'unknown_kind', label: 'Bad' },
        { id: '', kind: 'terminal', label: 'Missing id' },
        null
      ],
      'bot-empty': [{ id: 'x', kind: 'invalid', label: 'Invalid' }]
    })

    expect(cleaned).toEqual({
      'bot-1': [
        { id: 'review', kind: 'review', label: 'Review', nodeId: 'hub' },
        { id: 'file:a.ts', kind: 'file', label: 'a.ts', path: 'a.ts' }
      ]
    })
  })
})
