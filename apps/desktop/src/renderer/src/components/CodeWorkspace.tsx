import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import { oneDark } from '@codemirror/theme-one-dark'
import { javascript } from '@codemirror/lang-javascript'
import { rust } from '@codemirror/lang-rust'
import { json } from '@codemirror/lang-json'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { yaml } from '@codemirror/lang-yaml'
import { sql } from '@codemirror/lang-sql'
import { go } from '@codemirror/lang-go'
import { java } from '@codemirror/lang-java'
import { cpp } from '@codemirror/lang-cpp'
import { xml } from '@codemirror/lang-xml'
import { php } from '@codemirror/lang-php'
import { StreamLanguage } from '@codemirror/language'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRightClose,
  RefreshCw,
  Save,
  Search,
  Table2,
  Trash2,
  WrapText,
  X
} from 'lucide-react'
import type { FileContentResponse, FileTreeNode } from '../types/protocol'
import {
  detectRichPreviewKind,
  FilePreview,
  formatFileSize
} from './FilePreview'

interface CodeWorkspaceProps {
  botId: string
  theme: 'light' | 'dark'
  maximized?: boolean
  requestedFile?: { path: string; seq: number } | null
  onToggleMaximize?: () => void
  onFetchTree: (force?: boolean) => Promise<FileTreeNode[]>
  onReadFile: (path: string) => Promise<FileContentResponse>
  onWriteFile: (path: string, content: string) => Promise<void>
  onDeleteFile: (path: string) => Promise<void>
  onFileOpened?: (path: string) => void
  onClose?: () => void
}

const MONO_FONT =
  '"Geist Mono", "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'

const flockLightEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#FFFFFF',
      color: '#171717',
      fontFamily: MONO_FONT,
      fontSize: '12.5px',
      height: '100%'
    },
    '&.cm-focused': {
      outline: 'none'
    },
    '.cm-scroller': {
      fontFamily: MONO_FONT,
      lineHeight: '1.65',
      paddingTop: '8px',
      paddingBottom: '16px',
      overflow: 'auto'
    },
    '.cm-content': {
      caretColor: '#0A0A0A',
      paddingLeft: '4px',
      paddingRight: '16px'
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#0A0A0A',
      borderLeftWidth: '1.5px'
    },
    '.cm-gutters': {
      backgroundColor: '#FAFAFA',
      color: '#A3A3A3',
      borderRight: '1px solid rgba(0, 0, 0, 0.06)',
      paddingLeft: '4px',
      paddingRight: '4px',
      userSelect: 'none'
    },
    '.cm-lineNumbers .cm-gutterElement': {
      minWidth: '28px',
      padding: '0 8px 0 4px',
      fontSize: '11px'
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(0, 0, 0, 0.028)'
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(0, 0, 0, 0.04)',
      color: '#525252'
    },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection':
      {
        backgroundColor: 'rgba(0, 0, 0, 0.09) !important'
      },
    '.cm-foldGutter .cm-gutterElement': {
      color: '#A3A3A3',
      padding: '0 2px'
    },
    '.cm-matchingBracket': {
      backgroundColor: 'rgba(0, 0, 0, 0.08)',
      outline: '1px solid rgba(0, 0, 0, 0.16)',
      borderRadius: '2px'
    }
  },
  { dark: false }
)

const flockDarkEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#09090B',
      color: '#E5E5E5',
      fontFamily: MONO_FONT,
      fontSize: '12.5px',
      height: '100%'
    },
    '&.cm-focused': {
      outline: 'none'
    },
    '.cm-scroller': {
      fontFamily: MONO_FONT,
      lineHeight: '1.65',
      paddingTop: '8px',
      paddingBottom: '16px',
      overflow: 'auto'
    },
    '.cm-content': {
      caretColor: '#FAFAFA',
      paddingLeft: '4px',
      paddingRight: '16px'
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#FAFAFA',
      borderLeftWidth: '1.5px'
    },
    '.cm-gutters': {
      backgroundColor: '#0F0F12',
      color: '#52525B',
      borderRight: '1px solid rgba(255, 255, 255, 0.06)',
      paddingLeft: '4px',
      paddingRight: '4px',
      userSelect: 'none'
    },
    '.cm-lineNumbers .cm-gutterElement': {
      minWidth: '28px',
      padding: '0 8px 0 4px',
      fontSize: '11px'
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.035)'
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(255, 255, 255, 0.05)',
      color: '#A1A1AA'
    },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection':
      {
        backgroundColor: 'rgba(255, 255, 255, 0.12) !important'
      },
    '.cm-foldGutter .cm-gutterElement': {
      color: '#52525B',
      padding: '0 2px'
    }
  },
  { dark: true }
)

function getLanguageExtension(path: string) {
  const baseName = path.split('/').pop()?.toLowerCase() ?? ''
  if (baseName === 'dockerfile' || baseName.startsWith('dockerfile.')) {
    return [StreamLanguage.define(dockerFile)]
  }
  const ext = baseName.includes('.') ? baseName.split('.').pop() ?? '' : ''
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return [javascript({ typescript: true })]
    case 'tsx':
      return [javascript({ typescript: true, jsx: true })]
    case 'js':
    case 'mjs':
    case 'cjs':
      return [javascript()]
    case 'jsx':
      return [javascript({ jsx: true })]
    case 'rs':
      return [rust()]
    case 'json':
    case 'jsonc':
      return [json()]
    case 'css':
    case 'scss':
      return [css()]
    case 'html':
    case 'htm':
      return [html()]
    case 'xml':
    case 'svg':
      return [xml()]
    case 'md':
    case 'mdx':
      return [markdown()]
    case 'py':
      return [python()]
    case 'yml':
    case 'yaml':
      return [yaml()]
    case 'sql':
      return [sql()]
    case 'go':
      return [go()]
    case 'java':
      return [java()]
    case 'c':
    case 'h':
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp':
      return [cpp()]
    case 'php':
      return [php()]
    case 'toml':
      return [StreamLanguage.define(toml)]
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'env':
      return [StreamLanguage.define(shell)]
    default:
      return []
  }
}

function getLanguageLabel(path: string): string {
  const baseName = path.split('/').pop()?.toLowerCase() ?? ''
  if (baseName === 'dockerfile' || baseName.startsWith('dockerfile.')) {
    return 'Dockerfile'
  }
  const ext = baseName.includes('.') ? baseName.split('.').pop() ?? '' : ''
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'TypeScript'
    case 'tsx':
      return 'TSX'
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'JavaScript'
    case 'jsx':
      return 'JSX'
    case 'rs':
      return 'Rust'
    case 'json':
    case 'jsonc':
      return 'JSON'
    case 'css':
    case 'scss':
      return 'CSS'
    case 'html':
    case 'htm':
      return 'HTML'
    case 'xml':
      return 'XML'
    case 'svg':
      return 'SVG'
    case 'md':
    case 'mdx':
      return 'Markdown'
    case 'py':
      return 'Python'
    case 'toml':
      return 'TOML'
    case 'yml':
    case 'yaml':
      return 'YAML'
    case 'sql':
      return 'SQL'
    case 'go':
      return 'Go'
    case 'java':
      return 'Java'
    case 'c':
    case 'h':
      return 'C'
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp':
      return 'C++'
    case 'php':
      return 'PHP'
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'Shell'
    case 'csv':
      return 'CSV'
    case 'tsv':
      return 'TSV'
    case 'pdf':
      return 'PDF'
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'webp':
    case 'gif':
    case 'ico':
    case 'bmp':
    case 'avif':
      return 'Image'
    default:
      return ext ? ext.toUpperCase() : 'Plain Text'
  }
}

