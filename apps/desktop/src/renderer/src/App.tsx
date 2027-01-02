import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Moon, Plus, Settings, Sun } from 'lucide-react'
import { EASE_OUT_FAST, EASE_OUT_MICRO, SPRING_SOFT } from './utils/motion'
import { useDaemon } from './hooks/useDaemon'
import { useSettings } from './hooks/useSettings'
import { BotSidebar } from './components/BotSidebar'
import { BotStage, type RightPaneMode } from './components/BotStage'
import { ErrorBoundary } from './components/ErrorBoundary'
import { RemoteAuthGate } from './components/RemoteAuthGate'
import { FlockSplash, shouldShowFlockSplash } from './components/FlockSplash'
import {
  loadLastSelectedBotId,
  removeBotViewState,
  saveLastSelectedBotId
} from './utils/botViewState'
import flockIconUrl from './assets/flock-icon.svg'
import type { SettingsTab } from './components/SettingsPage'
import type { CreateBotRequest, RuntimeInfo, SkillConfig } from './types/protocol'

const NewBotModal = React.lazy(() =>
  import('./components/NewBotModal').then((m) => ({ default: m.NewBotModal }))
)
const SettingsPage = React.lazy(() =>
  import('./components/SettingsPage').then((m) => ({ default: m.SettingsPage }))
)
const RoutinesDrawer = React.lazy(() =>
  import('./components/RoutinesDrawer').then((m) => ({
    default: m.RoutinesDrawer
  }))
)
const JobsDrawer = React.lazy(() =>
  import('./components/JobsDrawer').then((m) => ({
    default: m.JobsDrawer
  }))
)
const CommandPalette = React.lazy(() =>
  import('./components/CommandPalette').then((m) => ({
    default: m.CommandPalette
  }))
)
const HudPill = React.lazy(() =>
  import('./components/HudPill').then((m) => ({ default: m.HudPill }))
)

const THEME_STORAGE_KEY = 'flock:theme'

