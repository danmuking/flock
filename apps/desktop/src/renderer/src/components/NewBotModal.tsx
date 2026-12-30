import React, { useEffect, useRef, useState } from 'react'
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderGit2,
  GitBranch,
  Globe,
  Laptop,
  Link2,
  RefreshCw,
  Server,
  Shield,
  X
} from 'lucide-react'
import {
  CONTEXT_WINDOW_PRESETS,
  REASONING_EFFORT_OPTIONS,
  supportsNativeReasoningEffort,
  type AgentRuntime,
  type BotState,
  type CoordinatorMode,
  type CreateBotRequest,
  type DeviceNode,
  type DirectoryListResponse,
  type ReasoningEffort,
  type RuntimeInfo,
  type SandboxMode,
  type WorkspaceGitInfo
} from '../types/protocol'
import type { FlockSettings } from '../hooks/useSettings'
import {
  FALLBACK_RUNTIMES,
  formatModelDisplayLabel,
  getModelsForRuntime
} from '../utils/models'
import { RemoteFolderBrowser } from './RemoteFolderBrowser'
import { UiSelect, type UiSelectOption } from './UiSelect'

interface NewBotModalProps {
  open: boolean
  isFirstBot?: boolean
  disabled: boolean
  bots: BotState[]
  nodes?: DeviceNode[]
  defaultNodeId?: string
  serverUrl?: string
  runtimes: RuntimeInfo[]
  settings: FlockSettings
  onRefreshRuntimes: () => Promise<void>
  onFetchWorkspaceInfo: (path?: string) => Promise<WorkspaceGitInfo | null>
  onListDirectories?: (
    path?: string,
    nodeId?: string
  ) => Promise<DirectoryListResponse>
  onOpenSettings: () => void
  onClose: () => void
  onCreate: (req: CreateBotRequest) => void
}

const REPO_STORAGE_KEY = 'flock:last_repo_path'

function repoStorageKeyForNode(nodeId: string): string {
  return `${REPO_STORAGE_KEY}:${nodeId || 'hub'}`
}

function pathMatchesNodeOs(path: string, node?: DeviceNode | null): boolean {
  const trimmed = path.trim()
  if (!trimmed || !node) return true
  if (node.os === 'linux' && trimmed.startsWith('/Users/')) return false
  if (node.os === 'macos' && /^\/(root|home\/)\b/.test(trimmed)) return false
  return true
}

export function resolveDefaultRepoForNode(
  node: DeviceNode | null | undefined,
  nodeId: string,
  settingsDefaultRepoPath?: string
): string {
  if (typeof window !== 'undefined') {
    const perNode = window.localStorage.getItem(repoStorageKeyForNode(nodeId))
    if (perNode && pathMatchesNodeOs(perNode, node)) {
      return perNode
    }
  }
  if (node?.default_workdir?.trim()) {
    return node.default_workdir.trim()
  }
  if (settingsDefaultRepoPath && pathMatchesNodeOs(settingsDefaultRepoPath, node)) {
    return settingsDefaultRepoPath
  }
  if (typeof window !== 'undefined') {
    const legacy = window.localStorage.getItem(REPO_STORAGE_KEY)
    if (legacy && pathMatchesNodeOs(legacy, node)) {
      return legacy
    }
  }
  return ''
}

export function isLoopbackServerUrl(url?: string): boolean {
  if (!url) return true
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return true
  }
}

export function shouldUseNativeDirectoryPicker(
  selectedNode: DeviceNode | null,
  serverUrl?: string
): boolean {
  if (typeof window === 'undefined' || !window.flockNative?.pickDirectory) {
    return false
  }
  const serverIsLocal = isLoopbackServerUrl(serverUrl)
  if (!selectedNode) {
    return serverIsLocal
  }
  const nodeIsHub = selectedNode.is_local || selectedNode.id === 'hub'
  return nodeIsHub && serverIsLocal
}

