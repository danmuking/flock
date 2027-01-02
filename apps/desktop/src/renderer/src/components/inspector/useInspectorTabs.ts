import { useCallback, useEffect, useMemo, useState } from 'react'
import { getInspectorPanel, isTabActive } from './registry'
import type { InspectorTab, RightPaneMode } from './types'

export const INSPECTOR_TABS_STORAGE_KEY = 'flock:inspector_tabs_v1'

const VALID_TAB_KINDS = new Set<string>([
  'file',
  'files',
  'search',
  'review',
  'preview',
  'terminal',
  'memory',
  'tasks'
])

export function sanitizeInspectorTabsMap(
  raw: unknown
): Record<string, InspectorTab[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, InspectorTab[]> = {}
  for (const [botId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!botId || !Array.isArray(value)) continue
    const clean: InspectorTab[] = []
    for (const item of value) {
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      if (
        typeof obj.id !== 'string' ||
        !obj.id ||
        typeof obj.kind !== 'string' ||
        !VALID_TAB_KINDS.has(obj.kind) ||
        typeof obj.label !== 'string' ||
        !obj.label
      ) {
        continue
      }
      clean.push({
        id: obj.id,
        kind: obj.kind as InspectorTab['kind'],
        label: obj.label,
        ...(typeof obj.path === 'string' && obj.path ? { path: obj.path } : {}),
        ...(typeof obj.nodeId === 'string' && obj.nodeId
          ? { nodeId: obj.nodeId }
          : {}),
        ...(obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta)
          ? { meta: obj.meta as Record<string, unknown> }
          : {})
      })
    }
    if (clean.length > 0) {
      out[botId] = clean
    }
  }
  return out
}

export function loadInspectorTabsMap(): Record<string, InspectorTab[]> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {}
    const raw = window.localStorage.getItem(INSPECTOR_TABS_STORAGE_KEY)
    if (!raw) return {}
    return sanitizeInspectorTabsMap(JSON.parse(raw))
  } catch {
    return {}
  }
}

export interface UseInspectorTabsOptions {
  botId: string
  botNodeId: string
  rightPane: RightPaneMode
  setRightPane: (pane: RightPaneMode) => void
  onRequestCodeFile: (path: string) => void
  onRequestSidebarMode: (mode: 'files' | 'search') => void
}