export const App: React.FC = () => {
  const {
    connected,
    snapshotLoaded,
    serverUrl,
    customServerUrl,
    authToken,
    authRequired,
    authError,
    setConnectionConfig,
    bots,
    nodes,
    terminalLogs,
    viewportFrames,
    createBot,
    sendMessage,
    uploadAttachment,
    rewindCheckpoint,
    sendTerminalInput,
    resizeTerminal,
    respondApproval,
    sendAnnotation,
    sendDiffComment,
    setPreviewUrl,
    browserInteract,
    stopBot,
    removeBot,
    updateBotModel,
    updateBotModelConfig,
    updateBotSandbox,
    updateBotCoordinatorMode,
    fetchBotBranches,
    checkoutBotBranch,
    fetchOlderSteps,
    fetchBotStep,
    markBotActive,
    fetchDiff,
    steerBot,
    compactBot,
    prewarmBot,
    hibernateBot,
    clearQueue,
    updateQueuedPrompt,
    removeQueuedPrompt,
    sendQueuedPromptNow,
    replyOrchestrationMessage,
    mergeBot,
    createPr,
    verifyBot,
    fetchFileTree,
    readFile,
    writeFile,
    deleteFile,
    renameFile,
    createDir,
    searchFiles,
    memoryRevisions,
    accountUsage,
    refreshAccountUsage,
    sendDispatchFollowUp,
    fetchBotMemory,
    saveBotMemoryFile,
    deleteBotMemoryFile,
    triggerBotMemoryTidy,
    fetchBotMemoryHistory,
    undoBotMemory,
    fetchVisualTrace,
    clearHighlights,
    fetchRoutines,
    fetchJobs,
    createJob,
    updateJob,
    deleteJob,
    dispatchJob,
    createJobSource,
    updateJobSource,
    deleteJobSource,
    fetchChannels,
    createChannel,
    updateChannel,
    deleteChannel,
    fetchChannelBindings,
    deleteChannelBinding,
    listDirectories,
    createRoutine,
    updateRoutine,
    toggleRoutine,
    runRoutineNow,
    fetchRoutineRuns,
    deleteRoutine,
    fetchMcpServers,
    createMcpServer,
    updateMcpServer,
    deleteMcpServer,
    fetchMcpJson,
    saveMcpJson,
    probeMcpServer,
    fetchSkills,
    createSkill,
    toggleSkill,
    deleteSkill,
    fetchDaemonSettings,
    updateDaemonSettings,
    fetchRuntimes,
    fetchWorkspaceInfo,
    lastCommandError,
    clearCommandError
  } = useDaemon()

  const { settings, updateSettings, resetSettings } = useSettings()

  const [selectedBotId, setSelectedBotId] = useState<string | null>(() =>
    loadLastSelectedBotId()
  )
  const [openTabIds, setOpenTabIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('flock:open_tab_ids')
      const parsed = raw ? JSON.parse(raw) : []
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : []
    } catch {
      return []
    }
  })
  const [openedTaskIds, setOpenedTaskIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('flock:opened_task_ids')
      const parsed = raw ? JSON.parse(raw) : []
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : []
    } catch {
      return []
    }
  })
  const [newBotModalOpen, setNewBotModalOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general')
  const [hudMode, setHudMode] = useState(false)
  const [routinesOpen, setRoutinesOpen] = useState(false)
  const [jobsOpen, setJobsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [confirmDeleteBotId, setConfirmDeleteBotId] = useState<string | null>(null)
  const [showSplash, setShowSplash] = useState<boolean>(() => shouldShowFlockSplash())
  const [uiStalled, setUiStalled] = useState<number | null>(null)

  useEffect(() => {
    let last = Date.now()
    const id = window.setInterval(() => {
      const now = Date.now()
      const drift = now - last
      last = now
      if (drift >= 4000 && typeof document !== 'undefined' && !document.hidden) {
        setUiStalled(Math.round(drift / 1000))
      }
    }, 1000)
    return () => window.clearInterval(id)
  }, [])

  useEffect(() => {
    if (!lastCommandError) return
    const timer = window.setTimeout(() => {
      clearCommandError()
    }, 6000)
    return () => window.clearTimeout(timer)
  }, [lastCommandError, clearCommandError])
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(max-width: 767px)').matches
      : false
  )
  const [leftSidebarOpen, setLeftSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? !window.matchMedia('(max-width: 767px)').matches
      : true
  )
  const [selectedNodeFilter, setSelectedNodeFilter] = useState<string>('all')

  useEffect(() => {
    if (typeof window === 'undefined') return
    const mq = window.matchMedia('(max-width: 767px)')
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches)
      if (e.matches) setLeftSidebarOpen(false)
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  const [rightPane, setRightPane] = useState<RightPaneMode>('hidden')
  const [lastRightPane, setLastRightPane] = useState<
    Exclude<RightPaneMode, 'hidden'>
  >('tasks')
  const [skills, setSkills] = useState<SkillConfig[]>([])

  const handleChangeRightPane = useCallback((pane: RightPaneMode) => {
    setRightPane(pane)
    if (pane !== 'hidden') {
      setLastRightPane(pane)
    }
  }, [])

  const toggleRightSidebar = useCallback(() => {
    setRightPane((cur) => (cur === 'hidden' ? lastRightPane : 'hidden'))
  }, [lastRightPane])
  const [runtimes, setRuntimes] = useState<RuntimeInfo[]>([])
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const theme: 'light' | 'dark' =
    settings.themeMode === 'system'
      ? systemDark
        ? 'dark'
        : 'light'
      : settings.themeMode

  const pendingAutoSelectRef = useRef(false)
  const prevBotIdsRef = useRef<Set<string>>(new Set())
  const hasAutoOpenedOnboardingRef = useRef(false)

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'flock:opened_task_ids',
        JSON.stringify(openedTaskIds)
      )
    } catch {
      // ignore storage quota errors
    }
  }, [openedTaskIds])

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'flock:open_tab_ids',
        JSON.stringify(openTabIds)
      )
    } catch {
      // ignore storage quota errors
    }
  }, [openTabIds])

  useEffect(() => {
    saveLastSelectedBotId(selectedBotId)
    if (!selectedBotId) return
    markBotActive(selectedBotId)
    setOpenTabIds((prev) =>
      prev.includes(selectedBotId) ? prev : [...prev, selectedBotId]
    )
  }, [selectedBotId, markBotActive])

  useEffect(() => {
    if (bots.length === 0) return
    const validIds = new Set(bots.map((b) => b.id))
    setOpenTabIds((prev) => {
      const next = prev.filter((id) => validIds.has(id))
      return next.length === prev.length ? prev : next
    })
  }, [bots])

  const selectSession = useCallback(
    (id: string) => {
      const target = bots.find((b) => b.id === id)
      if (target?.parent_bot_id) {
        setOpenedTaskIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
      }
      setOpenTabIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
      setSelectedBotId(id)
    },
    [bots]
  )

  const handleCloseTab = (tabId: string) => {
    setOpenTabIds((prev) => {
      const idx = prev.indexOf(tabId)
      if (idx === -1) return prev
      const next = prev.filter((id) => id !== tabId)
      if (selectedBotId === tabId) {
        const fallbackId = next[idx] ?? next[idx - 1] ?? null
        if (fallbackId) {
          setSelectedBotId(fallbackId)
        }
      }
      return next
    })
  }

  const handleReorderTabs = (sourceId: string, targetId: string) => {
    if (!sourceId || !targetId || sourceId === targetId) return
    setOpenTabIds((prev) => {
      const fromIdx = prev.indexOf(sourceId)
      const toIdx = prev.indexOf(targetId)
      if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return prev
      const next = [...prev]
      const [moved] = next.splice(fromIdx, 1)
      next.splice(toIdx, 0, moved)
      return next
    })
  }

  const refreshRuntimes = async () => {
    const list = await fetchRuntimes(true)
    setRuntimes(list)
  }

  useEffect(() => {
    if (!connected) return
    void fetchRuntimes().then(setRuntimes)
  }, [connected, fetchRuntimes])

  useEffect(() => {
    const root = document.documentElement
    const setInactiveFlag = (inactive: boolean) => {
      if (inactive) {
        root.setAttribute('data-window-inactive', '1')
      } else {
        root.removeAttribute('data-window-inactive')
      }
    }
    const syncInactive = () => {
      setInactiveFlag(document.hidden || !document.hasFocus())
    }
    syncInactive()
    document.addEventListener('visibilitychange', syncInactive)
    window.addEventListener('blur', syncInactive)
    window.addEventListener('focus', syncInactive)
    const unsubscribeIpc = window.flockNative?.onWindowActivity?.((active) => {
      setInactiveFlag(!active || document.hidden)
    })
    return () => {
      document.removeEventListener('visibilitychange', syncInactive)
      window.removeEventListener('blur', syncInactive)
      window.removeEventListener('focus', syncInactive)
      unsubscribeIpc?.()
      root.removeAttribute('data-window-inactive')
    }
  }, [])

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'dark') {
      root.classList.add('dark')
    } else {
      root.classList.remove('dark')
    }
    window.localStorage.setItem(THEME_STORAGE_KEY, theme)
  }, [theme])

  const selectedBot = useMemo(
    () => bots.find((b) => b.id === selectedBotId) ?? null,
    [bots, selectedBotId]
  )

  // Always keep a Bot selected when at least one exists
  useEffect(() => {
    if (bots.length > 0 && !selectedBot) {
      setSelectedBotId(bots[0].id)
    }
  }, [bots, selectedBot])

  // Auto-open the New Bot configuration modal on first launch only after snapshot confirms 0 Bots exist
  useEffect(() => {
    if (!connected || !snapshotLoaded) return
    if (hasAutoOpenedOnboardingRef.current) return
    hasAutoOpenedOnboardingRef.current = true
    if (bots.length === 0) {
      setNewBotModalOpen(true)
    }
  }, [connected, snapshotLoaded, bots.length])

  // Keep Skills synced for /skill autocomplete (including workspace SKILL.md discovery)
  useEffect(() => {
    if (!connected) return
    const repo =
      selectedBot?.repo_path ||
      settings.defaultRepoPath ||
      window.localStorage.getItem('flock:last_repo_path') ||
      undefined
    void fetchSkills(repo).then(setSkills)
  }, [connected, selectedBot?.repo_path, settings.defaultRepoPath, fetchSkills])

  // Auto-select newly created Bot in the center AI stage
  useEffect(() => {
    const prevIds = prevBotIdsRef.current
    if (pendingAutoSelectRef.current) {
      const newlyAdded = bots.find((b) => !prevIds.has(b.id))
      if (newlyAdded) {
        setSelectedBotId(newlyAdded.id)
        setSettingsOpen(false)
        setNewBotModalOpen(false)
        pendingAutoSelectRef.current = false
      }
    }
    prevBotIdsRef.current = new Set(bots.map((b) => b.id))
  }, [bots])

  // Global shortcuts: ⌘K (Command Palette), ⌘N (New Bot), ⌘, (Settings), ⌘B (Left Sidebar), ⌘\ (Right Sidebar)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault()
        setNewBotModalOpen(false)
        setSettingsOpen((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        setSettingsOpen(false)
        setNewBotModalOpen(true)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setLeftSidebarOpen((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault()
        setRightPane((cur) => (cur === 'hidden' ? lastRightPane : 'hidden'))
      } else if (e.key === 'Escape' && !paletteOpen) {
        if (routinesOpen) {
          setRoutinesOpen(false)
        } else if (settingsOpen) {
          setSettingsOpen(false)
        } else if (newBotModalOpen) {
          setNewBotModalOpen(false)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [routinesOpen, settingsOpen, newBotModalOpen, paletteOpen, lastRightPane])

  const handleDispatch = (req: CreateBotRequest) => {
    pendingAutoSelectRef.current = true
    setNewBotModalOpen(false)
    createBot(req)
  }

  const collectDescendantIds = useCallback(
    (rootId: string): string[] => {
      const ids: string[] = []
      const seen = new Set<string>([rootId])
      const queue = [rootId]
      while (queue.length > 0) {
        const parentId = queue.shift()!
        for (const b of bots) {
          if (b.parent_bot_id === parentId && !seen.has(b.id)) {
            seen.add(b.id)
            ids.push(b.id)
            queue.push(b.id)
          }
        }
      }
      return ids
    },
    [bots]
  )

  const executeRemoveBot = useCallback(
    (botId: string) => {
      const descendantIds = collectDescendantIds(botId)
      const removedSet = new Set<string>([botId, ...descendantIds])
      setOpenedTaskIds((prev) => prev.filter((id) => !removedSet.has(id)))
      setOpenTabIds((prev) => prev.filter((id) => !removedSet.has(id)))
      if (selectedBotId && removedSet.has(selectedBotId)) {
        const removed = bots.find((b) => b.id === botId)
        const fallback =
          (removed?.parent_bot_id
            ? bots.find(
                (b) => b.id === removed.parent_bot_id && !removedSet.has(b.id)
              )
            : null) ??
          bots.find((b) => !removedSet.has(b.id) && !b.parent_bot_id) ??
          bots.find((b) => !removedSet.has(b.id))
        setSelectedBotId(fallback ? fallback.id : null)
      }
      for (const removedId of removedSet) {
        removeBotViewState(removedId)
      }
      removeBot(botId)
    },
    [bots, collectDescendantIds, removeBot, selectedBotId]
  )

  const handleRemoveBot = (botId: string) => {
    const target = bots.find((b) => b.id === botId)
    if (target && !target.parent_bot_id) {
      setConfirmDeleteBotId(botId)
      return
    }
    executeRemoveBot(botId)
  }

  const handleHideTaskFromSidebar = (taskId: string) => {
    setOpenedTaskIds((prev) => prev.filter((id) => id !== taskId))
    if (selectedBotId === taskId) {
      const task = bots.find((b) => b.id === taskId)
      const parent = task?.parent_bot_id
        ? bots.find((b) => b.id === task.parent_bot_id)
        : null
      if (parent) {
        setSelectedBotId(parent.id)
      }
    }
  }

  const toggleHud = useCallback(async (enabled: boolean, focusId?: string) => {
    setHudMode(enabled)
    if (!enabled && focusId) {
      setSelectedBotId(focusId)
    }
    if (window.flockNative?.setHudMode) {
      await window.flockNative.setHudMode(enabled)
    }
  }, [])

  const handleToggleLeftSidebar = useCallback(
    () => setLeftSidebarOpen((v) => !v),
    []
  )
  const handleToggleTheme = useCallback(
    () =>
      updateSettings({
        themeMode: theme === 'light' ? 'dark' : 'light'
      }),
    [theme, updateSettings]
  )
  const handleOpenPalette = useCallback(() => {
    if (isMobile) setLeftSidebarOpen(false)
    setPaletteOpen(true)
  }, [isMobile])
  const handleOpenSettings = useCallback(() => {
    if (isMobile) setLeftSidebarOpen(false)
    setNewBotModalOpen(false)
    setRoutinesOpen(false)
    setSettingsTab('general')
    setSettingsOpen((v) => !v)
  }, [isMobile])
  const handleOpenNewBot = useCallback(() => {
    if (isMobile) setLeftSidebarOpen(false)
    setSettingsOpen(false)
    setRoutinesOpen(false)
    setNewBotModalOpen(true)
  }, [isMobile])
  const handleOpenRoutines = useCallback(() => {
    if (isMobile) setLeftSidebarOpen(false)
    setSettingsOpen(false)
    setNewBotModalOpen(false)
    setRoutinesOpen(true)
  }, [isMobile])
  const handleOpenJobs = useCallback(() => {
    setJobsOpen(true)
  }, [])
  const handleOpenUsageSettings = useCallback(() => {
    setSettingsTab('usage')
    setSettingsOpen(true)
  }, [])
  const handleDelegateTask = useCallback(
    (req: Parameters<typeof createBot>[0]) => {
      void createBot(req)
    },
    [createBot]
  )
  const handleSendBotMessage = useCallback(
    (id: string, text: string) => {
      void sendMessage(id, text)
    },
    [sendMessage]
  )
  const handleStopBot = useCallback(
    (id: string) => {
      void stopBot(id)
    },
    [stopBot]
  )
  const handleRespondBotApproval = useCallback(
    (id: string, approve: boolean) => {
      void respondApproval(id, approve)
    },
    [respondApproval]
  )
  const handleEnterHud = useCallback(() => {
    void toggleHud(true)
  }, [toggleHud])
  const handleSidebarSelectBot = useCallback(
    (id: string) => {
      setSettingsOpen(false)
      setNewBotModalOpen(false)
      selectSession(id)
      if (isMobile) setLeftSidebarOpen(false)
    },
    [isMobile, selectSession]
  )

  if (authRequired && !connected) {
    return (
      <RemoteAuthGate
        serverUrl={serverUrl}
        customServerUrl={customServerUrl}
        initialToken={authToken}
        error={authError}
        onConnect={setConnectionConfig}
      />
    )
  }

  if (hudMode) {
    return (
      <React.Suspense fallback={null}>
        <HudPill
          bots={bots}
          onExpand={(botId) => {
            void toggleHud(false, botId)
          }}
        />
      </React.Suspense>
    )
  }

  const activeRepoPath =
    selectedBot?.repo_path ||
    window.localStorage.getItem('flock:last_repo_path') ||
    undefined

  const isMacDesktop = window.flockNative?.platform === 'darwin'
  const isOnboarding = bots.length === 0

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white text-neutral-900 dark:bg-[#09090B] dark:text-neutral-100">
      {/* Minimal Top Titlebar ONLY during First-Launch Onboarding */}
      {isOnboarding && (
        <header
          className={`titlebar-drag flex h-10 shrink-0 items-center justify-between border-b border-black/[0.06] bg-[#FAFAFA] pr-2.5 dark:border-white/[0.06] dark:bg-[#0F0F12] ${
            isMacDesktop ? 'pl-[76px]' : 'pl-3'
          }`}
        >
          <div className="flex items-center gap-2">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                connected ? 'bg-emerald-500' : 'bg-rose-500'
              }`}
              title={connected ? 'Core Connected' : 'Daemon Offline'}
            />
            <span className="text-xs font-semibold tracking-tight text-neutral-950 dark:text-neutral-100">
              Flock
            </span>
          </div>

          <div className="pointer-events-none truncate px-4 text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
            Setup · Create your first Bot
          </div>

          <div className="titlebar-no-drag flex items-center gap-1">
            <button
              type="button"
              onClick={handleToggleTheme}
              className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              title={
                theme === 'light'
                  ? 'Switch to Stealth Dark'
                  : 'Switch to Geist Light'
              }
            >
              {theme === 'light' ? (
                <Moon className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setNewBotModalOpen(false)
                setRoutinesOpen(false)
                setSettingsTab('general')
                setSettingsOpen((v) => !v)
              }}
              className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              title="Settings (⌘,)"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT SIDEBAR: Full-height column on desktop, slide-over drawer on iPhone/mobile */}
        <AnimatePresence initial={false}>
          {!isOnboarding && leftSidebarOpen && (
            <motion.div
              key={isMobile ? 'sidebar-mobile' : 'sidebar-desktop'}
              initial={
                isMobile
                  ? { opacity: 0 }
                  : { opacity: 0, width: 0 }
              }
              animate={
                isMobile
                  ? { opacity: 1 }
                  : { opacity: 1, width: 'auto' }
              }
              exit={
                isMobile
                  ? { opacity: 0 }
                  : { opacity: 0, width: 0 }
              }
              transition={EASE_OUT_FAST}
              className={
                isMobile
                  ? 'fixed inset-0 z-40 flex bg-black/40'
                  : 'flex h-full shrink-0 overflow-hidden'
              }
              onClick={isMobile ? () => setLeftSidebarOpen(false) : undefined}
            >
              <motion.div
                initial={isMobile ? { x: -260 } : false}
                animate={isMobile ? { x: 0 } : false}
                exit={isMobile ? { x: -260 } : undefined}
                transition={SPRING_SOFT}
                className="h-full shrink-0"
                onClick={(e) => {
                  if (isMobile) e.stopPropagation()
                }}
              >
                <BotSidebar
                  bots={bots}
                  nodes={nodes}
                  selectedNodeFilter={selectedNodeFilter}
                  onSelectNodeFilter={setSelectedNodeFilter}
                  selectedBotId={selectedBot ? selectedBot.id : null}
                  openedTaskIds={openedTaskIds}
                  newBotModalOpen={newBotModalOpen}
                  connected={connected}
                  isMacDesktop={isMacDesktop}
                  theme={theme}
                  settingsOpen={settingsOpen}
                  onToggleLeftSidebar={handleToggleLeftSidebar}
                  onOpenPalette={handleOpenPalette}
                  onToggleTheme={handleToggleTheme}
                  onOpenSettings={handleOpenSettings}
                  onSelectBot={handleSidebarSelectBot}
                  onHideTaskFromSidebar={handleHideTaskFromSidebar}
                  onNewBot={handleOpenNewBot}
                  onRemoveBot={handleRemoveBot}
                  onRespondApproval={respondApproval}
                  onOpenJobs={handleOpenJobs}
                  onOpenRoutines={handleOpenRoutines}
                  accountUsage={accountUsage}
                  onRefreshAccountUsage={refreshAccountUsage}
                  onOpenUsageSettings={handleOpenUsageSettings}
                />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* CENTER STAGE + RIGHT SIDEBAR (Both full-height columns aligned at y=0) */}
        <main className="relative flex min-w-0 flex-1 overflow-hidden">
          {selectedBot && !isOnboarding ? (
            <ErrorBoundary label="Bot Stage" resetKey={selectedBot.id}>
            <div className="flex h-full min-w-0 flex-1">
            <BotStage
              bot={selectedBot}
              bots={bots}
              nodes={nodes}
              runtimes={runtimes}
              skills={skills}
              theme={theme}
              isMacDesktop={isMacDesktop}
              leftSidebarOpen={leftSidebarOpen}
              onToggleLeftSidebar={handleToggleLeftSidebar}
              onToggleRightSidebar={toggleRightSidebar}
              rightPane={rightPane}
              onChangeRightPane={handleChangeRightPane}
              terminalLog={terminalLogs[selectedBot.id] ?? ''}
              viewportFrame={viewportFrames[selectedBot.id]}
              openTabIds={openTabIds}
              onSelectBot={selectSession}
              onCloseTab={handleCloseTab}
              onReorderTabs={handleReorderTabs}
              onNewBot={handleOpenNewBot}
              onDelegateTask={handleDelegateTask}
              onSendBotMessage={handleSendBotMessage}
              onStopBot={handleStopBot}
              onRemoveBot={handleRemoveBot}
              onRespondBotApproval={handleRespondBotApproval}
              onSendMessage={(text, attachments, replyToStepId) =>
                sendMessage(selectedBot.id, text, attachments, replyToStepId)
              }
              onUploadAttachment={(filename, mimeType, dataBase64) =>
                uploadAttachment(selectedBot.id, filename, mimeType, dataBase64)
              }
              onRewindCheckpoint={async (checkpointId) => {
                await rewindCheckpoint(selectedBot.id, checkpointId)
              }}
              onLoadOlderSteps={() => fetchOlderSteps(selectedBot.id)}
              onFetchStep={(stepId) => fetchBotStep(selectedBot.id, stepId)}
              onUpdateModel={async (model) => {
                await updateBotModel(selectedBot.id, model)
              }}
              onUpdateModelConfig={async (patch) => {
                await updateBotModelConfig(selectedBot.id, patch)
              }}
              onUpdateSandbox={async (mode) => {
                await updateBotSandbox(selectedBot.id, mode)
              }}
              onUpdateCoordinatorMode={async (mode) => {
                await updateBotCoordinatorMode(selectedBot.id, mode)
              }}
              onFetchBranches={() => fetchBotBranches(selectedBot.id)}
              onCheckoutBranch={(branch, create) =>
                checkoutBotBranch(selectedBot.id, branch, create).then(
                  () => undefined
                )
              }
              onSendTerminalInput={(data) =>
                sendTerminalInput(selectedBot.id, data)
              }
              onResizeTerminal={(cols, rows) =>
                resizeTerminal(selectedBot.id, cols, rows)
              }
              onRespondApproval={(approve) =>
                respondApproval(selectedBot.id, approve)
              }
              onSendAnnotation={(rect, note, url) =>
                sendAnnotation(selectedBot.id, rect, note, url)
              }
              onSendDiffComment={(req) => sendDiffComment(selectedBot.id, req)}
              onClearHighlights={() => void clearHighlights(selectedBot.id)}
              onSetPreviewUrl={(url) => setPreviewUrl(selectedBot.id, url)}
              onBrowserInteract={(action) =>
                browserInteract(selectedBot.id, action)
              }
              onStop={() => stopBot(selectedBot.id)}
              onFetchDiff={() => fetchDiff(selectedBot.id)}
              onFetchVisualTrace={() => fetchVisualTrace(selectedBot.id)}
              onMerge={() => mergeBot(selectedBot.id)}
              onCreatePr={() => createPr(selectedBot.id)}
              onVerifyBot={() => verifyBot(selectedBot.id, true)}
              onFetchFileTree={() => fetchFileTree(selectedBot.id)}
              onReadFile={(path) => readFile(selectedBot.id, path)}
              onWriteFile={(path, content) =>
                writeFile(selectedBot.id, path, content)
              }
              onDeleteFile={(path) => deleteFile(selectedBot.id, path)}
              onRenameFile={(from, to) => renameFile(selectedBot.id, from, to)}
              onCreateDir={(path) => createDir(selectedBot.id, path)}
              onSearchFiles={(query, limit) => searchFiles(selectedBot.id, query, limit)}
              onSteer={(text) => steerBot(selectedBot.id, text)}
              onCompact={() => compactBot(selectedBot.id).then(() => undefined)}
              onPrewarm={() => prewarmBot(selectedBot.id)}
              onClearQueue={() => clearQueue(selectedBot.id).then(() => undefined)}
              onUpdateQueuedPrompt={(itemId, text) =>
                updateQueuedPrompt(selectedBot.id, itemId, text).then(
                  () => undefined
                )
              }
              onRemoveQueuedPrompt={(itemId) =>
                removeQueuedPrompt(selectedBot.id, itemId).then(() => undefined)
              }
              onSendQueuedPromptNow={(itemId) =>
                sendQueuedPromptNow(selectedBot.id, itemId).then(
                  () => undefined
                )
              }
              onReplyOrchestration={(replyToId, body) =>
                replyOrchestrationMessage(replyToId, body, selectedBot.id).then(
                  () => undefined
                )
              }
              memoryRevision={memoryRevisions[selectedBot.id]?.version ?? 0}
              onFetchBotMemory={fetchBotMemory}
              onSaveBotMemoryFile={saveBotMemoryFile}
              onDeleteBotMemoryFile={deleteBotMemoryFile}
              onTriggerBotMemoryTidy={triggerBotMemoryTidy}
              onFetchBotMemoryHistory={fetchBotMemoryHistory}
              onUndoBotMemory={undoBotMemory}
              onReuseTask={(taskId, prompt) =>
                sendDispatchFollowUp(taskId, prompt, selectedBot.id).then(
                  () => undefined
                )
              }
              onOpenBotMemorySettings={() => {
                handleChangeRightPane('memory')
              }}
            />
            </div>
            </ErrorBoundary>
          ) : (
            <section className="flex h-full w-full flex-col items-center justify-center bg-white px-6 dark:bg-[#09090B]">
              <div className="flex max-w-sm flex-col items-center text-center">
                <img
                  src={flockIconUrl}
                  alt="Flock"
                  draggable={false}
                  className="mb-4 h-12 w-12 rounded-[13px] shadow-sm"
                />
                <h1 className="text-xl font-semibold tracking-tight text-neutral-950 dark:text-neutral-50">
                  Welcome to Flock
                </h1>
                <p className="mt-2 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                  Create your first Bot to start coding in an isolated Git
                  worktree with your favorite Agent CLI.
                </p>
                <div className="mt-6 flex items-center gap-2.5">
                  <button
                    type="button"
                    disabled={!connected}
                    onClick={() => setNewBotModalOpen(true)}
                    className="flex items-center gap-1.5 rounded-lg bg-neutral-950 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Create First Bot
                  </button>
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(true)}
                    className="rounded-lg border border-black/[0.08] px-3.5 py-2 text-xs font-medium text-neutral-600 transition-colors hover:bg-black/[0.03] hover:text-neutral-950 dark:border-white/[0.08] dark:text-neutral-300 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100"
                  >
                    Settings
                  </button>
                </div>
              </div>
            </section>
          )}
        </main>
      </div>

      <AnimatePresence>
      {newBotModalOpen && (
        <motion.div
          key="overlay-new-bot"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={EASE_OUT_MICRO}
          className="fixed inset-0 z-50"
        >
        <ErrorBoundary label="New Bot Modal">
          <React.Suspense fallback={null}>
            <NewBotModal
              open={newBotModalOpen}
              isFirstBot={isOnboarding}
              disabled={!connected}
              bots={bots}
              nodes={nodes}
              defaultNodeId={selectedNodeFilter}
              serverUrl={serverUrl}
              runtimes={runtimes}
              settings={settings}
              onRefreshRuntimes={refreshRuntimes}
              onFetchWorkspaceInfo={fetchWorkspaceInfo}
              onListDirectories={listDirectories}
              onOpenSettings={() => {
                setNewBotModalOpen(false)
                setSettingsOpen(true)
              }}
              onClose={() => setNewBotModalOpen(false)}
              onCreate={handleDispatch}
            />
          </React.Suspense>
        </ErrorBoundary>
        </motion.div>
      )}
      </AnimatePresence>

      <AnimatePresence>
      {settingsOpen && (
        <motion.div
          key="overlay-settings"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={EASE_OUT_MICRO}
          className="fixed inset-0 z-50"
        >
        <ErrorBoundary label="Settings">
          <React.Suspense fallback={null}>
            <SettingsPage
              open={settingsOpen}
              initialTab={settingsTab}
              theme={theme}
              themeMode={settings.themeMode}
              connected={connected}
              serverUrl={serverUrl}
              customServerUrl={customServerUrl}
              authToken={authToken}
              runtimes={runtimes}
              settings={settings}
              onChangeThemeMode={(mode) => updateSettings({ themeMode: mode })}
              onUpdateSettings={updateSettings}
              onResetSettings={resetSettings}
              onSaveConnection={setConnectionConfig}
              onRefreshRuntimes={refreshRuntimes}
              onFetchDaemonSettings={fetchDaemonSettings}
              onUpdateDaemonSettings={updateDaemonSettings}
              onFetchMcpServers={fetchMcpServers}
              onCreateMcpServer={createMcpServer}
              onUpdateMcpServer={updateMcpServer}
              onDeleteMcpServer={deleteMcpServer}
              onFetchMcpJson={fetchMcpJson}
              onSaveMcpJson={saveMcpJson}
              onProbeMcpServer={probeMcpServer}
              onFetchSkills={() => fetchSkills(activeRepoPath)}
              onCreateSkill={createSkill}
              onToggleSkill={toggleSkill}
              onDeleteSkill={deleteSkill}
              onSkillsChanged={setSkills}
              accountUsage={accountUsage}
              onRefreshAccountUsage={refreshAccountUsage}
              onFetchChannels={fetchChannels}
              onCreateChannel={createChannel}
              onUpdateChannel={updateChannel}
              onDeleteChannel={deleteChannel}
              onFetchChannelBindings={fetchChannelBindings}
              onDeleteChannelBinding={deleteChannelBinding}
              onOpenRoutines={() => {
                setSettingsOpen(false)
                setRoutinesOpen(true)
              }}
              onClose={() => setSettingsOpen(false)}
            />
          </React.Suspense>
        </ErrorBoundary>
        </motion.div>
      )}
      </AnimatePresence>

      <AnimatePresence>
      {routinesOpen && (
        <motion.div
          key="overlay-routines"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={EASE_OUT_MICRO}
          className="fixed inset-0 z-50"
        >
        <ErrorBoundary label="Automations">
          <React.Suspense fallback={null}>
            <RoutinesDrawer
              open={routinesOpen}
              runtimes={runtimes}
              settings={settings}
              onClose={() => setRoutinesOpen(false)}
              onSelectBot={(id) => {
                setSettingsOpen(false)
                setNewBotModalOpen(false)
                setSelectedBotId(id)
              }}
              onFetchRoutines={fetchRoutines}
              onCreateRoutine={createRoutine}
              onUpdateRoutine={updateRoutine}
              onToggleRoutine={toggleRoutine}
              onRunRoutineNow={runRoutineNow}
              onFetchRoutineRuns={fetchRoutineRuns}
              onDeleteRoutine={deleteRoutine}
            />
          </React.Suspense>
        </ErrorBoundary>
        </motion.div>
      )}
      </AnimatePresence>

      <AnimatePresence>
      {jobsOpen && (
        <motion.div
          key="overlay-jobs"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, x: 16, pointerEvents: 'none' }}
          transition={EASE_OUT_MICRO}
          className="fixed inset-0 z-50"
        >
        <ErrorBoundary label="Jobs">
          <React.Suspense fallback={null}>
            <JobsDrawer
              open={jobsOpen}
              activeBotId={selectedBot?.id ?? null}
              activeRepoPath={activeRepoPath}
              availableBots={bots}
              onFetchJobs={fetchJobs}
              onCreateJob={createJob}
              onUpdateJob={updateJob}
              onDeleteJob={deleteJob}
              onDispatchJob={dispatchJob}
              onCreateJobSource={createJobSource}
              onUpdateJobSource={updateJobSource}
              onDeleteJobSource={deleteJobSource}
              onSelectBot={(id) => {
                setSettingsOpen(false)
                setSelectedBotId(id)
              }}
              onClose={() => setJobsOpen(false)}
            />
          </React.Suspense>
        </ErrorBoundary>
        </motion.div>
      )}
      </AnimatePresence>

      <AnimatePresence>
      {paletteOpen && (
        <motion.div
          key="overlay-palette"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={EASE_OUT_MICRO}
          className="fixed inset-0 z-50"
        >
        <ErrorBoundary label="Command Palette">
          <React.Suspense fallback={null}>
            <CommandPalette
              open={paletteOpen}
              onClose={() => setPaletteOpen(false)}
              bots={bots}
              focusedBot={selectedBot}
              theme={theme}
              onSelectBot={(id) => {
                setSettingsOpen(false)
                setNewBotModalOpen(false)
                setSelectedBotId(id)
              }}
              onFocusNewBot={() => {
                setSettingsOpen(false)
                setRoutinesOpen(false)
                setNewBotModalOpen(true)
              }}
              onOpenJobs={() => setJobsOpen(true)}
              onOpenExtensions={() => {
                setNewBotModalOpen(false)
                setSettingsTab('mcp')
                setSettingsOpen(true)
              }}
              onOpenRoutines={() => setRoutinesOpen(true)}
              onOpenSettings={() => {
                setNewBotModalOpen(false)
                setSettingsTab('general')
                setSettingsOpen(true)
              }}
              onToggleTheme={handleToggleTheme}
              onEnterHud={handleEnterHud}
              onOpenInspectorPanel={handleChangeRightPane}
              onToggleInspector={toggleRightSidebar}
              onRespondApproval={respondApproval}
              onVerifyBot={(id) => void verifyBot(id, true)}
              onCreatePr={(id) => void createPr(id)}
              onStopBot={stopBot}
              onCompactBot={(id) => void compactBot(id)}
              onHibernateBot={(id) => void hibernateBot(id)}
            />
          </React.Suspense>
        </ErrorBoundary>
        </motion.div>
      )}
      </AnimatePresence>
      {confirmDeleteBotId && (() => {
        const target = bots.find((b) => b.id === confirmDeleteBotId)
        if (!target) return null
        const descendantCount = collectDescendantIds(target.id).length
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-delete-bot-title"
            onClick={() => setConfirmDeleteBotId(null)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setConfirmDeleteBotId(null)
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 dark:bg-black/70"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flock-pop-in w-full max-w-sm rounded-2xl border border-black/[0.09] bg-white p-5 shadow-2xl dark:border-white/[0.1] dark:bg-[#111114]"
            >
              <h2
                id="confirm-delete-bot-title"
                className="text-sm font-semibold text-neutral-950 dark:text-neutral-100"
              >
                删除主 Bot
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                确定要删除「<span className="font-medium text-neutral-950 dark:text-white">{target.name}</span>」吗？
              </p>
              {descendantCount > 0 ? (
                <p className="mt-2 rounded-lg border border-rose-200/80 bg-rose-50/70 px-3 py-2 text-[11.5px] leading-relaxed text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
                  将同时删除其下属的 <span className="font-semibold">{descendantCount}</span> 个子任务（Task），此操作不可撤销。
                </p>
              ) : (
                <p className="mt-1.5 text-[11.5px] text-neutral-400 dark:text-neutral-500">
                  此操作不可撤销。
                </p>
              )}
              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteBotId(null)}
                  className="flock-press rounded-lg border border-black/[0.08] bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-50 dark:border-white/[0.1] dark:bg-[#18181B] dark:text-neutral-200 dark:hover:bg-[#222226]"
                >
                  取消
                </button>
                <button
                  type="button"
                  autoFocus
                  onClick={() => {
                    const id = target.id
                    setConfirmDeleteBotId(null)
                    executeRemoveBot(id)
                  }}
                  className="flock-press rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-rose-700 dark:bg-rose-500 dark:hover:bg-rose-600"
                >
                  确认删除
                </button>
              </div>
            </div>
          </div>
        )
      })()}
      {lastCommandError && (
        <div
          role="alert"
          className="fixed bottom-4 left-1/2 z-[90] flex max-w-lg -translate-x-1/2 items-center gap-3 rounded-xl border border-rose-500/30 bg-white px-3.5 py-2.5 text-xs text-neutral-900 shadow-xl dark:border-rose-500/40 dark:bg-[#141418] dark:text-neutral-100"
        >
          <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" />
          <span className="min-w-0 truncate">
            <span className="font-medium">{lastCommandError.command}</span>：{lastCommandError.error}
          </span>
          <button
            type="button"
            onClick={clearCommandError}
            className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            关闭
          </button>
        </div>
      )}
      {uiStalled !== null && (
        <div
          role="status"
          className="fixed right-4 top-12 z-[90] flex items-center gap-2.5 rounded-xl border border-amber-500/35 bg-white px-3 py-2 text-xs text-neutral-900 shadow-xl dark:border-amber-400/35 dark:bg-[#141418] dark:text-neutral-100"
        >
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
          <span>检测到 UI 主线程曾卡顿 {uiStalled}s</span>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-md bg-neutral-950 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
          >
            重载
          </button>
          <button
            type="button"
            onClick={() => setUiStalled(null)}
            className="rounded px-1.5 py-0.5 text-[11px] text-neutral-500 hover:bg-black/[0.05] dark:text-neutral-400 dark:hover:bg-white/[0.08]"
          >
            忽略
          </button>
        </div>
      )}
      {showSplash && (
        <FlockSplash theme={theme} onDone={() => setShowSplash(false)} />
      )}
    </div>
  )
}

export default App
