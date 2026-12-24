import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useDaemon } from './hooks/useDaemon'
import { useSettings } from './hooks/useSettings'
import { BotSidebar } from './components/BotSidebar'
import { BotStage } from './components/BotStage'
import { NewBotStage } from './components/NewBotStage'
import { SettingsPage } from './components/SettingsPage'
import { RemoteAuthGate } from './components/RemoteAuthGate'
import { CommandPalette } from './components/CommandPalette'
import { ExtensionsDrawer } from './components/ExtensionsDrawer'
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
    sendTerminalInput,
    resizeTerminal,
    respondApproval,
    sendAnnotation,
    sendDiffComment,
    setPreviewUrl,
    browserInteract,
    stopBot,
    removeBot,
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
    toggleRoutine,
    runRoutineNow,
    deleteRoutine,
    fetchMcpServers,
    createMcpServer,
    toggleMcpServer,
    deleteMcpServer,
    fetchSkills,
    createSkill,
    toggleSkill,
    deleteSkill,
    fetchDaemonSettings,
    updateDaemonSettings,
    fetchRuntimes
  } = useDaemon()

  const { settings, updateSettings, resetSettings } = useSettings()

  const [selectedBotId, setSelectedBotId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [hudMode, setHudMode] = useState(false)
  const [routinesOpen, setRoutinesOpen] = useState(false)
  const [extensionsOpen, setExtensionsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [skills, setSkills] = useState<SkillConfig[]>([])
  const [runtimes, setRuntimes] = useState<RuntimeInfo[]>([])
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    return saved === 'dark' ? 'dark' : 'light'
  })

  const pendingAutoSelectRef = useRef(false)
  const prevBotIdsRef = useRef<Set<string>>(new Set())

  const refreshRuntimes = async () => {
    const list = await fetchRuntimes()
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

  // Auto-select newly dispatched Bot in the center AI stage
  useEffect(() => {
    const prevIds = prevBotIdsRef.current
    if (pendingAutoSelectRef.current) {
      const newlyAdded = bots.find((b) => !prevIds.has(b.id))
      if (newlyAdded) {
        setSelectedBotId(newlyAdded.id)
        setSettingsOpen(false)
        pendingAutoSelectRef.current = false
      }
    }
    prevBotIdsRef.current = new Set(bots.map((b) => b.id))
  }, [bots])

  // Global shortcuts: ⌘K (Command Palette), ⌘N (New Bot Canvas), ⌘, (Settings)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault()
        setSettingsOpen((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        setSettingsOpen(false)
        setSelectedBotId(null)
        window.setTimeout(
          () => window.dispatchEvent(new Event('flock:focus-dispatch')),
          30
        )
      } else if (e.key === 'Escape' && settingsOpen && !paletteOpen) {
        setSettingsOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [settingsOpen, paletteOpen])

  const handleDispatch = (req: CreateBotRequest) => {
    pendingAutoSelectRef.current = true
    createBot(req)
  }

  const handleRemoveBot = (botId: string) => {
    if (selectedBotId === botId) {
      const next = bots.find((b) => b.id !== botId)
      setSelectedBotId(next ? next.id : null)
    }
    removeBot(botId)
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

  return (
    <div className="flex h-full w-full overflow-hidden bg-white text-zinc-900 dark:bg-[#09090B] dark:text-zinc-100">
      {/* LEFT SIDEBAR: Persistent Multi-Bot Roster */}
      <BotSidebar
        bots={bots}
        selectedBotId={selectedBot ? selectedBot.id : null}
        settingsOpen={settingsOpen}
        connected={connected}
        theme={theme}
        onSelectBot={(id) => {
          setSettingsOpen(false)
          setSelectedBotId(id)
        }}
        onNewBot={() => {
          setSettingsOpen(false)
          setSelectedBotId(null)
          window.setTimeout(
            () => window.dispatchEvent(new Event('flock:focus-dispatch')),
            30
          )
        }}
        onRemoveBot={handleRemoveBot}
        onRespondApproval={(id, approve) => respondApproval(id, approve)}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenExtensions={() => setExtensionsOpen(true)}
        onOpenRoutines={() => setRoutinesOpen(true)}
        onOpenSettings={() => setSettingsOpen((v) => !v)}
        onToggleTheme={() =>
          setTheme((t) => (t === 'light' ? 'dark' : 'light'))
        }
        onEnterHud={() => void toggleHud(true)}
      />

      {/* CENTER STAGE (+ Collapsible Right Preview/Code Pane) */}
      <main className="relative flex min-w-0 flex-1 overflow-hidden">
        {selectedBot ? (
          <BotStage
            bot={selectedBot}
            bots={bots}
            skills={skills}
            theme={theme}
            terminalLog={terminalLogs[selectedBot.id] ?? ''}
            viewportFrame={viewportFrames[selectedBot.id]}
            onSendMessage={(text) => sendMessage(selectedBot.id, text)}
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
          <NewBotStage
            disabled={!connected}
            bots={bots}
            skills={skills}
            runtimes={runtimes}
            settings={settings}
            onRefreshRuntimes={refreshRuntimes}
            onOpenSettings={() => setSettingsOpen(true)}
            onDispatch={handleDispatch}
          />
        )}
      </main>

      <SettingsPage
        open={settingsOpen}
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
        onOpenExtensions={() => {
          setSettingsOpen(false)
          setExtensionsOpen(true)
        }}
        onOpenRoutines={() => {
          setSettingsOpen(false)
          setRoutinesOpen(true)
        }}
        onClose={() => setSettingsOpen(false)}
      />

      <ExtensionsDrawer
        open={extensionsOpen}
        onClose={() => setExtensionsOpen(false)}
        onFetchMcpServers={fetchMcpServers}
        onCreateMcpServer={createMcpServer}
        onToggleMcpServer={toggleMcpServer}
        onDeleteMcpServer={deleteMcpServer}
        onFetchSkills={() => fetchSkills(activeRepoPath)}
        onCreateSkill={createSkill}
        onToggleSkill={toggleSkill}
        onDeleteSkill={deleteSkill}
        onSkillsChanged={setSkills}
      />

      <RoutinesDrawer
        open={routinesOpen}
        onClose={() => setRoutinesOpen(false)}
        onFetchRoutines={fetchRoutines}
        onCreateRoutine={createRoutine}
        onToggleRoutine={toggleRoutine}
        onRunRoutineNow={runRoutineNow}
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
          setSelectedBotId(id)
        }}
        onGoToWall={() => {
          setSettingsOpen(false)
          setSelectedBotId(null)
          window.setTimeout(
            () => window.dispatchEvent(new Event('flock:focus-dispatch')),
            30
          )
        }}
        onFocusNewBot={() => {
          setSettingsOpen(false)
          setSelectedBotId(null)
          window.setTimeout(
            () => window.dispatchEvent(new Event('flock:focus-dispatch')),
            30
          )
        }}
        onOpenExtensions={() => setExtensionsOpen(true)}
        onOpenRoutines={() => setRoutinesOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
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