export function useInspectorTabs({
  botId,
  botNodeId,
  rightPane,
  setRightPane,
  onRequestCodeFile,
  onRequestSidebarMode
}: UseInspectorTabsOptions) {
  const [dynamicTabsByBot, setDynamicTabsByBot] = useState<
    Record<string, InspectorTab[]>
  >(() => loadInspectorTabsMap())

  useEffect(() => {
    try {
      window.localStorage.setItem(
        INSPECTOR_TABS_STORAGE_KEY,
        JSON.stringify(dynamicTabsByBot)
      )
    } catch {
      // Ignore storage quota errors
    }
  }, [dynamicTabsByBot])

  const [activeFileTabPathByBot, setActiveFileTabPathByBot] = useState<
    Record<string, string | null>
  >({})

  const [dirtyFilePathsByBot, setDirtyFilePathsByBot] = useState<
    Record<string, string[]>
  >({})

  const [launcherNodeId, setLauncherNodeId] = useState<string>(botNodeId)

  useEffect(() => {
    setLauncherNodeId(botNodeId)
  }, [botId, botNodeId])

  const dynamicTabs = dynamicTabsByBot[botId] ?? []
  const activeFileTabPath = activeFileTabPathByBot[botId] ?? null

  const dirtyFilePathSet = useMemo(
    () => new Set(dirtyFilePathsByBot[botId] ?? []),
    [dirtyFilePathsByBot, botId]
  )

  const setActiveFileTabPath = useCallback(
    (path: string | null) => {
      setActiveFileTabPathByBot((prev) => ({ ...prev, [botId]: path }))
    },
    [botId]
  )

  const setDirtyFilePaths = useCallback(
    (paths: string[]) => {
      setDirtyFilePathsByBot((prev) => ({ ...prev, [botId]: paths }))
    },
    [botId]
  )

  const openTab = useCallback(
    (tab: InspectorTab) => {
      setDynamicTabsByBot((prev) => {
        const cur = prev[botId] ?? []
        if (cur.some((t) => t.id === tab.id)) return prev
        return { ...prev, [botId]: [...cur, tab] }
      })
    },
    [botId]
  )

  const openFileTab = useCallback(
    (filePath: string, requestLoad = true, nodeId?: string) => {
      const clean = filePath.trim()
      if (!clean) return
      const label = clean.split('/').pop() || clean
      openTab({
        id: `file:${clean}`,
        kind: 'file',
        label,
        path: clean,
        nodeId: nodeId ?? botNodeId
      })
      setActiveFileTabPathByBot((prev) => ({ ...prev, [botId]: clean }))
      setRightPane('code')
      if (requestLoad) {
        onRequestCodeFile(clean)
      }
    },
    [botId, botNodeId, openTab, setRightPane, onRequestCodeFile]
  )

  const reorderTab = useCallback(
    (sourceId: string, targetId: string) => {
      if (!sourceId || !targetId || sourceId === targetId) return
      setDynamicTabsByBot((prev) => {
        const cur = prev[botId] ?? []
        const fromIdx = cur.findIndex((t) => t.id === sourceId)
        const toIdx = cur.findIndex((t) => t.id === targetId)
        if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return prev
        const next = [...cur]
        const [moved] = next.splice(fromIdx, 1)
        next.splice(toIdx, 0, moved)
        return { ...prev, [botId]: next }
      })
    },
    [botId]
  )

  const closeTab = useCallback(
    (tabId: string) => {
      const cur = dynamicTabsByBot[botId] ?? []
      const idx = cur.findIndex((t) => t.id === tabId)
      if (idx === -1) return
      const closing = cur[idx]
      const next = cur.filter((t) => t.id !== tabId)
      setDynamicTabsByBot((prev) => ({ ...prev, [botId]: next }))

      if (!isTabActive(closing, rightPane, activeFileTabPath)) return

      const fallback = next[Math.min(idx, next.length - 1)]
      if (!fallback) {
        setActiveFileTabPathByBot((prev) => ({ ...prev, [botId]: null }))
        setRightPane('tasks')
        return
      }
      if (fallback.kind === 'file' && fallback.path) {
        setActiveFileTabPathByBot((prev) => ({
          ...prev,
          [botId]: fallback.path ?? null
        }))
        setRightPane('code')
        onRequestCodeFile(fallback.path)
      } else if (
        fallback.kind === 'files' ||
        fallback.kind === 'search' ||
        fallback.kind === 'file'
      ) {
        setActiveFileTabPathByBot((prev) => ({ ...prev, [botId]: null }))
        setRightPane('code')
        if (fallback.kind === 'search') {
          onRequestSidebarMode('search')
        }
      } else {
        setRightPane(fallback.kind)
      }
    },
    [
      dynamicTabsByBot,
      botId,
      rightPane,
      activeFileTabPath,
      setRightPane,
      onRequestCodeFile,
      onRequestSidebarMode
    ]
  )

  // Auto-ensure a dynamic tab when switching rightPane to a non-pinned panel.
  // Intentionally omits botId from deps so switching Bots never mutates the
  // newly selected Bot's persisted tabs (see specs/per-bot-view-state.md).
  useEffect(() => {
    if (rightPane === 'hidden') return
    const def = getInspectorPanel(rightPane)
    if (!def || def.pinned) return
    if (rightPane === 'code') {
      if (!activeFileTabPath) {
        openTab({
          id: 'files',
          kind: 'files',
          label: def.label,
          nodeId: botNodeId
        })
      }
      return
    }
    openTab({
      id: rightPane,
      kind: rightPane,
      label: def.label,
      nodeId: botNodeId
    })
  }, [rightPane, activeFileTabPath]) // eslint-disable-line react-hooks/exhaustive-deps

  return {
    dynamicTabs,
    activeFileTabPath,
    dirtyFilePathSet,
    launcherNodeId,
    setLauncherNodeId,
    setActiveFileTabPath,
    setDirtyFilePaths,
    openTab,
    openFileTab,
    closeTab,
    reorderTab
  }
}
