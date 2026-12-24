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
    createBot,
    sendMessage,
    sendAnnotation,
    setPreviewUrl,
    stopBot,
    removeBot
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
              onBack={() => setFocusedBotId(null)}
              onSendMessage={(text) => sendMessage(focusedBot.id, text)}
              onSendAnnotation={(rect, note, url) =>
                sendAnnotation(focusedBot.id, rect, note, url)
              }
              onSetPreviewUrl={(url) => setPreviewUrl(focusedBot.id, url)}
              onStop={() => stopBot(focusedBot.id)}
            />
          ) : (
            <>
              <BotWall
                bots={bots}
                onSelect={(id) => setFocusedBotId(id)}
                onRemove={(id) => removeBot(id)}
              />
              <CommandBar disabled={!connected} onDispatch={createBot} />
            </>
          )}
        </main>
      </div>
    </LayoutGroup>
  )
}

export default App
