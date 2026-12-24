import React, { useState } from 'react'
import { motion } from 'framer-motion'
import {
  ArrowLeft,
  Crosshair,
  Globe,
  MousePointerClick,
  RefreshCw,
  Send,
  Square,
  Terminal
} from 'lucide-react'
import type { BotState, NormalizedRect } from '../types/protocol'
import { AnnotationCanvas } from './AnnotationCanvas'

interface FocusViewProps {
  bot: BotState
  terminalLog: string
  onBack: () => void
  onSendMessage: (text: string) => void
  onSendAnnotation: (rect: NormalizedRect, note: string, url?: string) => void
  onSetPreviewUrl: (url: string) => void
  onStop: () => void
}

export const FocusView: React.FC<FocusViewProps> = ({
  bot,
  terminalLog,
  onBack,
  onSendMessage,
  onSendAnnotation,
  onSetPreviewUrl,
  onStop
}) => {
  const [mode, setMode] = useState<'interact' | 'annotate'>('annotate')
  const [urlInput, setUrlInput] = useState(
    bot.preview_url === 'about:blank' ? 'http://localhost:5173' : bot.preview_url
  )
  const [reloadKey, setReloadKey] = useState(0)
  const [chatInput, setChatInput] = useState('')
  const [showRawTerminal, setShowRawTerminal] = useState(false)

  const hasLiveUrl =
    bot.preview_url &&
    bot.preview_url !== 'about:blank' &&
    /^https?:\/\//i.test(bot.preview_url)

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = urlInput.trim()
    if (!trimmed) return
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `http://${trimmed}`
    setUrlInput(normalized)
    onSetPreviewUrl(normalized)
  }

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!chatInput.trim()) return
    onSendMessage(chatInput.trim())
    setChatInput('')
  }

  return (
    <motion.div
      layoutId={`bot-card-${bot.id}`}
      className="flex h-full w-full flex-col bg-zinc-950"
    >
      {/* Minimal Focus Top Bar */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-white/10 px-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-zinc-400 hover:bg-white/5 hover:text-zinc-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All Bots
          </button>
          <span className="h-4 w-px bg-white/10" />
          <span className="truncate text-sm font-medium text-zinc-100">
            {bot.name}
          </span>
          <span className="truncate text-xs text-zinc-500">{bot.summary}</span>
        </div>

        {/* Mode toggle: Interact vs Annotate */}
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-white/10 bg-zinc-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode('interact')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
                mode === 'interact'
                  ? 'bg-white/10 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <MousePointerClick className="h-3.5 w-3.5" />
              Interact
            </button>
            <button
              type="button"
              onClick={() => setMode('annotate')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
                mode === 'annotate'
                  ? 'bg-indigo-500 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Crosshair className="h-3.5 w-3.5" />
              Annotate
            </button>
          </div>

          <button
            type="button"
            onClick={onStop}
            className="flex h-7 items-center gap-1 rounded-lg border border-white/10 px-2.5 text-xs text-zinc-300 hover:border-rose-500/40 hover:text-rose-300"
          >
            <Square className="h-3 w-3" />
            Pause
          </button>
        </div>
      </div>

      {/* 75% Live Visual Viewport + 25% Minimal Timeline */}
      <div className="flex min-h-0 flex-1">
        {/* Left 75%: Browser Viewport + Annotation Overlay */}
        <div className="flex flex-[3] flex-col border-r border-white/10 bg-zinc-900/40">
          <form
            onSubmit={handleUrlSubmit}
            className="flex h-10 items-center gap-2 border-b border-white/5 px-3"
          >
            <Globe className="h-3.5 w-3.5 text-zinc-500" />
            <input
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="http://localhost:5173"
              className="flex-1 bg-transparent text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="rounded-md p-1 text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
              title="Reload viewport"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </form>

          <div className="relative flex-1 overflow-hidden bg-zinc-950">
            {hasLiveUrl ? (
              <iframe
                key={`${bot.preview_url}-${reloadKey}`}
                src={bot.preview_url}
                title={bot.name}
                className="h-full w-full border-0 bg-white"
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-zinc-500">
                <Globe className="h-10 w-10 opacity-30" />
                <p className="text-sm text-zinc-400">
                  Enter a preview URL above to give this Bot eyes
                </p>
                <p className="text-xs text-zinc-600">
                  Tip: Switch to Annotate mode and drag a box anywhere on the
                  screen to guide fixes.
                </p>
              </div>
            )}

            <AnnotationCanvas
              active={mode === 'annotate'}
              annotations={bot.annotations}
              onSubmit={(rect, note) =>
                onSendAnnotation(rect, note, bot.preview_url)
              }
            />
          </div>
        </div>

        {/* Right 25%: Minimal Step Timeline (raw terminal tucked away behind toggle) */}
        <div className="flex flex-1 min-w-[290px] max-w-[380px] flex-col bg-zinc-950">
          <div className="flex h-10 items-center justify-between border-b border-white/5 px-3">
            <span className="text-xs font-medium text-zinc-400">
              {showRawTerminal ? 'Raw Terminal' : 'Activity'}
            </span>
            <button
              type="button"
              onClick={() => setShowRawTerminal((v) => !v)}
              className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] ${
                showRawTerminal
                  ? 'bg-white/10 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <Terminal className="h-3 w-3" />
              CLI
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {showRawTerminal ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-zinc-300">
                {terminalLog || 'No raw PTY output yet.'}
              </pre>
            ) : (
              <div className="flex flex-col gap-2.5">
                {bot.steps.map((step) => (
                  <div
                    key={step.id}
                    className={`rounded-xl border px-3 py-2 text-xs leading-relaxed ${
                      step.kind === 'user'
                        ? 'border-white/10 bg-white/5 text-zinc-100'
                        : step.kind === 'annotation'
                          ? 'border-indigo-500/35 bg-indigo-500/10 text-indigo-100'
                          : step.kind === 'guard'
                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                            : 'border-white/5 bg-zinc-900/70 text-zinc-300'
                    }`}
                  >
                    {step.text}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Instant steer / interrupt input */}
          <form
            onSubmit={handleChatSubmit}
            className="border-t border-white/10 p-3"
          >
            <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900 px-2.5 py-1.5 focus-within:border-indigo-500/60">
              <input
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Steer or interrupt this Bot…"
                className="flex-1 bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!chatInput.trim()}
                className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500 text-white hover:bg-indigo-400 disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
          </form>
        </div>
      </div>
    </motion.div>
  )
}
