import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { Maximize2, Minimize2, PanelRightClose, Plus, X } from 'lucide-react'
import { SPRING_SNAPPY } from '../../utils/motion'
import type { BotState, DeviceNode } from '../../types/protocol'
import {
  getInspectorPanel,
  getPinnedPanels,
  getTabIcon,
  INSPECTOR_LAUNCHER_ENTRIES,
  isPanelMaximizable,
  isTabActive,
  resolveTabPanelId
} from './registry'
import type {
  InspectorLauncherActions,
  InspectorPanelBadgeContext,
  InspectorTab,
  RightPaneMode
} from './types'

export interface InspectorTabBarProps {
  bot: BotState
  botNodeId: string
  nodes: DeviceNode[]
  childTasksCount: number
  rightPane: RightPaneMode
  inspectorMaximized: boolean
  leftSidebarOpen: boolean
  isMacDesktop: boolean
  dynamicTabs: InspectorTab[]
  activeFileTabPath: string | null
  dirtyFilePathSet: Set<string>
  launcherNodeId: string
  setLauncherNodeId: (nodeId: string) => void
  onSelectPane: (pane: RightPaneMode) => void
  onOpenFileTab: (filePath: string, requestLoad?: boolean, nodeId?: string) => void
  onCloseTab: (tabId: string) => void
  onReorderTab: (sourceId: string, targetId: string) => void
  onToggleMaximize: () => void
  launcherActions: InspectorLauncherActions
}

