import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  BotDiffSummary,
  BotState,
  BrowserAction,
  CreateBotRequest,
  MergeResult,
  NormalizedRect,
  ServerEvent
} from '../types/protocol'

const DAEMON_HTTP_URL = 'http://127.0.0.1:17420'
const DAEMON_WS_URL = 'ws://127.0.0.1:17420/ws'

export function useDaemon() {
  const [connected, setConnected] = useState(false)
  const [bots, setBots] = useState<BotState[]>([])
  const [terminalLogs, setTerminalLogs] = useState<Record<string, string>>({})
  const [viewportFrames, setViewportFrames] = useState<Record<string, string>>(
    {}
  )
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectTimer = useRef<number | null>(null)

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return

    const ws = new WebSocket(DAEMON_WS_URL)
    wsRef.current = ws

    ws.onopen = () => setConnected(true)

    ws.onclose = () => {
      setConnected(false)
      wsRef.current = null
      reconnectTimer.current = window.setTimeout(connect, 2000)
    }

    ws.onerror = () => ws.close()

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
            setViewportFrames((prev) => {
              const next = { ...prev }
              delete next[msg.bot_id]
              return next
            })
            break
          case 'bot_terminal_chunk':
            setTerminalLogs((prev) => ({
              ...prev,
              [msg.bot_id]: ((prev[msg.bot_id] ?? '') + msg.chunk).slice(
                -16000
              )
            }))
            break
          case 'bot_viewport_frame':
            setViewportFrames((prev) => ({
              ...prev,
              [msg.bot_id]: `data:${msg.mime};base64,${msg.data_base64}`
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

  const sendTerminalInput = useCallback(
    (botId: string, data: string) =>
      send({ type: 'send_terminal_input', bot_id: botId, data }),
    [send]
  )

  const resizeTerminal = useCallback(
    (botId: string, cols: number, rows: number) =>
      send({ type: 'resize_terminal', bot_id: botId, cols, rows }),
    [send]
  )

  const respondApproval = useCallback(
    (botId: string, approve: boolean) =>
      send({ type: 'respond_approval', bot_id: botId, approve }),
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

  const browserInteract = useCallback(
    (botId: string, interaction: BrowserAction) =>
      send({ type: 'browser_interact', bot_id: botId, interaction }),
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

  const fetchDiff = useCallback(
    async (botId: string): Promise<BotDiffSummary> => {
      const res = await fetch(`${DAEMON_HTTP_URL}/api/bots/${botId}/diff`)
      if (!res.ok) throw new Error('Failed to fetch diff')
      return (await res.json()) as BotDiffSummary
    },
    []
  )

  const mergeBot = useCallback(async (botId: string): Promise<MergeResult> => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/bots/${botId}/merge`, {
      method: 'POST'
    })
    if (!res.ok) throw new Error('Failed to merge bot branch')
    return (await res.json()) as MergeResult
  }, [])

  const fetchFileTree = useCallback(async (botId: string) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/bots/${botId}/files`)
    if (!res.ok) throw new Error('Failed to load workspace files')
    return (await res.json()) as import('../types/protocol').FileTreeNode[]
  }, [])

  const readFile = useCallback(async (botId: string, path: string) => {
    const res = await fetch(
      `${DAEMON_HTTP_URL}/api/bots/${botId}/files/content?path=${encodeURIComponent(path)}`
    )
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(err.error || 'Failed to read file')
    }
    return (await res.json()) as import('../types/protocol').FileContentResponse
  }, [])

  const writeFile = useCallback(
    async (botId: string, path: string, content: string) => {
      const res = await fetch(
        `${DAEMON_HTTP_URL}/api/bots/${botId}/files/content`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, content })
        }
      )
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to save file')
      }
    },
    []
  )

  const deleteFile = useCallback(async (botId: string, path: string) => {
    const res = await fetch(
      `${DAEMON_HTTP_URL}/api/bots/${botId}/files/content?path=${encodeURIComponent(path)}`,
      { method: 'DELETE' }
    )
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(err.error || 'Failed to delete file')
    }
  }, [])

  const fetchVisualTrace = useCallback(async (botId: string) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/bots/${botId}/trace`)
    if (!res.ok) return []
    return (await res.json()) as import('../types/protocol').VisualTraceFrame[]
  }, [])

  const clearHighlights = useCallback(async (botId: string) => {
    await fetch(`${DAEMON_HTTP_URL}/api/bots/${botId}/highlights`, {
      method: 'DELETE'
    })
  }, [])

  const sendDiffComment = useCallback(
    async (
      botId: string,
      req: import('../types/protocol').DiffCommentRequest
    ) => {
      const res = await fetch(
        `${DAEMON_HTTP_URL}/api/bots/${botId}/diff/comment`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req)
        }
      )
      if (!res.ok) throw new Error('Failed to send diff comment')
    },
    []
  )

  const fetchRoutines = useCallback(async () => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/routines`)
    if (!res.ok) return []
    return (await res.json()) as import('../types/protocol').Routine[]
  }, [])

  const createRoutine = useCallback(
    async (req: import('../types/protocol').CreateRoutineRequest) => {
      const res = await fetch(`${DAEMON_HTTP_URL}/api/routines`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      if (!res.ok) throw new Error('Failed to create routine')
      return (await res.json()) as import('../types/protocol').Routine
    },
    []
  )

  const toggleRoutine = useCallback(async (id: string, enabled: boolean) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/routines/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    })
    if (!res.ok) throw new Error('Failed to update routine')
    return (await res.json()) as import('../types/protocol').Routine
  }, [])

  const runRoutineNow = useCallback(async (id: string) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/routines/${id}/run`, {
      method: 'POST'
    })
    if (!res.ok) throw new Error('Failed to run routine')
  }, [])

  const deleteRoutine = useCallback(async (id: string) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/routines/${id}`, {
      method: 'DELETE'
    })
    if (!res.ok) throw new Error('Failed to delete routine')
  }, [])

  const createPr = useCallback(
    async (
      botId: string,
      opts?: { title?: string; body?: string; draft?: boolean }
    ) => {
      const res = await fetch(`${DAEMON_HTTP_URL}/api/bots/${botId}/pr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts ?? {})
      })
      if (!res.ok) throw new Error('Failed to create Pull Request')
      return (await res.json()) as import('../types/protocol').PrResult
    },
    []
  )

  const openInEditor = useCallback(async (botId: string, editor?: string) => {
    const res = await fetch(
      `${DAEMON_HTTP_URL}/api/bots/${botId}/open-editor`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ editor: editor ?? 'auto' })
      }
    )
    if (!res.ok) throw new Error('Failed to open external editor')
    return (await res.json()) as import('../types/protocol').OpenEditorResult
  }, [])

  const verifyBot = useCallback(async (botId: string, autoFix = true) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/bots/${botId}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_fix: autoFix })
    })
    if (!res.ok) throw new Error('Failed to run verify hooks')
    return (await res.json()) as import('../types/protocol').HookRunResult
  }, [])

  const fetchMcpServers = useCallback(async () => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/mcp-servers`)
    if (!res.ok) return []
    return (await res.json()) as import('../types/protocol').McpServerConfig[]
  }, [])

  const createMcpServer = useCallback(
    async (req: import('../types/protocol').CreateMcpServerRequest) => {
      const res = await fetch(`${DAEMON_HTTP_URL}/api/mcp-servers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      if (!res.ok) throw new Error('Failed to add MCP server')
      return (await res.json()) as import('../types/protocol').McpServerConfig
    },
    []
  )

  const toggleMcpServer = useCallback(async (id: string, enabled: boolean) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/mcp-servers/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    })
    if (!res.ok) throw new Error('Failed to update MCP server')
    return (await res.json()) as import('../types/protocol').McpServerConfig
  }, [])

  const deleteMcpServer = useCallback(async (id: string) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/mcp-servers/${id}`, {
      method: 'DELETE'
    })
    if (!res.ok) throw new Error('Failed to delete MCP server')
  }, [])

  const fetchSkills = useCallback(async (repoPath?: string) => {
    const qs = repoPath ? `?repo_path=${encodeURIComponent(repoPath)}` : ''
    const res = await fetch(`${DAEMON_HTTP_URL}/api/skills${qs}`)
    if (!res.ok) return []
    return (await res.json()) as import('../types/protocol').SkillConfig[]
  }, [])

  const createSkill = useCallback(
    async (req: import('../types/protocol').CreateSkillRequest) => {
      const res = await fetch(`${DAEMON_HTTP_URL}/api/skills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req)
      })
      if (!res.ok) throw new Error('Failed to create skill')
      return (await res.json()) as import('../types/protocol').SkillConfig
    },
    []
  )

  const toggleSkill = useCallback(async (id: string, enabled: boolean) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/skills/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    })
    if (!res.ok) throw new Error('Failed to update skill')
    return (await res.json()) as import('../types/protocol').SkillConfig
  }, [])

  const deleteSkill = useCallback(async (id: string) => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/skills/${id}`, {
      method: 'DELETE'
    })
    if (!res.ok) throw new Error('Failed to delete skill')
  }, [])

  const fetchDaemonSettings = useCallback(async () => {
    const res = await fetch(`${DAEMON_HTTP_URL}/api/settings`)
    if (!res.ok) throw new Error('Failed to load daemon settings')
    return (await res.json()) as {
      max_concurrency: number
      chrome_available: boolean
      version: string
    }
  }, [])

  const updateDaemonSettings = useCallback(
    async (patch: { max_concurrency?: number }) => {
      const res = await fetch(`${DAEMON_HTTP_URL}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      })
      if (!res.ok) throw new Error('Failed to update daemon settings')
      return (await res.json()) as {
        max_concurrency: number
        chrome_available: boolean
        version: string
      }
    },
    []
  )

  return {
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
    createPr,
    openInEditor,
    verifyBot,
    fetchFileTree,
    readFile,
    writeFile,
    deleteFile,
    fetchVisualTrace,
    clearHighlights,
    sendDiffComment,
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
    updateDaemonSettings
  }
}
