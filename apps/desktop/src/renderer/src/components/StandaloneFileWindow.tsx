import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { FileText, Moon, Sun } from 'lucide-react'
import { useFilesApi } from '../hooks/useFilesApi'
import { CodeWorkspace } from './CodeWorkspace'

const SERVER_URL_KEY = 'flock:server_url'
const AUTH_TOKEN_KEY = 'flock:auth_token'
const THEME_STORAGE_KEY = 'flock:theme'
const LOCAL_DEFAULT_HTTP = 'http://127.0.0.1:17420'

function detectDefaultServerUrl(): string {
  if (typeof window === 'undefined') return LOCAL_DEFAULT_HTTP
  const { protocol, hostname, port, origin } = window.location
  if (
    (protocol === 'http:' || protocol === 'https:') &&
    port !== '5173' &&
    port !== '5174' &&
    hostname !== ''
  ) {
    return origin.replace(/\/+$/, '')
  }
  return LOCAL_DEFAULT_HTTP
}

function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return detectDefaultServerUrl()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

interface StandaloneFileWindowProps {
  botId: string
  filePath: string
  botName?: string
  initialTheme?: 'light' | 'dark'
  nodeId?: string
}

export function StandaloneFileWindow({
  botId,
  filePath,
  botName,
  initialTheme,
  nodeId
}: StandaloneFileWindowProps) {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (initialTheme === 'dark' || initialTheme === 'light') return initialTheme
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
      if (saved === 'dark' || saved === 'light') return saved
    } catch {
      // ignore storage errors
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light'
  })

  const [currentPath, setCurrentPath] = useState(filePath)
  const requestedFile = useMemo(() => ({ path: filePath, seq: 1 }), [filePath])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // ignore storage errors
    }
  }, [theme])

  useEffect(() => {
    const baseName = currentPath.split('/').pop() || currentPath
    document.title = botName ? `${baseName} — ${botName}` : baseName
  }, [currentPath, botName])

  const httpBase = useMemo(() => {
    try {
      return normalizeServerUrl(
        window.localStorage.getItem(SERVER_URL_KEY) ?? ''
      )
    } catch {
      return detectDefaultServerUrl()
    }
  }, [])

  const authToken = useMemo(() => {
    try {
      return (window.localStorage.getItem(AUTH_TOKEN_KEY) ?? '').trim()
    } catch {
      return ''
    }
  }, [])

  const apiFetch = useCallback(
    async (path: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`)
      }
      return fetch(`${httpBase}${path}`, { ...init, headers })
    },
    [httpBase, authToken]
  )

  const {
    fetchFileTree,
    readFile,
    writeFile,
    deleteFile,
    renameFile,
    createDir,
    searchFiles
  } = useFilesApi(apiFetch)

  const isMac =
    (window.flockNative?.platform || navigator.platform || '')
      .toLowerCase()
      .includes('mac')
  const fileName = currentPath.split('/').pop() || currentPath

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-white text-neutral-900 dark:bg-[#09090B] dark:text-neutral-100">
      {/* Minimal frameless draggable titlebar */}
      <header
        className={`flex h-10 shrink-0 select-none items-center justify-between gap-3 border-b border-black/[0.06] bg-[#FAFAFA] pr-3 dark:border-white/[0.07] dark:bg-[#0E0E11] ${
          isMac ? 'pl-[76px]' : 'pl-3'
        }`}
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
          <span className="truncate text-xs font-medium text-neutral-900 dark:text-neutral-100">
            {fileName}
          </span>
          <span
            className="hidden truncate font-mono text-[10.5px] text-neutral-400 sm:inline dark:text-neutral-500"
            title={currentPath}
          >
            {currentPath}
          </span>
          {botName && (
            <span className="shrink-0 rounded bg-black/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-white/[0.08] dark:text-neutral-300">
              {botName}
            </span>
          )}
          {nodeId && (
            <span className="shrink-0 rounded bg-sky-500/12 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-sky-700 dark:text-sky-300">
              {nodeId}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? (
            <Sun className="h-3.5 w-3.5" />
          ) : (
            <Moon className="h-3.5 w-3.5" />
          )}
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-hidden">
        <CodeWorkspace
          botId={botId}
          theme={theme}
          requestedFile={requestedFile}
          onFetchTree={() => fetchFileTree(botId)}
          onReadFile={(path) => readFile(botId, path)}
          onWriteFile={(path, content) => writeFile(botId, path, content)}
          onDeleteFile={(path) => deleteFile(botId, path)}
          onRenameFile={(from, to) => renameFile(botId, from, to)}
          onCreateDir={(path) => createDir(botId, path)}
          onSearchFiles={(q, limit) => searchFiles(botId, q, limit)}
          onFileOpened={(p) => setCurrentPath(p)}
        />
      </div>
    </div>
  )
}