export const NewBotModal: React.FC<NewBotModalProps> = ({
  open,
  isFirstBot = false,
  disabled,
  bots,
  nodes = [],
  defaultNodeId,
  serverUrl,
  runtimes,
  settings,
  onRefreshRuntimes,
  onFetchWorkspaceInfo,
  onListDirectories,
  onOpenSettings,
  onClose,
  onCreate
}) => {
  const nameInputRef = useRef<HTMLInputElement | null>(null)
  const initialNodeId =
    defaultNodeId && defaultNodeId !== 'all' ? defaultNodeId : 'hub'
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState(false)
  const [remoteBrowserOpen, setRemoteBrowserOpen] = useState(false)
  const [selectedNodeId, setSelectedNodeId] = useState<string>(initialNodeId)
  const [runtime, setRuntime] = useState<AgentRuntime>(settings.defaultRuntime)
  const [model, setModel] = useState(settings.defaultModel || '')
  const [contextWindow, setContextWindow] = useState<number>(
    settings.defaultContextWindow ?? 0
  )
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(
    settings.defaultReasoningEffort ?? 'auto'
  )
  const [customModelMode, setCustomModelMode] = useState(false)
  const [repoPath, setRepoPath] = useState(() => {
    const target = nodes.find((n) => n.id === initialNodeId) ?? null
    return resolveDefaultRepoForNode(target, initialNodeId, settings.defaultRepoPath)
  })
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>(
    settings.defaultSandboxMode
  )
  const [coordinatorMode, setCoordinatorMode] =
    useState<CoordinatorMode>('strict')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [previewUrl, setPreviewUrl] = useState('')
  const [dependsOnId, setDependsOnId] = useState('')
  const [initialGoal, setInitialGoal] = useState('')
  const [workspaceInfo, setWorkspaceInfo] = useState<WorkspaceGitInfo | null>(
    null
  )
  const [copiedInstall, setCopiedInstall] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes

  useEffect(() => {
    if (!open) return
    const nextNodeId =
      defaultNodeId && defaultNodeId !== 'all' ? defaultNodeId : 'hub'
    const target = nodesRef.current.find((n) => n.id === nextNodeId) ?? null
    setName('')
    setNameError(false)
    setRemoteBrowserOpen(false)
    setSelectedNodeId(nextNodeId)
    setRuntime(settings.defaultRuntime)
    setModel(settings.defaultModel || '')
    setContextWindow(settings.defaultContextWindow ?? 0)
    setReasoningEffort(settings.defaultReasoningEffort ?? 'auto')
    setSandboxMode(settings.defaultSandboxMode)
    setCoordinatorMode('strict')
    setRepoPath(
      resolveDefaultRepoForNode(target, nextNodeId, settings.defaultRepoPath)
    )
    setPreviewUrl('')
    setDependsOnId('')
    setInitialGoal('')
    setShowAdvanced(false)
    window.setTimeout(() => nameInputRef.current?.focus(), 20)
  }, [
    open,
    defaultNodeId,
    settings.defaultRuntime,
    settings.defaultModel,
    settings.defaultContextWindow,
    settings.defaultReasoningEffort,
    settings.defaultSandboxMode,
    settings.defaultRepoPath
  ])

  useEffect(() => {
    if (!open || disabled) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void onFetchWorkspaceInfo(repoPath.trim() || undefined).then((info) => {
        if (!cancelled) setWorkspaceInfo(info)
      })
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, disabled, repoPath, onFetchWorkspaceInfo])

  if (!open) return null

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? null
  const effectiveRuntimes =
    selectedNode && selectedNode.runtimes.length > 0
      ? selectedNode.runtimes
      : runtimes
  const installedRuntimes = effectiveRuntimes.filter((r) => r.installed)
  const uninstalledRuntimes = effectiveRuntimes.filter((r) => !r.installed)
  const selectedRuntimeInfo =
    effectiveRuntimes.find((r) => r.id === runtime) ?? null

  const updateRepoPath = (next: string, nodeIdOverride?: string) => {
    const targetId = nodeIdOverride ?? selectedNodeId
    setRepoPath(next)
    if (next.trim()) {
      window.localStorage.setItem(repoStorageKeyForNode(targetId), next.trim())
    } else {
      window.localStorage.removeItem(repoStorageKeyForNode(targetId))
    }
  }

  const useNativePicker = shouldUseNativeDirectoryPicker(selectedNode, serverUrl)

  const handlePickRepo = async () => {
    if (useNativePicker && window.flockNative?.pickDirectory) {
      const picked = await window.flockNative.pickDirectory()
      if (picked) {
        updateRepoPath(picked)
      }
      return
    }
    if (onListDirectories) {
      setRemoteBrowserOpen(true)
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (disabled) return
    if (!name.trim()) {
      setNameError(true)
      nameInputRef.current?.focus()
      return
    }
    const isRemoteNode = Boolean(
      selectedNode && !selectedNode.is_local && selectedNode.id !== 'hub'
    )
    onCreate({
      name: name.trim(),
      goal: initialGoal.trim(),
      node_id: isRemoteNode ? selectedNode!.id : undefined,
      runtime,
      model: runtime === 'shell' ? undefined : model.trim() || undefined,
      context_window:
        runtime === 'shell' || contextWindow <= 0 ? undefined : contextWindow,
      reasoning_effort: runtime === 'shell' ? undefined : reasoningEffort,
      sandbox_mode: sandboxMode,
      coordinator_mode: runtime === 'shell' ? 'direct' : coordinatorMode,
      depends_on: dependsOnId ? [dependsOnId] : [],
      repo_path: repoPath.trim() || undefined,
      preview_url: previewUrl.trim() || undefined,
      command: settings.customCommand.trim() || undefined,
      enable_cdp: settings.enableCdpByDefault
    })
    onClose()
  }

  const availableModels = getModelsForRuntime(runtime, effectiveRuntimes)
  const isPresetModel = !model || availableModels.includes(model)

  return (
    <>
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px] dark:bg-black/70"
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="flock-pop-in flex max-h-[92vh] w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-black/[0.09] bg-white shadow-2xl dark:border-white/[0.09] dark:bg-[#0F0F12]"
      >
        {/* Header */}
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-black/[0.06] px-5 dark:border-white/[0.06]">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-neutral-500 dark:text-neutral-400" />
            <h2 className="text-sm font-medium tracking-tight text-neutral-950 dark:text-neutral-100">
              {isFirstBot ? 'Create your first Bot' : 'New Bot'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
            title="Close (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </header>

        {/* Configuration Fields */}
        <div className="flex flex-col gap-4 overflow-y-auto p-5">
          {/* Bot Name (Required) */}
          <label className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                Bot Name <span className="text-rose-500">*</span>
              </span>
              {nameError && (
                <span className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                  Required
                </span>
              )}
            </div>
            <input
              ref={nameInputRef}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (nameError && e.target.value.trim()) setNameError(false)
              }}
              placeholder="e.g. checkout-ui, api-refactor, qa-runner"
              className={`rounded-xl border px-3 py-2 text-xs font-medium text-neutral-950 placeholder:font-normal placeholder:text-neutral-400 focus:outline-none dark:bg-[#121216] dark:text-neutral-100 dark:placeholder:text-neutral-500 ${
                nameError
                  ? 'border-rose-400 bg-rose-50/40 dark:border-rose-500/50 dark:bg-rose-500/10'
                  : 'border-black/[0.09] bg-[#FAFAFA] focus:border-neutral-900/35 focus:bg-white dark:border-white/[0.09] dark:focus:border-white/30'
              }`}
            />
          </label>

          {/* Target Device Node (shown when multiple devices are connected) */}
          {nodes.length > 1 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-medium text-neutral-800 dark:text-neutral-200">
                  {selectedNode?.os === 'macos' ? (
                    <Laptop className="h-3.5 w-3.5 text-neutral-500" />
                  ) : (
                    <Server className="h-3.5 w-3.5 text-neutral-500" />
                  )}
                  Target Device
                </span>
                <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
                  {nodes.filter((n) => n.online).length} online
                </span>
              </div>
              <UiSelect
                value={selectedNodeId}
                options={nodes.map((n) => ({
                  value: n.id,
                  label: n.name,
                  badge: n.is_local ? `${n.os} · Hub` : `${n.os} · Remote`
                }))}
                onChange={(nextNodeId) => {
                  setSelectedNodeId(nextNodeId)
                  const target = nodes.find((n) => n.id === nextNodeId) ?? null
                  setRepoPath(
                    resolveDefaultRepoForNode(
                      target,
                      nextNodeId,
                      settings.defaultRepoPath
                    )
                  )
                }}
              />
            </div>
          )}

          {/* Agent Runtime + Model */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                  Agent Runtime
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    setRefreshing(true)
                    try {
                      await onRefreshRuntimes()
                    } finally {
                      window.setTimeout(() => setRefreshing(false), 300)
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`}
                  />
                  Refresh
                </button>
              </div>
              <UiSelect
                value={runtime}
                options={
                  runtimes.length > 0
                    ? ([
                        ...installedRuntimes.map((r) => ({
                          value: r.id,
                          label: r.label,
                          badge: r.binary
                        })),
                        ...uninstalledRuntimes.map((r) => ({
                          value: r.id,
                          label: r.label,
                          badge: 'not installed'
                        }))
                      ] satisfies UiSelectOption[])
                    : FALLBACK_RUNTIMES.map((r) => ({
                        value: r.id,
                        label: r.label
                      }))
                }
                onChange={(val) => {
                  const nextRt = val as AgentRuntime
                  setRuntime(nextRt)
                  const nextModels = getModelsForRuntime(nextRt, runtimes)
                  if (model && !nextModels.includes(model) && !customModelMode) {
                    setModel('')
                  }
                }}
                ariaLabel="Agent Runtime"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                    Model
                  </span>
                  {selectedRuntimeInfo?.models_source === 'acp' && (
                    <span
                      className="rounded bg-emerald-500/10 px-1.5 py-0.25 text-[9px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                      title={`Loaded live via ACP session/new from ${selectedRuntimeInfo.binary}`}
                    >
                      from ACP
                    </span>
                  )}
                  {selectedRuntimeInfo?.models_source === 'cli' && (
                    <span
                      className="rounded bg-emerald-500/10 px-1.5 py-0.25 text-[9px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                      title={`Loaded live from ${selectedRuntimeInfo.binary}`}
                    >
                      from CLI
                    </span>
                  )}
                  {selectedRuntimeInfo?.models_source === 'config' && (
                    <span
                      className="rounded bg-black/[0.05] px-1.5 py-0.25 text-[9px] font-medium text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400"
                      title="Loaded from local CLI config"
                    >
                      from config
                    </span>
                  )}
                  {selectedRuntimeInfo?.models_source === 'fallback' && (
                    <span
                      className="rounded bg-amber-500/12 px-1.5 py-0.25 text-[9px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300"
                      title="Live ACP/CLI model discovery failed or timed out; showing built-in fallback models. Click Refresh to retry."
                    >
                      fallback
                    </span>
                  )}
                </div>
                {runtime !== 'shell' && (
                  <button
                    type="button"
                    onClick={() => setCustomModelMode((v) => !v)}
                    className="rounded-md px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                  >
                    {customModelMode ? 'Presets' : 'Custom'}
                  </button>
                )}
              </div>

              {runtime === 'shell' ? (
                <div className="flex h-[34px] items-center rounded-xl border border-black/[0.06] bg-[#FAFAFA] px-3 text-xs text-neutral-400 dark:border-white/[0.06] dark:bg-[#121216] dark:text-neutral-500">
                  N/A (local shell)
                </div>
              ) : customModelMode || !isPresetModel ? (
                <input
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="e.g. claude-opus-4-6, gpt-5.3-codex"
                  className="rounded-xl border border-black/[0.09] bg-[#FAFAFA] px-3 py-2 font-mono text-xs text-neutral-950 placeholder:font-sans placeholder:text-neutral-400 focus:border-neutral-900/35 focus:bg-white focus:outline-none dark:border-white/[0.09] dark:bg-[#121216] dark:text-neutral-100 dark:focus:border-white/30"
                />
              ) : (
                <UiSelect
                  value={model}
                  options={[
                    { value: '', label: 'Default (CLI Auto)' },
                    ...availableModels.map((m) => ({
                      value: m,
                      label: formatModelDisplayLabel(m)
                    }))
                  ]}
                  onChange={(val) => setModel(val)}
                  align="right"
                  ariaLabel="Model"
                  className="font-mono"
                />
              )}
            </div>
          </div>

          {runtime !== 'shell' && (
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                  Context Window
                </span>
                <UiSelect
                  value={String(contextWindow)}
                  options={CONTEXT_WINDOW_PRESETS.map((p) => ({
                    value: String(p.value),
                    label:
                      p.value === 0 ? 'Auto (Model Default)' : p.label
                  }))}
                  onChange={(val) => setContextWindow(Number(val) || 0)}
                  ariaLabel="Context Window"
                  className="font-mono"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                    Reasoning Effort
                  </span>
                  {!supportsNativeReasoningEffort(runtime) && (
                    <span
                      className="text-[10px] text-neutral-400 dark:text-neutral-500"
                      title="Native CLI effort flag is supported on Claude Code and Codex; other runtimes use model defaults"
                    >
                      CLI default
                    </span>
                  )}
                </div>
                <UiSelect
                  value={reasoningEffort}
                  options={REASONING_EFFORT_OPTIONS.map((o) => ({
                    value: o.value,
                    label: o.label,
                    description: o.description
                  }))}
                  onChange={(val) =>
                    setReasoningEffort(val as ReasoningEffort)
                  }
                  align="right"
                  ariaLabel="Reasoning Effort"
                />
              </div>
            </div>
          )}

          <div className="flex flex-col gap-1.5">

            {selectedRuntimeInfo && !selectedRuntimeInfo.installed && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-black/[0.07] bg-[#FAFAFA] px-2.5 py-1.5 text-[11px] dark:border-white/[0.08] dark:bg-[#121216]">
                <div className="flex min-w-0 items-center gap-1.5 text-neutral-600 dark:text-neutral-400">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                  <code className="truncate font-mono text-[10px]">
                    {selectedRuntimeInfo.install_cmd ??
                      `${selectedRuntimeInfo.label} not detected`}
                  </code>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {selectedRuntimeInfo.install_cmd && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(
                          selectedRuntimeInfo.install_cmd!
                        )
                        setCopiedInstall(true)
                        window.setTimeout(() => setCopiedInstall(false), 1500)
                      }}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-neutral-700 hover:bg-black/[0.06] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                    >
                      {copiedInstall ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedInstall ? 'Copied' : 'Copy'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onClose()
                      onOpenSettings()
                    }}
                    className="rounded px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 hover:bg-black/[0.06] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                  >
                    Agents
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Project Folder & Live Git Branch */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-neutral-800 dark:text-neutral-200">
                <FolderGit2 className="h-3.5 w-3.5 opacity-70" />
                Project Folder
              </span>
              {workspaceInfo?.branch && (
                <span className="inline-flex items-center gap-1 rounded-md bg-black/[0.045] px-1.5 py-0.5 font-mono text-[10px] font-medium text-neutral-700 dark:bg-white/[0.07] dark:text-neutral-300">
                  <GitBranch className="h-3 w-3 opacity-75" />
                  {workspaceInfo.branch}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                value={repoPath}
                onChange={(e) => updateRepoPath(e.target.value)}
                placeholder={
                  workspaceInfo?.path || '/path/to/git/repo (defaults to cwd)'
                }
                className="flex-1 rounded-xl border border-black/[0.09] bg-[#FAFAFA] px-3 py-2 font-mono text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:bg-white focus:outline-none dark:border-white/[0.09] dark:bg-[#121216] dark:text-neutral-100 dark:placeholder:text-neutral-500 dark:focus:border-white/30"
              />
              {(useNativePicker || Boolean(onListDirectories)) && (
                <button
                  type="button"
                  onClick={() => void handlePickRepo()}
                  title={
                    useNativePicker
                      ? 'Browse local folder'
                      : `Browse folders on ${selectedNode?.name ?? 'target device'}`
                  }
                  className="shrink-0 rounded-xl border border-black/[0.09] bg-white px-3 py-2 text-xs font-medium text-neutral-700 transition-colors hover:bg-black/[0.04] dark:border-white/[0.09] dark:bg-[#121216] dark:text-neutral-300 dark:hover:bg-white/[0.06]"
                >
                  Browse
                </button>
              )}
            </div>
          </div>

          {/* Collapsible Optional Fields */}
          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex items-center gap-1 text-[11px] font-medium text-neutral-500 transition-colors hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
            >
              {showAdvanced ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              Optional (Permissions, Preview URL, Chain, Initial Prompt)
            </button>

            {showAdvanced && (
              <div className="mt-2.5 flex flex-col gap-3 rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-3.5 dark:border-white/[0.08] dark:bg-[#121216]">
                {/* Native CLI Auto-Approve toggle (isolated by Git worktree + Checkpoints) */}
                <div className="flex items-center justify-between gap-2 rounded-lg border border-black/[0.06] bg-white px-3 py-2 dark:border-white/[0.07] dark:bg-[#0F0F12]">
                  <div className="flex items-center gap-2">
                    <Shield className="h-3.5 w-3.5 text-neutral-500 dark:text-neutral-400" />
                    <div>
                      <div className="text-[11px] font-medium text-neutral-900 dark:text-neutral-100">
                        Auto-Approve (Full Auto)
                      </div>
                      <div className="text-[10px] text-neutral-500 dark:text-neutral-400">
                        Pass native CLI flags (--force / --full-auto) inside isolated worktree
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setSandboxMode((m) =>
                        m === 'auto_approve' ? 'standard' : 'auto_approve'
                      )
                    }
                    className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                      sandboxMode === 'auto_approve'
                        ? 'bg-neutral-950 dark:bg-neutral-100'
                        : 'bg-neutral-300 dark:bg-neutral-700'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform dark:bg-neutral-950 ${
                        sandboxMode === 'auto_approve'
                          ? 'translate-x-4'
                          : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {/* Coordination Role (Default: Coordinator-First for Lead Bots) */}
                {runtime !== 'shell' && (
                  <div className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                      Coordination Role
                    </span>
                    <UiSelect
                      value={coordinatorMode}
                      options={[
                        {
                          value: 'strict',
                          label: 'Strict Manager (Orca · Default)',
                          description:
                            'Blocks direct edits & internal subagents; delegates all work to Worker Bots'
                        },
                        {
                          value: 'coordinator_first',
                          label: 'Coordinator-First',
                          description:
                            'Prefers delegating via Worker Bots; allows quick Q&A'
                        },
                        {
                          value: 'direct',
                          label: 'Direct Coder',
                          description:
                            'Solo execution without coordinator restrictions'
                        }
                      ]}
                      onChange={(val) =>
                        setCoordinatorMode(val as CoordinatorMode)
                      }
                      variant="compact"
                      ariaLabel="Coordination Role"
                    />
                  </div>
                )}

                <label className="flex flex-col gap-1">
                  <span className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                    <Globe className="h-3 w-3 opacity-70" />
                    Preview URL
                  </span>
                  <input
                    value={previewUrl}
                    onChange={(e) => setPreviewUrl(e.target.value)}
                    placeholder="http://localhost:3000"
                    className="rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-100"
                  />
                </label>

                {bots.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <span className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                      <Link2 className="h-3 w-3 opacity-70" />
                      Chain After Existing Bot
                    </span>
                    <UiSelect
                      value={dependsOnId}
                      options={[
                        { value: '', label: 'Start immediately' },
                        ...bots.map((b) => ({
                          value: b.id,
                          label: `After ${b.name}`
                        }))
                      ]}
                      onChange={(val) => setDependsOnId(val)}
                      variant="compact"
                      ariaLabel="Chain After Existing Bot"
                    />
                  </div>
                )}

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                    Initial Prompt (optional)
                  </span>
                  <textarea
                    rows={2}
                    value={initialGoal}
                    onChange={(e) => setInitialGoal(e.target.value)}
                    placeholder="Leave blank to open straight into the Bot chat…"
                    className="resize-none rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-100"
                  />
                </label>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-black/[0.06] bg-[#FAFAFA] px-5 py-3 dark:border-white/[0.06] dark:bg-[#0B0B0E]">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!name.trim() || disabled}
            className="rounded-lg bg-neutral-950 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-35 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
          >
            {isFirstBot ? 'Create First Bot' : 'Create Bot'}
          </button>
        </div>
      </form>
    </div>

      {onListDirectories && (
        <RemoteFolderBrowser
          open={remoteBrowserOpen}
          nodeId={selectedNode?.id ?? 'hub'}
          nodeLabel={selectedNode?.name ?? 'Server'}
          initialPath={
            selectedNode?.os === 'linux' && repoPath.startsWith('/Users/')
              ? selectedNode.default_workdir || undefined
              : repoPath || selectedNode?.default_workdir || undefined
          }
          onListDirectories={onListDirectories}
          onSelect={(picked) => updateRepoPath(picked)}
          onClose={() => setRemoteBrowserOpen(false)}
        />
      )}
    </>
  )
}
