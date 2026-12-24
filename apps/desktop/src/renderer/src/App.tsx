import React, { useEffect, useMemo, useState } from 'react'
import { LayoutGroup } from 'framer-motion'
import { Clock, Minimize2, Moon, Radio, Search, Sun } from 'lucide-react'
import { useDaemon } from './hooks/useDaemon'
import { BotWall } from './components/BotWall'
import { FocusView } from './components/FocusView'
import { CommandBar } from './components/CommandBar'
import { CommandPalette } from './components/CommandPalette'
import { HudPill } from './components/HudPill'
import { RoutinesDrawer } from './components/RoutinesDrawer'

const THEME_STORAGE_KEY = 'flock:theme'

export const App: React.FC = () => {
  const {
    connected,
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
    openInEditor,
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
    deleteRoutine
  } = useDaemon()

  const [focusedBotId, setFocusedBotId] = useState<string | null>(null)
  const [hudMode, setHudMode] = useState(false)
  const [routinesOpen, setRoutinesOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    return saved === 'dark' ? 'dark' : 'light'
  })

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'dark') {
      root.classList.add('dark')
    } else {
      root.classList.remove('dark')
    }
    window.localStorage.setItem(THEME_STORAGE_KEY, theme)
  }, [theme])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const focusedBot = useMemo(
    () => bots.find((b) => b.id === focusedBotId) ?? null,
    [bots, focusedBotId]
  )

  const toggleHud = async (enabled: boolean, focusId?: string) => {
    setHudMode(enabled)
    if (!enabled && focusId) {
      setFocusedBotId(focusId)
    }
    if (window.flockNative?.setHudMode) {
      await window.flockNative.setHudMode(enabled)
    }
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

  return (
    <LayoutGroup>
      <div className="flex h-full w-full flex-col bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
        {/* Minimal macOS-friendly translucent top chrome */}
        <header className="titlebar-drag flex h-11 shrink-0 items-center justify-between border-b border-zinc-200/80 bg-white/80 px-4 pl-20 backdrop-blur-md dark:border-white/5 dark:bg-zinc-950/80">
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              Flock
            </span>
            <span className="rounded-full border border-zinc-200 bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-600 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400">
              {bots.length} {bots.length === 1 ? 'Bot' : 'Bots'}
            </span>
          </div>

          <div className="titlebar-no-drag flex items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              <Radio
                className={`h-3 w-3 ${
                  connected
                    ? 'text-emerald-500 dark:text-emerald-400'
                    : 'text-rose-500 dark:text-rose-400'
                }`}
              />
              {connected ? 'Rust Core Connected' : 'Daemon Offline'}
            </div>

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
              title="Command Palette (⌘K)"
            >
              <Search className="h-3 w-3" />
              <kbd className="font-sans text-[10px] text-zinc-400">⌘K</kbd>
            </button>

            <button
              type="button"
              onClick={() => setRoutinesOpen(true)}
              className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
              title="Scheduled Bot Routines"
            >
              <Clock className="h-3 w-3" />
              Routines
            </button>

            <button
              type="button"
              onClick={() =>
                setTheme((t) => (t === 'light' ? 'dark' : 'light'))
              }
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
              title={
                theme === 'light'
                  ? 'Switch to dark mode'
                  : 'Switch to light mode'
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
              onClick={() => void toggleHud(true)}
              className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10"
              title="Switch to floating HUD Pill mode"
            >
              <Minimize2 className="h-3 w-3" />
              HUD
            </button>
          </div>
        </header>

        {/* Main Workspace Stage */}
        <main className="relative min-h-0 flex-1">
          {focusedBot ? (
            <FocusView
              bot={focusedBot}
              theme={theme}
              terminalLog={terminalLogs[focusedBot.id] ?? ''}
              viewportFrame={viewportFrames[focusedBot.id]}
              onBack={() => setFocusedBotId(null)}
              onSendMessage={(text) => sendMessage(focusedBot.id, text)}
              onSendTerminalInput={(data) =>
                sendTerminalInput(focusedBot.id, data)
              }
              onResizeTerminal={(cols, rows) =>
                resizeTerminal(focusedBot.id, cols, rows)
              }
              onRespondApproval={(approve) =>
                respondApproval(focusedBot.id, approve)
              }
              onSendAnnotation={(rect, note, url) =>
                sendAnnotation(focusedBot.id, rect, note, url)
              }
              onSendDiffComment={(req) => sendDiffComment(focusedBot.id, req)}
              onClearHighlights={() => void clearHighlights(focusedBot.id)}
              onSetPreviewUrl={(url) => setPreviewUrl(focusedBot.id, url)}
              onBrowserInteract={(action) =>
                browserInteract(focusedBot.id, action)
              }
              onStop={() => stopBot(focusedBot.id)}
              onFetchDiff={() => fetchDiff(focusedBot.id)}
              onFetchVisualTrace={() => fetchVisualTrace(focusedBot.id)}
              onMerge={() => mergeBot(focusedBot.id)}
              onCreatePr={() => createPr(focusedBot.id)}
              onOpenInEditor={(editor) => openInEditor(focusedBot.id, editor)}
              onVerifyBot={() => verifyBot(focusedBot.id, true)}
              onFetchFileTree={() => fetchFileTree(focusedBot.id)}
              onReadFile={(path) => readFile(focusedBot.id, path)}
              onWriteFile={(path, content) =>
                writeFile(focusedBot.id, path, content)
              }
              onDeleteFile={(path) => deleteFile(focusedBot.id, path)}
            />
          ) : (
            <>
              <BotWall
                bots={bots}
                viewportFrames={viewportFrames}
                onSelect={(id) => setFocusedBotId(id)}
                onRemove={(id) => removeBot(id)}
                onRespondApproval={(id, approve) =>
                  respondApproval(id, approve)
                }
              />
              <CommandBar
                disabled={!connected}
                bots={bots}
                onDispatch={createBot}
              />
            </>
          )}
        </main>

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
          focusedBot={focusedBot}
          theme={theme}
          onSelectBot={(id) => setFocusedBotId(id)}
          onGoToWall={() => setFocusedBotId(null)}
          onFocusNewBot={() => {
            setFocusedBotId(null)
            window.setTimeout(
              () => window.dispatchEvent(new Event('flock:focus-dispatch')),
              40
            )
          }}
          onOpenRoutines={() => setRoutinesOpen(true)}
          onToggleTheme={() =>
            setTheme((t) => (t === 'light' ? 'dark' : 'light'))
          }
          onEnterHud={() => void toggleHud(true)}
          onRespondApproval={(id, approve) => respondApproval(id, approve)}
          onOpenInEditor={(id) => void openInEditor(id)}
          onVerifyBot={(id) => void verifyBot(id, true)}
          onCreatePr={(id) => void createPr(id)}
          onStopBot={(id) => stopBot(id)}
        />
      </div>
    </LayoutGroup>
  )
}

export default App