export const InspectorTabBar: React.FC<InspectorTabBarProps> = ({
  bot,
  botNodeId,
  nodes,
  childTasksCount,
  rightPane,
  inspectorMaximized,
  leftSidebarOpen,
  isMacDesktop,
  dynamicTabs,
  activeFileTabPath,
  dirtyFilePathSet,
  launcherNodeId,
  setLauncherNodeId,
  onSelectPane,
  onOpenFileTab,
  onCloseTab,
  onReorderTab,
  onToggleMaximize,
  launcherActions
}) => {
  const [addTabMenuOpen, setAddTabMenuOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(
    null
  )
  const addTabButtonRef = useRef<HTMLButtonElement | null>(null)
  const addTabMenuRef = useRef<HTMLDivElement | null>(null)
  const [dragTabId, setDragTabId] = useState<string | null>(null)
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null)

  useLayoutEffect(() => {
    if (!addTabMenuOpen) {
      setMenuPos(null)
      return
    }
    const updatePos = () => {
      const rect = addTabButtonRef.current?.getBoundingClientRect()
      if (!rect) return
      const menuWidth = 224
      const left = Math.max(
        8,
        Math.min(rect.left, window.innerWidth - menuWidth - 8)
      )
      setMenuPos({ top: rect.bottom + 4, left })
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    return () => window.removeEventListener('resize', updatePos)
  }, [addTabMenuOpen])

  useEffect(() => {
    if (!addTabMenuOpen) return
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        addTabMenuRef.current?.contains(target) ||
        addTabButtonRef.current?.contains(target)
      ) {
        return
      }
      setAddTabMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAddTabMenuOpen(false)
    }
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [addTabMenuOpen])

  const badgeCtx: InspectorPanelBadgeContext = { bot, childTasksCount }
  const pinnedPanels = getPinnedPanels()
  const canMaximize = isPanelMaximizable(rightPane)

  return (
    <div
      className={`titlebar-drag flex h-10 shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] bg-white pr-2.5 dark:border-white/[0.08] dark:bg-[#09090B] ${
        inspectorMaximized && !leftSidebarOpen && isMacDesktop
          ? 'pl-[76px]'
          : 'pl-2.5'
      }`}
    >
      <div className="titlebar-no-drag flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-[11px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {/* Pinned Panels */}
        {pinnedPanels.map((panel) => {
          const Icon = panel.icon
          const active = rightPane === panel.id
          const badge = panel.getBadge?.(badgeCtx) ?? null
          return (
            <button
              key={panel.id}
              type="button"
              onClick={() => onSelectPane(panel.id)}
              title={panel.title}
              className={`flock-press relative flex shrink-0 items-center gap-1 rounded-md px-2 py-1 transition-colors ${
                active
                  ? 'font-medium text-neutral-950 dark:text-neutral-100'
                  : 'text-neutral-500 hover:bg-black/[0.03] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="bot-stage-right-tab"
                  transition={SPRING_SNAPPY}
                  className="pointer-events-none absolute inset-0 rounded-md bg-black/[0.06] dark:bg-white/[0.1]"
                />
              )}
              <Icon className="relative z-10 h-3 w-3 shrink-0" />
              <span className="relative z-10">{panel.label}</span>
              {badge !== null && (
                <span className="relative z-10 rounded bg-black/[0.06] px-1 font-mono text-[10px] dark:bg-white/[0.1]">
                  {badge}
                </span>
              )}
            </button>
          )
        })}

        {/* Dynamic per-file & on-demand view tabs */}
        {dynamicTabs.map((tab) => {
          const active = isTabActive(tab, rightPane, activeFileTabPath)
          const isDragging = dragTabId === tab.id
          const isDropTarget =
            dragOverTabId === tab.id &&
            dragTabId !== null &&
            dragTabId !== tab.id
          const isDirtyFileTab =
            tab.kind === 'file' &&
            Boolean(tab.path && dirtyFilePathSet.has(tab.path))
          const showNodeBadge = Boolean(tab.nodeId && tab.nodeId !== botNodeId)
          const Icon = getTabIcon(tab.kind)
          const panelDef = getInspectorPanel(resolveTabPanelId(tab))
          const badge =
            tab.kind !== 'file' && tab.kind !== 'files' && tab.kind !== 'search'
              ? (panelDef?.getBadge?.(badgeCtx) ?? null)
              : null

          return (
            <div
              key={tab.id}
              draggable
              onDragStart={(e) => {
                setDragTabId(tab.id)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', tab.id)
              }}
              onDragOver={(e) => {
                if (!dragTabId || dragTabId === tab.id) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (dragOverTabId !== tab.id) {
                  setDragOverTabId(tab.id)
                }
              }}
              onDragLeave={() => {
                if (dragOverTabId === tab.id) {
                  setDragOverTabId(null)
                }
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (dragTabId && dragTabId !== tab.id) {
                  onReorderTab(dragTabId, tab.id)
                }
                setDragTabId(null)
                setDragOverTabId(null)
              }}
              onDragEnd={() => {
                setDragTabId(null)
                setDragOverTabId(null)
              }}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  onCloseTab(tab.id)
                }
              }}
              onClick={() => {
                if (tab.kind === 'file' && tab.path) {
                  onOpenFileTab(tab.path, true, tab.nodeId)
                } else if (tab.kind === 'search') {
                  launcherActions.setActiveFileTabPath(null)
                  launcherActions.requestSidebarMode('search')
                  onSelectPane('code')
                } else if (tab.kind === 'files' || tab.kind === 'file') {
                  launcherActions.setActiveFileTabPath(null)
                  launcherActions.requestSidebarMode('files')
                  onSelectPane('code')
                } else {
                  onSelectPane(tab.kind)
                }
              }}
              title={`${tab.path || tab.label}${tab.nodeId ? ` · node:${tab.nodeId}` : ''}`}
              className={`group relative flex max-w-[180px] shrink-0 cursor-pointer select-none items-center gap-1 rounded-md py-1 pl-2 pr-1 transition-all duration-150 ${
                active
                  ? 'bg-black/[0.06] font-medium text-neutral-950 dark:bg-white/[0.1] dark:text-neutral-100'
                  : 'text-neutral-500 hover:bg-black/[0.035] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
              } ${isDragging ? 'scale-[0.96] opacity-45' : ''}`}
            >
              {isDropTarget && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -left-0.5 bottom-1 top-1 w-0.5 rounded-full bg-sky-500 shadow-[0_0_6px_rgba(14,165,233,0.75)]"
                />
              )}
              <Icon
                className={`h-3 w-3 shrink-0 ${tab.kind === 'file' ? 'opacity-75' : ''}`}
              />
              <span className="truncate">{tab.label}</span>
              {showNodeBadge && (
                <span className="shrink-0 rounded bg-sky-500/12 px-1 font-mono text-[9px] font-medium text-sky-700 dark:text-sky-300">
                  {tab.nodeId}
                </span>
              )}
              {isDirtyFileTab && (
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                  title="Unsaved changes"
                />
              )}
              {badge !== null && (
                <span className="rounded bg-black/[0.06] px-1 font-mono text-[10px] dark:bg-white/[0.1]">
                  {badge}
                </span>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onCloseTab(tab.id)
                }}
                className={`ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded transition-opacity hover:bg-black/[0.08] hover:text-neutral-950 dark:hover:bg-white/[0.12] dark:hover:text-white ${
                  active
                    ? 'opacity-70 hover:opacity-100'
                    : 'opacity-0 group-hover:opacity-70 hover:!opacity-100'
                }`}
                title={`Close ${tab.label}`}
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          )
        })}

        {/* + Add Tab Launcher (Portal-rendered so overflow-x-auto never clips it) */}
        <div className="relative shrink-0">
          <button
            ref={addTabButtonRef}
            type="button"
            aria-expanded={addTabMenuOpen}
            aria-haspopup="menu"
            onClick={() => setAddTabMenuOpen((v) => !v)}
            className={`flock-press flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
              addTabMenuOpen
                ? 'bg-black/[0.07] text-neutral-950 dark:bg-white/[0.12] dark:text-white'
                : 'text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
            }`}
            title="Open a tab (Files, Terminal, Search, Review, Preview)"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          {addTabMenuOpen &&
            menuPos &&
            typeof document !== 'undefined' &&
            createPortal(
              <div
                ref={addTabMenuRef}
                role="menu"
                style={{ top: menuPos.top, left: menuPos.left }}
                className="flock-pop-in fixed z-[100] w-56 overflow-hidden rounded-xl border border-black/[0.09] bg-white p-1.5 shadow-xl dark:border-white/[0.1] dark:bg-[#111114]"
              >
                {nodes.length > 1 && (
                  <div className="mb-1.5 border-b border-black/[0.06] pb-1.5 dark:border-white/[0.08]">
                    <div className="mb-1 px-1.5 text-[9.5px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                      Target Device
                    </div>
                    <div className="flex flex-wrap gap-1 px-1">
                      {nodes.map((node) => {
                        const selectedNode = launcherNodeId === node.id
                        return (
                          <button
                            key={node.id}
                            type="button"
                            onClick={() => setLauncherNodeId(node.id)}
                            className={`flock-press inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[10px] transition-colors ${
                              selectedNode
                                ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                                : 'bg-black/[0.04] text-neutral-600 hover:bg-black/[0.08] dark:bg-white/[0.06] dark:text-neutral-300 dark:hover:bg-white/[0.1]'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                node.online ? 'bg-emerald-500' : 'bg-neutral-400'
                              }`}
                            />
                            {node.name}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                {INSPECTOR_LAUNCHER_ENTRIES.map((entry, idx) => {
                  const prevGroup =
                    idx > 0 ? INSPECTOR_LAUNCHER_ENTRIES[idx - 1].group : null
                  const showDivider = prevGroup !== null && prevGroup !== entry.group
                  const Icon = entry.icon
                  const badge = entry.getBadge?.(badgeCtx) ?? null
                  return (
                    <React.Fragment key={entry.id}>
                      {showDivider && (
                        <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.07]" />
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setAddTabMenuOpen(false)
                          entry.onLaunch(launcherActions, launcherNodeId)
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-neutral-700 hover:bg-black/[0.045] hover:text-neutral-950 dark:text-neutral-200 dark:hover:bg-white/[0.07] dark:hover:text-white"
                      >
                        <span className="flex items-center gap-2">
                          <Icon className="h-3.5 w-3.5 text-neutral-400" />
                          {entry.label}
                        </span>
                        {entry.shortcut ? (
                          <kbd className="font-mono text-[9.5px] text-neutral-400">
                            {entry.shortcut}
                          </kbd>
                        ) : badge !== null ? (
                          <span className="rounded bg-black/[0.06] px-1 font-mono text-[10px] dark:bg-white/[0.1]">
                            {badge}
                          </span>
                        ) : null}
                      </button>
                    </React.Fragment>
                  )
                })}
              </div>,
              document.body
            )}
        </div>
      </div>

      <div className="titlebar-no-drag flex items-center gap-0.5">
        {canMaximize && (
          <button
            type="button"
            onClick={onToggleMaximize}
            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
            title={inspectorMaximized ? 'Restore split view' : 'Expand panel'}
          >
            {inspectorMaximized ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        )}
        <button
          type="button"
          onClick={() => onSelectPane('hidden')}
          className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
          title="Collapse right sidebar (⌘\)"
        >
          <PanelRightClose className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}
