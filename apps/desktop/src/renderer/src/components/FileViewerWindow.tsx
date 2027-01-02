import React, { useCallback, useEffect, useMemo, useState } from 'react'
import CodeMirror, { EditorView, type Extension } from '@uiw/react-codemirror'
import { oneDark } from '@codemirror/theme-one-dark'
import {
  Check,
  Code2,
  Copy,
  Eye,
  FileCode2,
  FileText,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  RefreshCw,
  Sun,
  Table2,
  WrapText
} from 'lucide-react'
import type { FileContentResponse } from '../types/protocol'
import {
  detectRichPreviewKind,
  FilePreview,
  formatFileSize
} from './FilePreview'
import {
  flockDarkEditorTheme,
  flockLightEditorTheme
} from './code-workspace/editorTheme'
import {
  getLanguageLabel,
  loadLanguageExtension
} from './code-workspace/langLoader'
import { isGeneratingFileError, subscribeFileSaved } from '../utils/fileSync'
const SERVER_URL_KEY = 'flock:server_url'
const AUTH_TOKEN_KEY = 'flock:auth_token'
const THEME_STORAGE_KEY = 'flock:theme'
const LARGE_TEXT_FILE_BYTES = 512_000
const LOCAL_DEFAULT_HTTP = 'http://127.0.0.1:17420'

function resolveServerBaseUrl(rawSaved: string): string {
  const trimmed = rawSaved.trim().replace(/\/+$/, '')
  if (trimmed) {
    return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  }
  const { protocol, hostname, port, origin, pathname } = window.location
  if (
    (protocol === 'http:' || protocol === 'https:') &&
    port !== '5173' &&
    port !== '5174' &&
    hostname !== ''
  ) {
    const originBase = origin.replace(/\/+$/, '')
    const cleanPath = pathname.trim().replace(/\/+$/, '')
    const dir = /\.html?$/i.test(cleanPath)
      ? cleanPath.replace(/\/[^/]+$/, '')
      : cleanPath
    return dir && dir !== '/' ? `${originBase}${dir.startsWith('/') ? dir : `/${dir}`}` : originBase
  }
  return LOCAL_DEFAULT_HTTP
}

interface ViewerParams {
  botId: string
  path: string
  mode?: 'preview' | 'code'
  theme?: 'light' | 'dark'
}

function parseViewerHash(): ViewerParams {
  const hash = window.location.hash || ''
  const queryIdx = hash.indexOf('?')
  if (queryIdx === -1) return { botId: '', path: '' }
  const params = new URLSearchParams(hash.slice(queryIdx + 1))
  const modeRaw = params.get('mode')
  const themeRaw = params.get('theme')
  return {
    botId: params.get('botId')?.trim() || '',
    path: params.get('path')?.trim() || '',
    mode: modeRaw === 'code' || modeRaw === 'preview' ? modeRaw : undefined,
    theme: themeRaw === 'dark' || themeRaw === 'light' ? themeRaw : undefined
  }
}