function renderFileIcon(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (
    ['png', 'jpg', 'jpeg', 'webp', 'gif', 'ico', 'bmp', 'avif', 'svg'].includes(
      ext
    )
  ) {
    return <ImageIcon className="h-3.5 w-3.5 shrink-0 opacity-60" />
  }
  if (ext === 'csv' || ext === 'tsv') {
    return <Table2 className="h-3.5 w-3.5 shrink-0 opacity-60" />
  }
  if (ext === 'json' || ext === 'jsonc') {
    return <FileJson className="h-3.5 w-3.5 shrink-0 opacity-60" />
  }
  if (ext === 'md' || ext === 'mdx' || ext === 'txt' || ext === 'pdf') {
    return <FileText className="h-3.5 w-3.5 shrink-0 opacity-60" />
  }
  return <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-60" />
}

function flattenFiles(nodes: FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = []
  for (const n of nodes) {
    if (n.is_dir) {
      if (n.children) out.push(...flattenFiles(n.children))
    } else {
      out.push(n)
    }
  }
  return out
}

const GIT_BADGE_CLASS: Record<string, string> = {
  M: 'text-amber-600 dark:text-amber-400',
  A: 'text-emerald-600 dark:text-emerald-400',
  D: 'text-rose-600 dark:text-rose-400'
}

const LARGE_TEXT_FILE_BYTES = 512_000

