import React from 'react'
import {
  Code2,
  Eye,
  FileText,
  GitMerge,
  ListTodo,
  Search,
  SlidersHorizontal,
  Terminal
} from 'lucide-react'
import { formatModelDisplayLabel, getModelsForRuntime } from '../../utils/models'
import { TasksInspectorPane } from '../TaskPanel'
import { ReviewInspectorPane } from './panels/ReviewInspectorPane'
import { PreviewInspectorPane } from './panels/PreviewInspectorPane'
import type {
  InspectorLauncherEntry,
  InspectorPanelDef,
  InspectorPanelId,
  InspectorTab,
  InspectorTabKind,
  RightPaneMode
} from './types'

const BotSettingsPane = React.lazy(() =>
  import('../BotSettingsPane').then((m) => ({ default: m.BotSettingsPane }))
)
const CodeWorkspace = React.lazy(() =>
  import('../CodeWorkspace').then((m) => ({ default: m.CodeWorkspace }))
)
const TerminalPane = React.lazy(() =>
  import('../TerminalPane').then((m) => ({ default: m.TerminalPane }))
)

export const INSPECTOR_PANELS: readonly InspectorPanelDef[] = [
  {
    id: 'tasks',
    label: 'Tasks',
    icon: ListTodo,
    pinned: true,
    allowMaximize: false,
    getBadge: ({ childTasksCount }) =>
      childTasksCount > 0 ? childTasksCount : null,
    render: (ctx) => (
      <TasksInspectorPane
        parentBot={ctx.rootBot}
        activeBotId={ctx.bot.id}
        tasks={ctx.childTasks}
        runtimes={ctx.runtimes}
        onOpenFullTask={ctx.onSelectBot}
        onDelegateTask={ctx.onDelegateTask}
        onReuseTask={ctx.onReuseTask}
        onStopTask={ctx.onStopBot}
        onRemoveTask={ctx.onRemoveBot}
        onRespondApproval={ctx.onRespondBotApproval}
      />
    )
  },
  {
    id: 'memory',
    label: 'Bot 设置',
    title: 'Bot 设置（记忆与当前 Bot 配置）',
    icon: SlidersHorizontal,
    pinned: true,
    allowMaximize: false,
    render: (ctx) => {
      const runtimeModels = getModelsForRuntime(ctx.bot.runtime, ctx.runtimes)
      const modelOptions = [
        { value: '', label: 'Default' },
        ...(ctx.bot.model && !runtimeModels.includes(ctx.bot.model)
          ? [
              {
                value: ctx.bot.model,
                label: formatModelDisplayLabel(ctx.bot.model)
              }
            ]
          : []),
        ...runtimeModels.map((m) => ({
          value: m,
          label: formatModelDisplayLabel(m)
        }))
      ]
      return (
        <BotSettingsPane
          bot={ctx.bot}
          parentBotName={ctx.rootBot.name}
          onOpenParentBot={
            ctx.bot.parent_bot_id
              ? () => ctx.onSelectBot(ctx.rootBot.id)
              : undefined
          }
          modelOptions={modelOptions}
          memoryRevision={ctx.memoryRevision}
          onFetchMemory={ctx.onFetchBotMemory}
          onSaveFile={ctx.onSaveBotMemoryFile}
          onDeleteFile={ctx.onDeleteBotMemoryFile}
          onTriggerTidy={ctx.onTriggerBotMemoryTidy}
          onFetchHistory={ctx.onFetchBotMemoryHistory}
          onUndo={ctx.onUndoBotMemory}
          onUpdateModel={ctx.onUpdateModel}
          onUpdateModelConfig={ctx.onUpdateModelConfig}
          onUpdateSandbox={ctx.onUpdateSandbox}
          onUpdateCoordinatorMode={ctx.onUpdateCoordinatorMode}
          onSetPreviewUrl={ctx.onSetPreviewUrl}
          onCompact={ctx.onCompact}
          onOpenGlobalMemorySettings={ctx.onOpenBotMemorySettings}
        />
      )
    }
  },
  {
    id: 'review',
    label: 'Review',
    icon: GitMerge,
    allowMaximize: true,
    getBadge: ({ bot }) => ((bot.diff_files ?? 0) > 0 ? bot.diff_files! : null),
    render: (ctx) => (
      <ReviewInspectorPane
        diffSummary={ctx.diffSummary}
        diffLoading={ctx.diffLoading}
        traceFrames={ctx.traceFrames}
        traceIdx={ctx.traceIdx}
        tracePlaying={ctx.tracePlaying}
        setTraceIdx={ctx.setTraceIdx}
        setTracePlaying={ctx.setTracePlaying}
        verifyResult={ctx.verifyResult}
        prResult={ctx.prResult}
        prBusy={ctx.prBusy}
        mergeResult={ctx.mergeResult}
        mergeBusy={ctx.mergeBusy}
        onRefresh={ctx.onRefreshReview}
        onSendDiffComment={ctx.onSendDiffComment}
        onOpenFile={(p) => ctx.openFileTab(p, true)}
        onCreatePr={ctx.onCreatePr}
        onMerge={ctx.onMerge}
      />
    )
  },
  {
    id: 'preview',
    label: 'Preview',
    icon: Eye,
    allowMaximize: true,
    render: (ctx) => (
      <PreviewInspectorPane
        bot={ctx.bot}
        urlInput={ctx.urlInput}
        setUrlInput={ctx.setUrlInput}
        handleUrlSubmit={ctx.handleUrlSubmit}
        interactMode={ctx.interactMode}
        setInteractMode={ctx.setInteractMode}
        previewScale={ctx.previewScale}
        setPreviewScale={ctx.setPreviewScale}
        reloadKey={ctx.reloadKey}
        setReloadKey={ctx.setReloadKey}
        viewportFrame={ctx.viewportFrame}
        viewportRef={ctx.viewportRef}
        hasLiveUrl={ctx.hasLiveUrl}
        handleCdpClick={ctx.handleCdpClick}
        handleCdpWheel={ctx.handleCdpWheel}
        handleCdpKeyDown={ctx.handleCdpKeyDown}
        onBrowserInteract={ctx.onBrowserInteract}
        onClearHighlights={ctx.onClearHighlights}
        onSendAnnotation={ctx.onSendAnnotation}
        onHidePanel={() => ctx.setRightPane('hidden')}
      />
    )
  },
  {
    id: 'terminal',
    label: 'Terminal',
    icon: Terminal,
    allowMaximize: true,
    allowMultiple: true,
    render: (ctx) => (
      <div className="relative flex h-full min-h-0 flex-1 flex-col bg-[#0A0A0C]">
        <TerminalPane
          log={ctx.terminalLog}
          theme={ctx.theme}
          onInput={ctx.onSendTerminalInput}
          onResize={ctx.onResizeTerminal}
        />
      </div>
    )
  },
  {
    id: 'code',
    label: 'Files',
    icon: Code2,
    allowMaximize: true,
    render: (ctx) => (
      <div className="relative flex h-full flex-col">
        <CodeWorkspace
          botId={ctx.bot.id}
          theme={ctx.theme}
          maximized={ctx.inspectorMaximized}
          requestedFile={ctx.requestedCodeFile}
          requestedSidebarMode={ctx.requestedSidebarMode}
          requestedQuickOpenSeq={ctx.requestedQuickOpenSeq}
          hideInternalTabs
          onDirtyPathsChange={ctx.onDirtyPathsChange}
          onFetchTree={ctx.onFetchFileTree}
          onReadFile={ctx.onReadFile}
          onWriteFile={ctx.onWriteFile}
          onDeleteFile={ctx.onDeleteFile}
          onRenameFile={ctx.onRenameFile}
          onCreateDir={ctx.onCreateDir}
          onSearchFiles={ctx.onSearchFiles}
          onFileOpened={(p) => ctx.openFileTab(p, false)}
        />
      </div>
    )
  }
]