export const FileViewerWindow: React.FC = () => {
  const [{ botId, path, mode: initialMode, theme: initialTheme }] = useState(
    () => parseViewerHash()
  )
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (initialTheme) return initialTheme
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'dark' || saved === 'light') return saved
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light'
  })
  const [file, setFile] = useState<FileContentResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'code' | 'preview'>(
    initialMode ?? 'preview'
  )
  const [wordWrap, setWordWrap] = useState(true)
  const [copiedPath, setCopiedPath] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [langExtensions, setLangExtensions] = useState<Extension[]>([])

  const isMacDesktop =
    typeof window !== 'undefined' && window.flockNative?.platform === 'darwin'

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
  }, [theme])

  const fileName = useMemo(() => {
    const target = file?.path || path
    return target.split('/').pop() || target || 'File Preview'
  }, [file?.path, path])

  const parentDir = useMemo(() => {
    const target = file?.path || path
    const idx = target.lastIndexOf('/')
    return idx > 0 ? target.slice(0, idx) : ''
  }, [file?.path, path])

  useEffect(() => {
    document.title = `${fileName} — Flock`
  }, [fileName])

  // Track fullscreen state (both Electron native fullscreen and Web Fullscreen API)
  useEffect(() => {
    const offNative = window.flockNative?.onWindowFullscreen?.((fs) => {
      setIsFullscreen(fs)
    })
    const onWebFs = () => {
      setIsFullscreen(Boolean(document.fullscreenElement))
    }
    document.addEventListener('fullscreenchange', onWebFs)
    return () => {
      offNative?.()
      document.removeEventListener('fullscreenchange', onWebFs)
    }
  }, [])

  const loadFile = useCallback(async () => {
    if (!botId || !path) {
      setError('Missing botId or file path.')
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const savedUrl = window.localStorage.getItem(SERVER_URL_KEY) || ''
      const baseUrl = resolveServerBaseUrl(savedUrl)
      const token = (window.localStorage.getItem(AUTH_TOKEN_KEY) || '').trim()
      const headers: Record<string, string> = {}
      if (token) headers.Authorization = `Bearer ${token}`

      const res = await fetch(
        `${baseUrl}/api/bots/${encodeURIComponent(botId)}/files/content?path=${encodeURIComponent(path)}`,
        { headers }
      )
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      const data = (await res.json()) as FileContentResponse
      setFile(data)
      const kind = data.kind ?? 'text'
      const richKind = detectRichPreviewKind(data.path, kind)
      if (!initialMode) {
        setViewMode(richKind ? 'preview' : 'code')
      } else if (!richKind && kind === 'text') {
        setViewMode('code')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load file')
    } finally {
      setLoading(false)
    }
  }, [botId, path, initialMode])

  useEffect(() => {
    void loadFile()
  }, [loadFile])

  // Keep popped-out viewer live in sync when the same file is saved in the main window.
  useEffect(() => {
    if (!botId || !path) return
    return subscribeFileSaved(botId, path, () => {
      void loadFile()
    })
  }, [botId, path, loadFile])

  // Gently poll when a newly dispatched file has not landed on disk yet (max 20 tries = ~60s).
  useEffect(() => {
    if (loading || file || !isGeneratingFileError(error)) return
    let attempts = 0
    const timer = window.setInterval(() => {
      attempts += 1
      if (attempts > 20) {
        window.clearInterval(timer)
        return
      }
      void loadFile()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [loading, file, error, loadFile])

  const fileKind = file?.kind ?? 'text'
  const isBinaryPreview = fileKind !== 'text'
  const richPreviewKind = file
    ? detectRichPreviewKind(file.path, fileKind)
    : null
  const canTogglePreview = !isBinaryPreview && richPreviewKind !== null
  const isLargeTextFile =
    fileKind === 'text' && (file?.size_bytes ?? 0) > LARGE_TEXT_FILE_BYTES

  useEffect(() => {
    if (!file || isLargeTextFile || fileKind !== 'text') {
      setLangExtensions([])
      return
    }
    let cancelled = false
    void loadLanguageExtension(file.path).then((exts) => {
      if (!cancelled) setLangExtensions(exts)
    })
    return () => {
      cancelled = true
    }
  }, [file, isLargeTextFile, fileKind])

  const extensions = useMemo(() => {
    const surface =
      theme === 'dark' ? flockDarkEditorTheme : flockLightEditorTheme
    return wordWrap
      ? [...langExtensions, surface, EditorView.lineWrapping]
      : [...langExtensions, surface]
  }, [langExtensions, theme, wordWrap])

  const lineCount = useMemo(
    () => (file && fileKind === 'text' ? file.content.split('\n').length : 0),
    [file, fileKind]
  )

  const handleToggleFullscreen = useCallback(async () => {
    if (window.flockNative?.toggleWindowFullscreen) {
      const next = await window.flockNative.toggleWindowFullscreen()
      setIsFullscreen(next)
      return
    }
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen()
      } else {
        await document.exitFullscreen()
      }
    } catch {
      // ignore browser fullscreen rejection
    }
  }, [])

  const handleCopyPath = useCallback(() => {
    const target = file?.path || path
    if (!target) return
    void navigator.clipboard?.writeText(target)
    setCopiedPath(true)
    window.setTimeout(() => setCopiedPath(false), 1400)
  }, [file?.path, path])

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-white text-neutral-900 dark:bg-[#09090B] dark:text-neutral-100">
      {/* Top titlebar — respects macOS traffic lights when windowed */}
      <header
        className={`titlebar-drag flex h-11 shrink-0 items-center justify-between gap-3 border-b border-black/[0.06] bg-white pr-3 dark:border-white/[0.08] dark:bg-[#0F0F12] ${
          isMacDesktop && !isFullscreen ? 'pl-[76px]' : 'pl-3.5'
        }`}
      >
        <div className="titlebar-no-drag flex min-w-0 items-center gap-1.5 font-mono text-[12px]">
          {richPreviewKind ? (
            <FileText className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
          ) : (
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
          )}
          {parentDir && (
            <span className="hidden truncate text-neutral-400 sm:inline dark:text-neutral-500">
              {parentDir}
              <span className="mx-0.5 text-neutral-300 dark:text-neutral-600">
                /
              </span>
            </span>
          )}
          <span
            className="truncate font-medium text-neutral-900 dark:text-neutral-100"
            title={file?.path || path}
          >
            {fileName}
          </span>
          <button
            type="button"
            onClick={handleCopyPath}
            className="ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.08] dark:hover:text-neutral-200"
            title={copiedPath ? 'Copied path' : `Copy path: ${file?.path || path}`}
          >
            {copiedPath ? (
              <Check className="h-3.5 w-3.5 text-emerald-500" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        <div className="titlebar-no-drag flex shrink-0 items-center gap-1.5">
          {canTogglePreview && (
            <div className="flex items-center rounded-md border border-black/[0.08] bg-[#FAFAFA] p-0.5 text-[11px] dark:border-white/[0.1] dark:bg-[#09090B]">
              <button
                type="button"
                onClick={() => setViewMode('code')}
                className={`flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                  viewMode === 'code'
                    ? 'bg-white font-medium text-neutral-950 shadow-2xs dark:bg-white/[0.1] dark:text-neutral-50'
                    : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                }`}
              >
                <Code2 className="h-3 w-3" />
                Code
              </button>
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={`flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                  viewMode === 'preview'
                    ? 'bg-white font-medium text-neutral-950 shadow-2xs dark:bg-white/[0.1] dark:text-neutral-50'
                    : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                }`}
              >
                {richPreviewKind === 'csv' ? (
                  <Table2 className="h-3 w-3" />
                ) : (
                  <Eye className="h-3 w-3" />
                )}
                {richPreviewKind === 'csv' ? 'Table' : 'Preview'}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void loadFile()}
            className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.07] dark:hover:text-neutral-100"
            title="Reload file"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.07] dark:hover:text-neutral-100"
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            className="flex h-7 items-center gap-1 rounded-md border border-black/[0.08] bg-[#FAFAFA] px-2 text-[11px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-neutral-200 dark:hover:bg-white/[0.09]"
            title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Exit Fullscreen</span>
              </>
            ) : (
              <>
                <Maximize2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Fullscreen</span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="min-h-0 flex-1 overflow-hidden">
        {loading && !file ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-neutral-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading {fileName}…
          </div>
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm font-medium text-neutral-800 dark:text-neutral-200">
              Unable to load file
            </p>
            <p className="max-w-md break-all font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
              {path}
            </p>
            <p className="max-w-md text-xs text-rose-600 dark:text-rose-300">
              {error}
            </p>
            <button
              type="button"
              onClick={() => void loadFile()}
              className="inline-flex items-center gap-1.5 rounded-md border border-black/[0.08] bg-[#FAFAFA] px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-200 dark:hover:bg-white/[0.08]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        ) : file ? (
          richPreviewKind && (isBinaryPreview || viewMode === 'preview') ? (
            <FilePreview
              path={file.path}
              content={file.content}
              previewKind={richPreviewKind}
              mimeType={file.mime_type}
              sizeBytes={file.size_bytes}
            />
          ) : (
            <CodeMirror
              value={file.content}
              height="100%"
              editable={false}
              readOnly
              theme={theme === 'dark' ? oneDark : 'none'}
              extensions={extensions}
              basicSetup={{
                lineNumbers: true,
                highlightActiveLine: false,
                highlightActiveLineGutter: false,
                bracketMatching: true,
                foldGutter: true
              }}
              className="h-full"
            />
          )
        ) : null}
      </main>

      {/* Subtle status footer */}
      {file && (
        <footer className="flex h-6 shrink-0 items-center justify-between border-t border-black/[0.06] bg-[#FAFAFA] px-3 font-mono text-[10px] text-neutral-400 dark:border-white/[0.06] dark:bg-[#0F0F12] dark:text-neutral-500">
          <div className="flex items-center gap-2.5">
            <span>{getLanguageLabel(file.path)}</span>
            {isBinaryPreview ? (
              <span>{formatFileSize(file.size_bytes)}</span>
            ) : (
              <span>
                {lineCount} lines · {formatFileSize(file.size_bytes)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            {!isBinaryPreview && viewMode === 'code' && (
              <button
                type="button"
                onClick={() => setWordWrap((v) => !v)}
                className={`inline-flex items-center gap-1 rounded px-1 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200 ${
                  wordWrap ? 'text-neutral-700 dark:text-neutral-300' : ''
                }`}
              >
                <WrapText className="h-2.5 w-2.5" />
                {wordWrap ? 'Wrap' : 'No wrap'}
              </button>
            )}
            <span>Standalone view</span>
          </div>
        </footer>
      )}
    </div>
  )
}
