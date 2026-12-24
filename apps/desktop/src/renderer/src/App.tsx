import React, { useMemo, useState } from 'react'
import { LayoutGroup } from 'framer-motion'
import { Minimize2, Radio } from 'lucide-react'
import { useDaemon } from './hooks/useDaemon'
import { BotWall } from './components/BotWall'
import { FocusView } from './components/FocusView'
import { CommandBar } from './components/CommandBar'
import { HudPill } from './components/HudPill'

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
    setPreviewUrl,
    browserInteract,
    stopBot,
    removeBot,
    fetchDiff,
    mergeBot,
    fetchFileTree,
    readFile,
    writeFile,
    deleteFile,
    fetchVisualTrace,
    clearHighlights
  } = useDaemon()

  const [focusedBotId, setFocusedBotId] = useState<string | null>(null)
  const [hudMode, setHudMode] = useState(false)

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
      <div className="flex h-full w-full flex-col bg-zinc-950 text-zinc-100">
        {/* Minimal macOS-friendly translucent top chrome */}
        <header className="titlebar-drag flex h-11 shrink-0 items-center justify-between border-b border-white/5 px-4 pl-20">
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-semibold tracking-tight text-zinc-100">
              Flock
            </span>
            <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-zinc-400">
              {bots.length} {bots.length === 1 ? 'Bot' : 'Bots'}
            </span>
          </div>

          <div className="titlebar-no-drag flex items-center gap-3">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              <Radio
                className={`h-3 w-3 ${
                  connected ? 'text-emerald-400' : 'text-rose-400'
                }`}
              />
              {connected ? 'Rust Core Connected' : 'Daemon Offline'}
            </div>

            <button
              type="button"
              onClick={() => void toggleHud(true)}
              className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/10"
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
              onClearHighlights={() => void clearHighlights(focusedBot.id)}
              onSetPreviewUrl={(url) => setPreviewUrl(focusedBot.id, url)}
              onBrowserInteract={(action) =>
                browserInteract(focusedBot.id, action)
              }
              onStop={() => stopBot(focusedBot.id)}
              onFetchDiff={() => fetchDiff(focusedBot.id)}
              onFetchVisualTrace={() => fetchVisualTrace(focusedBot.id)}
              onMerge={() => mergeBot(focusedBot.id)}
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
      </div>
    </LayoutGroup>
  )
}

export default App
