import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  Minimize2,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings,
  Sun
} from 'lucide-react'
import { useDaemon } from './hooks/useDaemon'
import { useSettings } from './hooks/useSettings'
import { BotSidebar } from './components/BotSidebar'
import { BotStage, type RightPaneMode } from './components/BotStage'
import { NewBotModal } from './components/NewBotModal'
import { SettingsPage, type SettingsTab } from './components/SettingsPage'
import { RemoteAuthGate } from './components/RemoteAuthGate'
import { CommandPalette } from './components/CommandPalette'
import { HudPill } from './components/HudPill'
import { RoutinesDrawer } from './components/RoutinesDrawer'
import type { CreateBotRequest, RuntimeInfo, SkillConfig } from './types/protocol'

const THEME_STORAGE_KEY = 'flock:theme'

export const App: React.FC = () => {
  const {
    connected,
    serverUrl,
    customServerUrl,
    authToken,
    authRequired,
    authError,
    setConnectionConfig,
    bots,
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
    fetchDiff,
    mergeBot,
    createPr,
    verifyBot,
    fetchFileTree,
    readFile,
    writeFile,
    deleteFile,
    fetchVisualTrace,
    clearHighlights,
    fetchRoutines,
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
    fetchWorkspaceInfo
  } = useDaemon()

  const { settings, updateSettings, resetSettings } = useSettings()

  const [selectedBotId, setSelectedBotId] = useState<string | null>(null)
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
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true)
  const [rightPane, setRightPane] = useState<RightPaneMode>('hidden')
  const [lastRightPane, setLastRightPane] = useState<
    'tasks' | 'review' | 'preview' | 'code'
  >('tasks')
  const [skills, setSkills] = useState<SkillConfig[]>([])

  const handleChangeRightPane = (pane: RightPaneMode) => {
    setRightPane(pane)
    if (pane !== 'hidden') {
      setLastRightPane(pane)
    }
  }

  const toggleRightSidebar = () => {
    setRightPane((cur) => (cur === 'hidden' ? lastRightPane : 'hidden'))
  }
  const [runtimes, setRuntimes] = useState<RuntimeInfo[]>([])
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    return saved === 'dark' ? 'dark' : 'light'
  })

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

  const selectSession = (id: string) => {
    const target = bots.find((b) => b.id === id)
    if (target?.parent_bot_id) {
      setOpenedTaskIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
    }
    setSelectedBotId(id)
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

  // Auto-open the New Bot configuration modal on first launch when no Bots exist yet
  useEffect(() => {
    if (!connected) return
    if (bots.length === 0 && !hasAutoOpenedOnboardingRef.current) {
      hasAutoOpenedOnboardingRef.current = true
      setNewBotModalOpen(true)
    }
  }, [connected, bots.length])

  // Keep Skills synced for @skill autocomplete (including workspace SKILL.md discovery)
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

  const handleRemoveBot = (botId: string) => {
    setOpenedTaskIds((prev) => prev.filter((id) => id !== botId))
    if (selectedBotId === botId) {
      const removed = bots.find((b) => b.id === botId)
      const fallback =
        (removed?.parent_bot_id
          ? bots.find((b) => b.id === removed.parent_bot_id)
          : null) ?? bots.find((b) => b.id !== botId && !b.parent_bot_id) ?? bots.find((b) => b.id !== botId)
      setSelectedBotId(fallback ? fallback.id : null)
    }
    removeBot(botId)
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

  const toggleHud = async (enabled: boolean, focusId?: string) => {
    setHudMode(enabled)
    if (!enabled && focusId) {
      setSelectedBotId(focusId)
    }
    if (window.flockNative?.setHudMode) {
      await window.flockNative.setHudMode(enabled)
    }
  }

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
      <HudPill
        bots={bots}
        onExpand={(botId) => {
          void toggleHud(false, botId)
        }}
      />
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
      {/* UNIFIED FULL-WIDTH TOP TITLEBAR (Draggable across full window width) */}
      <header
        className={`titlebar-drag flex h-[38px] shrink-0 items-center justify-between border-b border-black/[0.06] bg-[#FAFAFA] pr-2.5 dark:border-white/[0.06] dark:bg-[#0F0F12] ${
          isMacDesktop ? 'pl-[78px]' : 'pl-2.5'
        }`}
      >
        <div className="titlebar-no-drag flex items-center gap-2">
          {!isOnboarding && (
            <button
              type="button"
              onClick={() => setLeftSidebarOpen((v) => !v)}
              className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                leftSidebarOpen
                  ? 'text-neutral-600 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
                  : 'bg-black/[0.06] text-neutral-950 dark:bg-white/[0.1] dark:text-neutral-100'
              }`}
              title={leftSidebarOpen ? 'Collapse Left Sidebar (⌘B)' : 'Expand Left Sidebar (⌘B)'}
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>
          )}
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isOnboarding
                ? connected
                  ? 'bg-emerald-500'
                  : 'bg-rose-500'
                : 'bg-neutral-900 dark:bg-neutral-100'
            }`}
            title={connected ? 'Core Connected' : 'Daemon Offline'}
          />
          <span className="text-xs font-semibold tracking-tight text-neutral-950 dark:text-neutral-100">
            Flock
          </span>
          {!isOnboarding && (
            <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
              {bots.length}
            </span>
          )}
        </div>

        <div className="pointer-events-none truncate px-4 text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
          {isOnboarding
            ? 'Setup · Create your first Bot'
            : selectedBot
              ? selectedBot.name
              : 'New Bot'}
        </div>

        <div className="titlebar-no-drag flex items-center gap-1">
          {!isOnboarding && (
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              title="Command Palette (⌘K)"
            >
              <Search className="h-3 w-3" />
              <kbd className="font-sans text-[10px]">⌘K</kbd>
            </button>
          )}

          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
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
            className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
              settingsOpen
                ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
                : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
            }`}
            title="Settings (⌘,)"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>

          {!isOnboarding && (
            <button
              type="button"
              onClick={() => void toggleHud(true)}
              className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[10px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              title="Floating HUD Pill mode"
            >
              <Minimize2 className="h-2.5 w-2.5" />
              HUD
            </button>
          )}

          {!isOnboarding && selectedBot && (
            <>
              <span className="mx-0.5 h-3.5 w-px bg-black/[0.08] dark:bg-white/[0.1]" />
              <button
                type="button"
                onClick={toggleRightSidebar}
                className={`relative flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                  rightPane !== 'hidden'
                    ? 'bg-black/[0.08] text-neutral-950 dark:bg-white/[0.12] dark:text-neutral-100'
                    : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
                }`}
                title={
                  rightPane !== 'hidden'
                    ? 'Collapse Right Sidebar (⌘\\)'
                    : 'Expand Right Sidebar — Tasks / Code / Preview (⌘\\)'
                }
                aria-label="Toggle Right Sidebar"
              >
                <PanelRight className="h-3.5 w-3.5" />
                {rightPane === 'hidden' &&
                  bots.some((b) => b.parent_bot_id === selectedBot.id) && (
                    <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-neutral-900 dark:bg-neutral-100" />
                  )}
              </button>
            </>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT SIDEBAR: Hidden during first-launch onboarding or when collapsed */}
        {!isOnboarding && leftSidebarOpen && (
          <BotSidebar
            bots={bots}
            selectedBotId={selectedBot ? selectedBot.id : null}
            openedTaskIds={openedTaskIds}
            newBotModalOpen={newBotModalOpen}
            connected={connected}
            onSelectBot={(id) => {
              setSettingsOpen(false)
              setNewBotModalOpen(false)
              selectSession(id)
            }}
            onHideTaskFromSidebar={handleHideTaskFromSidebar}
            onNewBot={() => {
              setSettingsOpen(false)
              setRoutinesOpen(false)
              setNewBotModalOpen(true)
            }}
            onRemoveBot={handleRemoveBot}
            onRespondApproval={(id, approve) => respondApproval(id, approve)}
            onOpenRoutines={() => {
              setSettingsOpen(false)
              setNewBotModalOpen(false)
              setRoutinesOpen(true)
            }}
          />
        )}

        {/* CENTER STAGE (+ Collapsible Right Tasks/Code/Preview Sidebar) */}
        <main className="relative flex min-w-0 flex-1 overflow-hidden">
          {selectedBot && !isOnboarding ? (
            <BotStage
              bot={selectedBot}
              bots={bots}
              runtimes={runtimes}
              skills={skills}
              theme={theme}
              rightPane={rightPane}
              onChangeRightPane={handleChangeRightPane}
              terminalLog={terminalLogs[selectedBot.id] ?? ''}
              viewportFrame={viewportFrames[selectedBot.id]}
              onSelectBot={selectSession}
              onDelegateTask={(req) => createBot(req)}
              onSendBotMessage={(id, text) => sendMessage(id, text)}
              onStopBot={(id) => stopBot(id)}
              onRemoveBot={handleRemoveBot}
              onRespondBotApproval={(id, approve) =>
                respondApproval(id, approve)
              }
              onSendMessage={(text, attachments) =>
                sendMessage(selectedBot.id, text, attachments)
              }
              onUploadAttachment={(filename, mimeType, dataBase64) =>
                uploadAttachment(selectedBot.id, filename, mimeType, dataBase64)
              }
              onRewindCheckpoint={async (checkpointId) => {
                await rewindCheckpoint(selectedBot.id, checkpointId)
              }}
              onUpdateModel={async (model) => {
                await updateBotModel(selectedBot.id, model)
              }}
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
            />
          ) : (
            <section className="flex h-full w-full flex-col items-center justify-center bg-white px-6 dark:bg-[#09090B]">
              <div className="flex max-w-sm flex-col items-center text-center">
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl border border-black/[0.08] bg-[#FAFAFA] text-neutral-900 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-100">
                  <Bot className="h-5 w-5" />
                </div>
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

      <NewBotModal
        open={newBotModalOpen}
        isFirstBot={isOnboarding}
        disabled={!connected}
        bots={bots}
        runtimes={runtimes}
        settings={settings}
        onRefreshRuntimes={refreshRuntimes}
        onFetchWorkspaceInfo={fetchWorkspaceInfo}
        onOpenSettings={() => {
          setNewBotModalOpen(false)
          setSettingsOpen(true)
        }}
        onClose={() => setNewBotModalOpen(false)}
        onCreate={handleDispatch}
      />

      <SettingsPage
        open={settingsOpen}
        initialTab={settingsTab}
        theme={theme}
        connected={connected}
        serverUrl={serverUrl}
        customServerUrl={customServerUrl}
        authToken={authToken}
        runtimes={runtimes}
        settings={settings}
        onChangeTheme={setTheme}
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
        onOpenRoutines={() => {
          setSettingsOpen(false)
          setRoutinesOpen(true)
        }}
        onClose={() => setSettingsOpen(false)}
      />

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
        onToggleTheme={() =>
          setTheme((t) => (t === 'light' ? 'dark' : 'light'))
        }
        onEnterHud={() => void toggleHud(true)}
        onRespondApproval={(id, approve) => respondApproval(id, approve)}
        onVerifyBot={(id) => void verifyBot(id, true)}
        onCreatePr={(id) => void createPr(id)}
        onStopBot={(id) => stopBot(id)}
      />
    </div>
  )
}

export default App