export const INSPECTOR_LAUNCHER_ENTRIES: readonly InspectorLauncherEntry[] = [
  {
    id: 'files',
    label: 'Browse Files',
    group: 'workspace',
    icon: Code2,
    onLaunch: (actions, nodeId) => {
      actions.openTab({
        id: 'files',
        kind: 'files',
        label: 'Files',
        nodeId
      })
      actions.setActiveFileTabPath(null)
      actions.requestSidebarMode('files')
      actions.setRightPane('code')
    }
  },
  {
    id: 'quick-open',
    label: 'Quick Open File…',
    group: 'workspace',
    icon: FileText,
    shortcut: '⌘P',
    onLaunch: (actions, nodeId) => {
      actions.openTab({
        id: 'files',
        kind: 'files',
        label: 'Files',
        nodeId
      })
      actions.setActiveFileTabPath(null)
      actions.setRightPane('code')
      actions.requestQuickOpen()
    }
  },
  {
    id: 'terminal',
    label: 'Terminal',
    group: 'workspace',
    icon: Terminal,
    onLaunch: (actions, nodeId) => {
      actions.openTab({
        id: 'terminal',
        kind: 'terminal',
        label: 'Terminal',
        nodeId
      })
      actions.setRightPane('terminal')
    }
  },
  {
    id: 'search',
    label: 'Search in Workspace',
    group: 'workspace',
    icon: Search,
    onLaunch: (actions, nodeId) => {
      actions.openTab({
        id: 'search',
        kind: 'search',
        label: 'Search',
        nodeId
      })
      actions.setActiveFileTabPath(null)
      actions.requestSidebarMode('search')
      actions.setRightPane('code')
    }
  },
  {
    id: 'review',
    label: 'Review & Diff',
    group: 'inspect',
    icon: GitMerge,
    getBadge: ({ bot }) => ((bot.diff_files ?? 0) > 0 ? bot.diff_files! : null),
    onLaunch: (actions, nodeId) => {
      actions.openTab({
        id: 'review',
        kind: 'review',
        label: 'Review',
        nodeId
      })
      actions.setRightPane('review')
    }
  },
  {
    id: 'preview',
    label: 'Live Preview',
    group: 'inspect',
    icon: Eye,
    onLaunch: (actions, nodeId) => {
      actions.openTab({
        id: 'preview',
        kind: 'preview',
        label: 'Preview',
        nodeId
      })
      actions.setRightPane('preview')
    }
  }
]