export const CodeWorkspace: React.FC<CodeWorkspaceProps> = React.memo(({
  botId,
  theme,
  maximized = false,
  requestedFile,
  onToggleMaximize,
  onFetchTree,
  onReadFile,
  onWriteFile,
  onDeleteFile,
  onFileOpened,
  onClose
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const openSeqRef = useRef(0)
  const [containerWidth, setContainerWidth] = useState(640)
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [loadingTree, setLoadingTree] = useState(false)
  const [loadingFile, setLoadingFile] = useState(false)
  const [treeVisible, setTreeVisible] = useState(true)
  const [treeWidth, setTreeWidth] = useState<number>(() => {
    const raw = window.localStorage.getItem('flock:file_tree_width')
    const num = raw ? Number(raw) : NaN
    return Number.isFinite(num) ? Math.min(340, Math.max(148, num)) : 200
  })
  const [draggingTree, setDraggingTree] = useState(false)
  const [wordWrap, setWordWrap] = useState(true)
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({})
  const [activePath, setActivePath] = useState<string | null>(null)
  const [activeFileKind, setActiveFileKind] = useState<
    'text' | 'image' | 'pdf'
  >('text')
  const [activeMimeType, setActiveMimeType] = useState<string | undefined>(
    undefined
  )
  const [activeSizeBytes, setActiveSizeBytes] = useState(0)
  const [viewMode, setViewMode] = useState<'code' | 'preview'>('code')
  const [content, setContent] = useState('')
  const [savedContent, setSavedContent] = useState('')
  const [fileError, setFileError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)

  const [creatingFile, setCreatingFile] = useState(false)
  const [newFilePath, setNewFilePath] = useState('')

  const [quickOpen, setQuickOpen] = useState(false)
  const [quickQuery, setQuickQuery] = useState('')

  const isCompact = containerWidth < 520

  useEffect(() => {
    if (!draggingTree) return
    const onMove = (e: MouseEvent) => {
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect) return
      const next = Math.min(
        Math.min(360, rect.width * 0.55),
        Math.max(148, e.clientX - rect.left)
      )
      setTreeWidth(Math.round(next))
    }
    const onUp = () => setDraggingTree(false)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [draggingTree])

  useEffect(() => {
    window.localStorage.setItem('flock:file_tree_width', String(treeWidth))
  }, [treeWidth])

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (typeof w === 'number' && w > 0) {
        setContainerWidth(w)
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const isDirty = activePath !== null && content !== savedContent
  const flatFiles = useMemo(() => flattenFiles(tree), [tree])

  const lineCount = useMemo(
    () => (activePath ? content.split('\n').length : 0),
    [activePath, content]
  )

  const filteredQuickFiles = useMemo(() => {
    const q = quickQuery.trim().toLowerCase()
    if (!q) return flatFiles.slice(0, 12)
    return flatFiles
      .filter((f) => f.path.toLowerCase().includes(q))
      .slice(0, 12)
  }, [flatFiles, quickQuery])

  const fetchTreeRef = useRef(onFetchTree)
  fetchTreeRef.current = onFetchTree

  const loadTree = useCallback(async (force = false) => {
    setLoadingTree(true)
    try {
      const nodes = await fetchTreeRef.current(force)
      setTree(nodes)
      setExpandedDirs((prev) => {
        if (Object.keys(prev).length > 0) return prev
        const next: Record<string, boolean> = {}
        for (const n of nodes) {
          if (n.is_dir) next[n.path] = true
        }
        return next
      })
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Failed to load tree')
    } finally {
      setLoadingTree(false)
    }
  }, [])

  useEffect(() => {
    openSeqRef.current += 1
    setLoadingFile(false)
    setActivePath(null)
    setActiveFileKind('text')
    setActiveMimeType(undefined)
    setActiveSizeBytes(0)
    setViewMode('code')
    setContent('')
    setSavedContent('')
    setFileError(null)
    void loadTree()
  }, [botId, loadTree])

  const onReadFileRef = useRef(onReadFile)
  onReadFileRef.current = onReadFile
  const onFileOpenedRef = useRef(onFileOpened)
  onFileOpenedRef.current = onFileOpened
  const lastHandledSeqRef = useRef<number | null>(null)

  const openFile = useCallback(async (path: string) => {
    const seq = ++openSeqRef.current
    setLoadingFile(true)
    setFileError(null)
    setJustSaved(false)
    setQuickOpen(false)
    setQuickQuery('')
    try {
      const res = await onReadFileRef.current(path)
      if (seq !== openSeqRef.current) return
      const kind = res.kind ?? 'text'
      const richKind = detectRichPreviewKind(res.path, kind)
      setActivePath(res.path)
      setActiveFileKind(kind)
      setActiveMimeType(res.mime_type)
      setActiveSizeBytes(res.size_bytes)
      setContent(res.content)
      setSavedContent(res.content)
      // Binary assets (images/PDF) and rich visual assets (SVG/CSV/Markdown) default to Preview
      setViewMode(richKind ? 'preview' : 'code')
      onFileOpenedRef.current?.(res.path)
      if (containerRef.current && containerRef.current.clientWidth < 520) {
        setTreeVisible(false)
      }
    } catch (err) {
      if (seq !== openSeqRef.current) return
      setFileError(
        err instanceof Error ? err.message : 'Unable to open file'
      )
    } finally {
      if (seq === openSeqRef.current) {
        setLoadingFile(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!requestedFile?.path) return
    if (lastHandledSeqRef.current === requestedFile.seq) return
    lastHandledSeqRef.current = requestedFile.seq
    void openFile(requestedFile.path)
  }, [requestedFile, openFile])

  const isBinaryPreview = activeFileKind !== 'text'
  const richPreviewKind = activePath
    ? detectRichPreviewKind(activePath, activeFileKind)
    : null
  const canTogglePreview = !isBinaryPreview && richPreviewKind !== null

  const handleSave = useCallback(async () => {
    if (!activePath || isBinaryPreview || !isDirty || saving) return
    setSaving(true)
    setFileError(null)
    try {
      await onWriteFile(activePath, content)
      setSavedContent(content)
      setActiveSizeBytes(new Blob([content]).size)
      setJustSaved(true)
      void loadTree(true)
      window.setTimeout(() => setJustSaved(false), 1500)
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Failed to save file')
    } finally {
      setSaving(false)
    }
  }, [activePath, content, isBinaryPreview, isDirty, loadTree, onWriteFile, saving])

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault()
    const path = newFilePath.trim().replace(/^\/+/, '')
    if (!path) return
    setFileError(null)
    try {
      await onWriteFile(path, '')
      setCreatingFile(false)
      setNewFilePath('')
      await loadTree(true)
      await openFile(path)
    } catch (err) {
      setFileError(
        err instanceof Error ? err.message : 'Failed to create file'
      )
    }
  }

  const handleDeleteFile = async (e: React.MouseEvent, path: string) => {
    e.stopPropagation()
    setFileError(null)
    try {
      await onDeleteFile(path)
      if (activePath === path) {
        setActivePath(null)
        setContent('')
        setSavedContent('')
      }
      await loadTree(true)
    } catch (err) {
      setFileError(
        err instanceof Error ? err.message : 'Failed to delete file'
      )
    }
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (activePath) {
          e.preventDefault()
          void handleSave()
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        setQuickOpen((v) => !v)
      } else if (e.key === 'Escape' && quickOpen) {
        setQuickOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activePath, handleSave, quickOpen])

  const isLargeTextFile =
    activeFileKind === 'text' && activeSizeBytes > LARGE_TEXT_FILE_BYTES

  const extensions = useMemo(() => {
    const lang =
      activePath && !isLargeTextFile ? getLanguageExtension(activePath) : []
    const surface =
      theme === 'dark' ? flockDarkEditorTheme : flockLightEditorTheme
    return wordWrap
      ? [...lang, surface, EditorView.lineWrapping]
      : [...lang, surface]
  }, [activePath, isLargeTextFile, theme, wordWrap])

  const pathParts = activePath ? activePath.split('/') : []

  const renderNodes = (nodes: FileTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const isExpanded = Boolean(expandedDirs[node.path])
      const isSelected = activePath === node.path
      const badgeColor = node.git_status
        ? GIT_BADGE_CLASS[node.git_status] ?? 'text-neutral-500'
        : ''

      if (node.is_dir) {
        return (
          <div key={node.path}>
            <button
              type="button"
              title={node.path}
              onClick={() =>
                setExpandedDirs((prev) => ({
                  ...prev,
                  [node.path]: !prev[node.path]
                }))
              }
              style={{ paddingLeft: `${depth * 11 + 8}px` }}
              className="flex w-full items-center justify-between gap-1 rounded-md py-1 pr-2 text-left text-[11.5px] text-neutral-600 transition-colors hover:bg-black/[0.04] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {isExpanded ? (
                  <ChevronDown className="h-3 w-3 shrink-0 text-neutral-400 dark:text-neutral-500" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 text-neutral-400 dark:text-neutral-500" />
                )}
                {isExpanded ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-neutral-600 dark:text-neutral-300" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-neutral-400 dark:text-neutral-500" />
                )}
                <span className="truncate">{node.name}</span>
              </span>
              {node.git_status && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500/80" />
              )}
            </button>
            {isExpanded &&
              node.children &&
              renderNodes(node.children, depth + 1)}
          </div>
        )
      }

      return (
        <div
          key={node.path}
          title={node.path}
          onClick={() => void openFile(node.path)}
          style={{ paddingLeft: `${depth * 11 + 22}px` }}
          className={`group flex w-full cursor-pointer items-center justify-between gap-1 rounded-md py-1 pr-1.5 text-left text-[11.5px] transition-colors ${
            isSelected
              ? 'bg-black/[0.06] font-medium text-neutral-950 dark:bg-white/[0.09] dark:text-neutral-50'
              : 'text-neutral-600 hover:bg-black/[0.035] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {renderFileIcon(node.name)}
            <span className={`truncate ${badgeColor}`}>{node.name}</span>
          </span>

          <span className="flex shrink-0 items-center gap-1">
            {isSelected && isDirty && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-neutral-900 dark:bg-neutral-100"
                title="Unsaved changes"
              />
            )}
            {node.git_status && (
              <span
                className={`font-mono text-[10px] font-semibold ${badgeColor}`}
              >
                {node.git_status}
              </span>
            )}
            <button
              type="button"
              onClick={(e) => void handleDeleteFile(e, node.path)}
              className="hidden rounded p-0.5 text-neutral-400 hover:bg-black/[0.06] hover:text-rose-500 group-hover:inline-flex dark:text-neutral-500 dark:hover:bg-white/[0.08] dark:hover:text-rose-400"
              title={`Delete ${node.path}`}
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </span>
        </div>
      )
    })

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full min-w-0 bg-white dark:bg-[#09090B]"
    >
      {/* Compact-mode backdrop when file tree overlays narrow editor */}
      {isCompact && treeVisible && (
        <div
          onClick={() => setTreeVisible(false)}
          className="absolute inset-0 z-10 bg-black/15 backdrop-blur-[1px] dark:bg-black/40"
        />
      )}

      {/* Left collapsible & resizable file tree (overlays cleanly on narrow windows) */}
      {treeVisible && (
        <div
          style={isCompact ? undefined : { width: `${treeWidth}px` }}
          className={`flex shrink-0 flex-col border-r border-black/[0.06] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#0F0F12] ${
            isCompact ? 'absolute inset-y-0 left-0 z-20 w-60 shadow-xl' : ''
          }`}
        >
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-black/[0.06] px-2.5 dark:border-white/[0.08]">
            <span className="text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
              Files
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setQuickOpen(true)}
                className="rounded-md p-1 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="Quick Open file (⌘P)"
              >
                <Search className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setCreatingFile((v) => !v)}
                className="rounded-md p-1 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="New file"
              >
                <FilePlus2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => void loadTree(true)}
                className="rounded-md p-1 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="Refresh file tree"
              >
                <RefreshCw
                  className={`h-3 w-3 ${loadingTree ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
          </div>

          {creatingFile && (
            <form
              onSubmit={(e) => void handleCreateFile(e)}
              className="flex items-center gap-1 border-b border-black/[0.06] bg-white px-2.5 py-1.5 dark:border-white/[0.08] dark:bg-[#09090B]"
            >
              <input
                autoFocus
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                placeholder="src/newFile.ts"
                className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-600"
              />
              <button
                type="button"
                onClick={() => {
                  setCreatingFile(false)
                  setNewFilePath('')
                }}
                className="text-neutral-400 hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-200"
              >
                <X className="h-3 w-3" />
              </button>
            </form>
          )}

          <div className="flex-1 overflow-y-auto px-1.5 py-1.5">
            {tree.length === 0 && loadingTree ? (
              <div className="space-y-1.5 px-2 py-2" aria-busy="true">
                {['w-3/4', 'w-2/3', 'w-4/5', 'w-1/2', 'w-3/5', 'w-2/3'].map(
                  (width, idx) => (
                    <div
                      key={idx}
                      className={`h-3 animate-pulse rounded bg-black/[0.05] dark:bg-white/[0.06] ${width}`}
                    />
                  )
                )}
              </div>
            ) : tree.length === 0 && !loadingTree ? (
              <p className="px-2 py-3 text-[11px] text-neutral-400 dark:text-neutral-600">
                No files in workspace.
              </p>
            ) : (
              renderNodes(tree)
            )}
          </div>
        </div>
      )}

      {/* Draggable File Tree Resize Handle */}
      {treeVisible && !isCompact && (
        <div
          onMouseDown={(e) => {
            e.preventDefault()
            setDraggingTree(true)
          }}
          onDoubleClick={() => setTreeWidth(200)}
          title="Drag to resize file tree · Double-click to reset"
          className={`w-1 shrink-0 cursor-col-resize transition-colors ${
            draggingTree
              ? 'bg-neutral-900/20 dark:bg-white/25'
              : 'bg-transparent hover:bg-black/[0.08] dark:hover:bg-white/[0.12]'
          }`}
        />
      )}

      {/* Right CodeMirror 6 editor */}
      <div className="flex min-w-0 flex-1 flex-col bg-white dark:bg-[#09090B]">
        {/* Editor Header: Tree Toggle + Breadcrumb + Save + Maximize + Close */}
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] bg-white px-2.5 dark:border-white/[0.08] dark:bg-[#0F0F12]">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTreeVisible((v) => !v)}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors ${
                treeVisible
                  ? 'bg-black/[0.05] text-neutral-900 dark:bg-white/[0.08] dark:text-neutral-100'
                  : 'text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200'
              }`}
              title={treeVisible ? 'Hide file tree' : 'Show file tree'}
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>

            {activePath ? (
              <div
                className="flex min-w-0 items-center gap-1 font-mono text-[11.5px]"
                title={activePath}
              >
                {pathParts.length > 1 && (
                  <span className="hidden truncate text-neutral-400 xl:inline dark:text-neutral-500">
                    {pathParts.slice(0, -1).join('/')}
                    <span className="mx-0.5 text-neutral-300 dark:text-neutral-600">
                      /
                    </span>
                  </span>
                )}
                <span className="truncate font-medium text-neutral-900 dark:text-neutral-100">
                  {pathParts[pathParts.length - 1]}
                </span>
                {isDirty && (
                  <span
                    className="ml-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-900 dark:bg-neutral-100"
                    title="Unsaved changes"
                  />
                )}
              </div>
            ) : (
              <span className="truncate text-[11.5px] text-neutral-400 dark:text-neutral-500">
                Select a file or press ⌘P
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {canTogglePreview && (
              <div className="mr-0.5 flex items-center rounded-md border border-black/[0.08] bg-[#FAFAFA] p-0.5 text-[10.5px] dark:border-white/[0.1] dark:bg-[#09090B]">
                <button
                  type="button"
                  onClick={() => setViewMode('code')}
                  className={`flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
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
                  className={`flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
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
            {activePath && !isBinaryPreview && (
              <button
                type="button"
                disabled={!isDirty || saving}
                onClick={() => void handleSave()}
                className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                  justSaved
                    ? 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                    : isDirty
                      ? 'bg-neutral-950 text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white'
                      : 'border border-black/[0.06] bg-[#FAFAFA] text-neutral-400 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-neutral-500'
                }`}
              >
                {justSaved ? (
                  <>
                    <Check className="h-3 w-3" />
                    Saved
                  </>
                ) : (
                  <>
                    <Save className="h-3 w-3" />
                    {saving ? 'Saving…' : 'Save'}
                  </>
                )}
              </button>
            )}
            {onToggleMaximize && (
              <button
                type="button"
                onClick={onToggleMaximize}
                className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title={maximized ? 'Restore split view' : 'Expand code editor'}
              >
                {maximized ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </button>
            )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="Close code editor"
              >
                <PanelRightClose className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {fileError && (
          <div className="border-b border-rose-200/80 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            {fileError}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-hidden">
          {activePath ? (
            richPreviewKind && (isBinaryPreview || viewMode === 'preview') ? (
              <FilePreview
                path={activePath}
                content={content}
                previewKind={richPreviewKind}
                mimeType={activeMimeType}
                sizeBytes={activeSizeBytes}
              />
            ) : (
              <CodeMirror
                value={content}
                height="100%"
                theme={theme === 'dark' ? oneDark : 'none'}
                extensions={extensions}
                onChange={(val) => setContent(val)}
                basicSetup={{
                  lineNumbers: true,
                  highlightActiveLine: true,
                  highlightActiveLineGutter: true,
                  bracketMatching: true,
                  autocompletion: true,
                  foldGutter: true
                }}
                className="h-full"
              />
            )
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2.5 bg-white px-6 text-center dark:bg-[#09090B]">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-black/[0.07] bg-[#FAFAFA] text-neutral-400 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-500">
                <FileCode2 className="h-4 w-4" />
              </div>
              <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                No file open
              </p>
              <p className="max-w-xs text-[11px] text-neutral-400 dark:text-neutral-500">
                Select a file from the workspace tree or press{' '}
                <kbd className="rounded border border-black/[0.08] bg-[#FAFAFA] px-1 py-0.5 font-mono text-[10px] text-neutral-600 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-300">
                  ⌘P
                </kbd>{' '}
                to quick-open.
              </p>
            </div>
          )}
        </div>

        {/* Subtle Editor Status Footer */}
        {activePath && (
          <div className="flex h-6 shrink-0 items-center justify-between border-t border-black/[0.06] bg-[#FAFAFA] px-3 font-mono text-[10px] text-neutral-400 dark:border-white/[0.06] dark:bg-[#0F0F12] dark:text-neutral-500">
            <div className="flex items-center gap-2.5">
              <span>{getLanguageLabel(activePath)}</span>
              {isBinaryPreview ? (
                <span>{formatFileSize(activeSizeBytes)}</span>
              ) : (
                <span>{lineCount} lines</span>
              )}
              {isLargeTextFile && (
                <span className="text-amber-600 dark:text-amber-400">
                  Large file · plain text
                </span>
              )}
              {loadingFile && (
                <span className="text-neutral-500">Loading…</span>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              {!isBinaryPreview && viewMode === 'code' && (
                <button
                  type="button"
                  onClick={() => setWordWrap((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded px-1 py-0.25 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200 ${
                    wordWrap ? 'text-neutral-700 dark:text-neutral-300' : ''
                  }`}
                  title="Toggle soft line wrapping"
                >
                  <WrapText className="h-2.5 w-2.5" />
                  {wordWrap ? 'Wrap' : 'No wrap'}
                </button>
              )}
              {isBinaryPreview ? (
                <span>Read-only preview</span>
              ) : (
                <>
                  <span>UTF-8</span>
                  {isDirty ? (
                    <span className="text-neutral-700 dark:text-neutral-300">
                      Unsaved · ⌘S
                    </span>
                  ) : (
                    <span>Saved</span>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ⌘P Quick Open fuzzy search palette */}
      {quickOpen && (
        <div
          onClick={() => setQuickOpen(false)}
          className="absolute inset-0 z-30 flex items-start justify-center bg-black/20 pt-14 backdrop-blur-xs dark:bg-black/55"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md overflow-hidden rounded-xl border border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.1] dark:bg-[#141417]"
          >
            <div className="flex items-center gap-2 border-b border-black/[0.06] px-3 py-2.5 dark:border-white/[0.08]">
              <Search className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500" />
              <input
                autoFocus
                value={quickQuery}
                onChange={(e) => setQuickQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filteredQuickFiles.length > 0) {
                    e.preventDefault()
                    void openFile(filteredQuickFiles[0].path)
                  }
                }}
                placeholder="Jump to file in Bot workspace…"
                className="flex-1 bg-transparent text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
              />
              <span className="rounded border border-black/[0.06] bg-[#FAFAFA] px-1.5 py-0.5 font-mono text-[10px] text-neutral-400 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-neutral-500">
                ESC
              </span>
            </div>

            <div className="max-h-64 overflow-y-auto p-1">
              {filteredQuickFiles.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-neutral-400 dark:text-neutral-500">
                  No matching files
                </p>
              ) : (
                filteredQuickFiles.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => void openFile(f.path)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-700 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-white/[0.07] dark:hover:text-neutral-50"
                  >
                    <span className="truncate font-mono text-[11.5px]">
                      {f.path}
                    </span>
                    {f.git_status && (
                      <span
                        className={`ml-2 font-mono text-[10px] font-semibold ${
                          GIT_BADGE_CLASS[f.git_status] ?? ''
                        }`}
                      >
                        {f.git_status}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
})
