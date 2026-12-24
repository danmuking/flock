import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  BotState,
  CreateBotRequest,
  NormalizedRect,
  ServerEvent
} from '../types/protocol'

const DAEMON_WS_URL = 'ws://127.0.0.1:17420/ws'

export function useDaemon() {
  const [connected, setConnected] = useState(false)
  const [bots, setBots] = useState<BotState[]>([])
  const [terminalLogs, setTerminalLogs] = useState<Record<string, string>>({})
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectTimer = useRef<number | null>(null)

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return

    const ws = new WebSocket(DAEMON_WS_URL)
    wsRef.current = ws

    ws.onopen = () => {
      setConnected(true)
    }

    ws.onclose = () => {
      setConnected(false)
      wsRef.current = null
      reconnectTimer.current = window.setTimeout(connect, 2000)
    }

    ws.onerror = () => {
      ws.close()
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as ServerEvent
        switch (msg.type) {
          case 'snapshot':
            setBots(msg.bots)
            break
          case 'bot_updated':
            setBots((prev) => {
              const exists = prev.some((b) => b.id === msg.bot.id)
              if (exists) {
                return prev.map((b) => (b.id === msg.bot.id ? msg.bot : b))
              }
              return [msg.bot, ...prev]
            })
            break
          case 'bot_removed':
            setBots((prev) => prev.filter((b) => b.id !== msg.bot_id))
            break
          case 'bot_terminal_chunk':
            setTerminalLogs((prev) => ({
              ...prev,
              [msg.bot_id]: ((prev[msg.bot_id] ?? '') + msg.chunk).slice(-16000)
            }))
            break
          default:
            break
        }
      } catch {
        // Ignore malformed frames
      }
    }
  }, [])

  useEffect(() => {
    connect()
    return () => {
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current)
      wsRef.current?.close()
    }
  }, [connect])

  const send = useCallback((payload: unknown) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload))
    }
  }, [])

  const createBot = useCallback(
    (request: CreateBotRequest) => send({ type: 'create_bot', request }),
    [send]
  )

  const sendMessage = useCallback(
    (botId: string, text: string) =>
      send({ type: 'send_message', bot_id: botId, text }),
    [send]
  )

  const sendAnnotation = useCallback(
    (botId: string, rect: NormalizedRect, note: string, url?: string) =>
      send({
        type: 'send_annotation',
        bot_id: botId,
        rect,
        note,
        url: url ?? null,
        selector: null
      }),
    [send]
  )

  const setPreviewUrl = useCallback(
    (botId: string, url: string) =>
      send({ type: 'set_preview_url', bot_id: botId, url }),
    [send]
  )

  const stopBot = useCallback(
    (botId: string) => send({ type: 'stop_bot', bot_id: botId }),
    [send]
  )

  const removeBot = useCallback(
    (botId: string) => send({ type: 'remove_bot', bot_id: botId }),
    [send]
  )

  return {
    connected,
    bots,
    terminalLogs,
    createBot,
    sendMessage,
    sendAnnotation,
    setPreviewUrl,
    stopBot,
    removeBot
  }
}