const PANEL_BY_ID = new Map<InspectorPanelId, InspectorPanelDef>(
  INSPECTOR_PANELS.map((p) => [p.id, p])
)

export function getInspectorPanel(
  pane: RightPaneMode
): InspectorPanelDef | undefined {
  if (pane === 'hidden') return undefined
  return PANEL_BY_ID.get(pane)
}

export function getPinnedPanels(): InspectorPanelDef[] {
  return INSPECTOR_PANELS.filter((p) => p.pinned)
}

export function isPanelMaximizable(pane: RightPaneMode): boolean {
  if (pane === 'hidden') return false
  return PANEL_BY_ID.get(pane)?.allowMaximize ?? false
}

export function resolveTabPanelId(
  tab: Pick<InspectorTab, 'kind'>
): InspectorPanelId {
  if (tab.kind === 'file' || tab.kind === 'files' || tab.kind === 'search') {
    return 'code'
  }
  return tab.kind
}

export function isTabActive(
  tab: InspectorTab,
  rightPane: RightPaneMode,
  activeFileTabPath: string | null
): boolean {
  if (tab.kind === 'file') {
    return rightPane === 'code' && activeFileTabPath === tab.path
  }
  if (tab.kind === 'files' || tab.kind === 'search') {
    return rightPane === 'code' && !activeFileTabPath
  }
  return rightPane === tab.kind
}

export function getTabIcon(
  kind: InspectorTabKind
): React.ComponentType<{ className?: string }> {
  if (kind === 'file') return FileText
  if (kind === 'search') return Search
  if (kind === 'files') return Code2
  return PANEL_BY_ID.get(kind)?.icon ?? FileText
}
