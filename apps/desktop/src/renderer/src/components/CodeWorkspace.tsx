import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CodeMirror, { EditorView, type Extension } from '@uiw/react-codemirror'
import { oneDark } from '@codemirror/theme-one-dark'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRightClose,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Table2,
  Trash2,
  WrapText,
  X
} from 'lucide-react'
import type {
  FileContentResponse,
  FileSearchHit,
  FileTreeNode
} from '../types/protocol'
import {
  detectRichPreviewKind,
  FilePreview,
  formatFileSize
} from './FilePreview'
import {
  filterFileTree,
  flattenFiles,
  flockDarkEditorTheme,
  flockLightEditorTheme,
  getAncestorDirs
} from './code-workspace/editorTheme'
import {
  getLanguageLabel,
  loadLanguageExtension
} from './code-workspace/langLoader'
import { isGeneratingFileError, notifyFileSaved } from '../utils/fileSync'

interface CodeWorkspaceProps {
  botId: string
  theme: 'light' | 'dark'
  maximized?: boolean
  requestedFile?: { path: string; seq: number } | null
  requestedSidebarMode?: { mode: 'files' | 'search'; seq: number } | null
  requestedQuickOpenSeq?: number
  hideInternalTabs?: boolean
  onDirtyPathsChange?: (paths: string[]) => void
  onToggleMaximize?: () => void
  onFetchTree: (force?: boolean) => Promise<FileTreeNode[]>
  onReadFile: (path: string) => Promise<FileContentResponse>
  onWriteFile: (path: string, content: string) => Promise<void>
  onDeleteFile: (path: string) => Promise<void>
  onRenameFile?: (from: string, to: string) => Promise<void>
  onCreateDir?: (path: string) => Promise<void>
  onSearchFiles?: (query: string, limit?: number) => Promise<FileSearchHit[]>
  onFileOpened?: (path: string) => void
  onClose?: () => void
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

interface OpenTabDraft {
  content: string
  savedContent: string
  kind: 'text' | 'image' | 'pdf'
  mimeType?: string
  sizeBytes: number
  viewMode: 'code' | 'preview'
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
  requestedSidebarMode,
  requestedQuickOpenSeq,
  hideInternalTabs = false,
  onDirtyPathsChange,
  onToggleMaximize,
  onFetchTree,
  onReadFile,
  onWriteFile,
  onDeleteFile,
  onRenameFile,
  onCreateDir,
  onSearchFiles,
  onFileOpened,
  onClose
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const openSeqRef = useRef(0)
  const editorViewRef = useRef<EditorView | null>(null)
  const pendingJumpLineRef = useRef<number | null>(null)
  const [containerWidth, setContainerWidth] = useState(640)
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [loadingTree, setLoadingTree] = useState(false)
  const [loadingFile, setLoadingFile] = useState(false)
  const [treeVisible, setTreeVisible] = useState(false)
  const [treeWidth, setTreeWidth] = useState<number>(() => {
    const raw = window.localStorage.getItem('flock:file_tree_width')
    const num = raw ? Number(raw) : NaN
    return Number.isFinite(num) ? Math.min(340, Math.max(148, num)) : 200
  })
  const [draggingTree, setDraggingTree] = useState(false)
  const [wordWrap, setWordWrap] = useState(true)
  const [autoSave, setAutoSave] = useState<boolean>(() => {
    const raw = window.localStorage.getItem('flock:editor_auto_save')
    return raw === null ? true : raw === '1'
  })
  useEffect(() => {
    window.localStorage.setItem('flock:editor_auto_save', autoSave ? '1' : '0')
  }, [autoSave])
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
  const [failedFilePath, setFailedFilePath] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)

  const [creatingFile, setCreatingFile] = useState(false)
  const [newFilePath, setNewFilePath] = useState('')
  const [creatingDir, setCreatingDir] = useState(false)
  const [newDirPath, setNewDirPath] = useState('')
  const [renamingPath, setRenamingPath] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')

  const [sidebarMode, setSidebarMode] = useState<'files' | 'search'>('files')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<FileSearchHit[]>([])
  const [searching, setSearching] = useState(false)

  const [quickOpen, setQuickOpen] = useState(false)
  const [quickQuery, setQuickQuery] = useState('')
  const [quickIndex, setQuickIndex] = useState(0)

  const [openTabs, setOpenTabs] = useState<string[]>([])
  const fileDraftsRef = useRef<Map<string, OpenTabDraft>>(new Map())
  const [dirtyPaths, setDirtyPaths] = useState<Set<string>>(() => new Set())
  const [confirmCloseTabPath, setConfirmCloseTabPath] = useState<string | null>(
    null
  )
  const [treeQuery, setTreeQuery] = useState('')
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null)
  const [copiedPath, setCopiedPath] = useState(false)
  const [langExtensions, setLangExtensions] = useState<Extension[]>([])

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
  const displayedTree = useMemo(
    () => (treeQuery.trim() ? filterFileTree(tree, treeQuery) : tree),
    [tree, treeQuery]
  )

  const lineCount = useMemo(
    () => (activePath ? content.split('\n').length : 0),
    [activePath, content]
  )

  const filteredQuickFiles = useMemo(() => {
    const q = quickQuery.trim().toLowerCase()
    if (!q) return flatFiles.slice(0, 14)
    return flatFiles
      .filter((f) => f.path.toLowerCase().includes(q))
      .slice(0, 14)
  }, [flatFiles, quickQuery])

  useEffect(() => {
    setQuickIndex(0)
  }, [quickQuery, quickOpen])

  useEffect(() => {
    if (!activePath) return
    const existing = fileDraftsRef.current.get(activePath)
    fileDraftsRef.current.set(activePath, {
      content,
      savedContent,
      kind: activeFileKind,
      mimeType: activeMimeType,
      sizeBytes: activeSizeBytes,
      viewMode
    })
    const wasDirty = existing ? existing.content !== existing.savedContent : false
    const nowDirty = content !== savedContent
    if (wasDirty !== nowDirty) {
      setDirtyPaths((prev) => {
        const next = new Set(prev)
        if (nowDirty) next.add(activePath)
        else next.delete(activePath)
        return next
      })
    }
  }, [activePath, content, savedContent, activeFileKind, activeMimeType, activeSizeBytes, viewMode])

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

  const onReadFileRef = useRef(onReadFile)
  onReadFileRef.current = onReadFile
  const onFileOpenedRef = useRef(onFileOpened)
  onFileOpenedRef.current = onFileOpened
  const lastHandledSeqRef = useRef<number | null>(null)

  useEffect(() => {
    openSeqRef.current += 1
    lastHandledSeqRef.current = null
    setLoadingFile(false)
    setActivePath(null)
    setActiveFileKind('text')
    setActiveMimeType(undefined)
    setActiveSizeBytes(0)
    setViewMode('code')
    setContent('')
    setSavedContent('')
    setFileError(null)
    setOpenTabs([])
    fileDraftsRef.current.clear()
    setDirtyPaths(new Set())
    setTreeQuery('')
    setConfirmDeletePath(null)
    void loadTree()
  }, [botId, loadTree])

  const expandAncestors = useCallback((path: string) => {
    const ancestors = getAncestorDirs(path)
    if (ancestors.length === 0) return
    setExpandedDirs((prev) => {
      let changed = false
      const next = { ...prev }
      for (const dir of ancestors) {
        if (!next[dir]) {
          next[dir] = true
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])

  const openFile = useCallback(async (path: string, forceReload = false) => {
    setFileError(null)
    setFailedFilePath(null)
    setJustSaved(false)
    setQuickOpen(false)
    setQuickQuery('')
    setConfirmDeletePath(null)
    expandAncestors(path)
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]))

    if (!forceReload) {
      const cached = fileDraftsRef.current.get(path)
      if (cached) {
        openSeqRef.current += 1
        setLoadingFile(false)
        setActivePath(path)
        setActiveFileKind(cached.kind)
        setActiveMimeType(cached.mimeType)
        setActiveSizeBytes(cached.sizeBytes)
        setContent(cached.content)
        setSavedContent(cached.savedContent)
        setViewMode(cached.viewMode)
        onFileOpenedRef.current?.(path)
        if (containerRef.current && containerRef.current.clientWidth < 520) {
          setTreeVisible(false)
        }
        return
      }
    }

    const seq = ++openSeqRef.current
    setLoadingFile(true)
    try {
      const res = await onReadFileRef.current(path)
      if (seq !== openSeqRef.current) return
      const kind = res.kind ?? 'text'
      const richKind = detectRichPreviewKind(res.path, kind)
      const nextViewMode: 'code' | 'preview' = richKind ? 'preview' : 'code'
      fileDraftsRef.current.set(res.path, {
        content: res.content,
        savedContent: res.content,
        kind,
        mimeType: res.mime_type,
        sizeBytes: res.size_bytes,
        viewMode: nextViewMode
      })
      setActivePath(res.path)
      setActiveFileKind(kind)
      setActiveMimeType(res.mime_type)
      setActiveSizeBytes(res.size_bytes)
      setContent(res.content)
      setSavedContent(res.content)
      // Binary assets (images/PDF) and rich visual assets (SVG/CSV/Markdown) default to Preview
      setViewMode(nextViewMode)
      onFileOpenedRef.current?.(res.path)
      if (containerRef.current && containerRef.current.clientWidth < 520) {
        setTreeVisible(false)
      }
    } catch (err) {
      if (seq !== openSeqRef.current) return
      setFailedFilePath(path)
      setFileError(
        err instanceof Error ? err.message : 'Unable to open file'
      )
    } finally {
      if (seq === openSeqRef.current) {
        setLoadingFile(false)
      }
    }
  }, [expandAncestors])

  const closeTab = useCallback((path: string, force = false) => {
    if (!force && dirtyPaths.has(path) && confirmCloseTabPath !== path) {
      setConfirmCloseTabPath(path)
      return
    }
    setConfirmCloseTabPath(null)
    fileDraftsRef.current.delete(path)
    setDirtyPaths((prev) => {
      if (!prev.has(path)) return prev
      const next = new Set(prev)
      next.delete(path)
      return next
    })
    setOpenTabs((prev) => {
      const idx = prev.indexOf(path)
      if (idx === -1) return prev
      const next = prev.filter((p) => p !== path)
      if (activePath === path) {
        const fallback = next[Math.min(idx, next.length - 1)] ?? null
        if (fallback) {
          void openFile(fallback)
        } else {
          setActivePath(null)
          setContent('')
          setSavedContent('')
          setActiveFileKind('text')
          setActiveMimeType(undefined)
          setActiveSizeBytes(0)
        }
      }
      return next
    })
  }, [activePath, confirmCloseTabPath, dirtyPaths, openFile])

  const handleCopyPath = useCallback(() => {
    if (!activePath) return
    void navigator.clipboard?.writeText(activePath)
    setCopiedPath(true)
    window.setTimeout(() => setCopiedPath(false), 1400)
  }, [activePath])

  useEffect(() => {
    if (!requestedFile?.path) return
    if (lastHandledSeqRef.current === requestedFile.seq) return
    lastHandledSeqRef.current = requestedFile.seq
    void openFile(requestedFile.path)
  }, [requestedFile, openFile])

  const lastHandledModeSeqRef = useRef<number | null>(null)
  useEffect(() => {
    if (!requestedSidebarMode) return
    if (lastHandledModeSeqRef.current === requestedSidebarMode.seq) return
    lastHandledModeSeqRef.current = requestedSidebarMode.seq
    setTreeVisible(true)
    setSidebarMode(requestedSidebarMode.mode)
  }, [requestedSidebarMode])

  const lastHandledQuickSeqRef = useRef<number>(0)
  useEffect(() => {
    if (!requestedQuickOpenSeq || requestedQuickOpenSeq === lastHandledQuickSeqRef.current) return
    lastHandledQuickSeqRef.current = requestedQuickOpenSeq
    setQuickOpen(true)
  }, [requestedQuickOpenSeq])

  useEffect(() => {
    onDirtyPathsChange?.(Array.from(dirtyPaths))
  }, [dirtyPaths, onDirtyPathsChange])

  const isBinaryPreview = activeFileKind !== 'text'
  const richPreviewKind = activePath
    ? detectRichPreviewKind(activePath, activeFileKind)
    : null
  const canTogglePreview = !isBinaryPreview && richPreviewKind !== null

  const handleSave = useCallback(async () => {
    if (!activePath || isBinaryPreview || !isDirty || saving) return
    const targetPath = activePath
    const snapshot = content
    setSaving(true)
    setFileError(null)
    try {
      await onWriteFile(targetPath, snapshot)
      const nextSize = new Blob([snapshot]).size
      const prevDraft = fileDraftsRef.current.get(targetPath)
      const latestContent = prevDraft?.content ?? snapshot
      const stillMatches = latestContent === snapshot
      fileDraftsRef.current.set(targetPath, {
        content: latestContent,
        savedContent: snapshot,
        kind: prevDraft?.kind ?? activeFileKind,
        mimeType: prevDraft?.mimeType ?? activeMimeType,
        sizeBytes: stillMatches ? nextSize : (prevDraft?.sizeBytes ?? nextSize),
        viewMode: prevDraft?.viewMode ?? viewMode
      })
      if (targetPath === activePath) {
        setSavedContent(snapshot)
        if (stillMatches) {
          setActiveSizeBytes(nextSize)
        }
      }
      if (stillMatches) {
        setDirtyPaths((prev) => {
          if (!prev.has(targetPath)) return prev
          const next = new Set(prev)
          next.delete(targetPath)
          return next
        })
      }
      setJustSaved(true)
      notifyFileSaved(botId, targetPath)
      void loadTree(true)
      window.setTimeout(() => setJustSaved(false), 1500)
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Failed to save file')
    } finally {
      setSaving(false)
    }
  }, [activeFileKind, activeMimeType, activePath, botId, content, isBinaryPreview, isDirty, loadTree, onWriteFile, saving, viewMode])

  useEffect(() => {
    if (!autoSave || !activePath || isBinaryPreview || !isDirty || saving || loadingFile) {
      return
    }
    const timer = window.setTimeout(() => {
      void handleSave()
    }, 800)
    return () => window.clearTimeout(timer)
  }, [autoSave, activePath, content, isBinaryPreview, isDirty, saving, loadingFile, handleSave])

  // Auto-retry missing/generating files (e.g. clicked while a worker Bot is still writing `.flock/*.html`).
  useEffect(() => {
    if (activePath || loadingFile || !failedFilePath || !isGeneratingFileError(fileError)) {
      return
    }
    let attempts = 0
    const timer = window.setInterval(() => {
      attempts += 1
      if (attempts > 20) {
        window.clearInterval(timer)
        return
      }
      void openFile(failedFilePath, true)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [activePath, failedFilePath, fileError, loadingFile, openFile])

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
      await openFile(path, true)
    } catch (err) {
      setFileError(
        err instanceof Error ? err.message : 'Failed to create file'
      )
    }
  }

  const handleDeleteFile = async (e: React.MouseEvent, path: string) => {
    e.stopPropagation()
    if (confirmDeletePath !== path) {
      setConfirmDeletePath(path)
      return
    }
    setConfirmDeletePath(null)
    setFileError(null)
    try {
      await onDeleteFile(path)
      closeTab(path, true)
      await loadTree(true)
    } catch (err) {
      setFileError(
        err instanceof Error ? err.message : 'Failed to delete file'
      )
    }
  }

  const handleCreateDir = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!onCreateDir) return
    const path = newDirPath.trim().replace(/^\/+/, '').replace(/\/+$/, '')
    if (!path) return
    setFileError(null)
    try {
      await onCreateDir(path)
      setCreatingDir(false)
      setNewDirPath('')
      expandAncestors(`${path}/_`)
      setExpandedDirs((prev) => ({ ...prev, [path]: true }))
      await loadTree(true)
    } catch (err) {
      setFileError(
        err instanceof Error ? err.message : 'Failed to create folder'
      )
    }
  }

  const handleRenameSubmit = async (e: React.FormEvent, fromPath: string) => {
    e.preventDefault()
    if (!onRenameFile) {
      setRenamingPath(null)
      return
    }
    const toPath = renameValue.trim().replace(/^\/+/, '')
    if (!toPath || toPath === fromPath) {
      setRenamingPath(null)
      return
    }
    setFileError(null)
    try {
      await onRenameFile(fromPath, toPath)
      const draft = fileDraftsRef.current.get(fromPath)
      if (draft) {
        fileDraftsRef.current.delete(fromPath)
        fileDraftsRef.current.set(toPath, draft)
      }
      setOpenTabs((prev) => prev.map((p) => (p === fromPath ? toPath : p)))
      setDirtyPaths((prev) => {
        if (!prev.has(fromPath)) return prev
        const next = new Set(prev)
        next.delete(fromPath)
        next.add(toPath)
        return next
      })
      if (activePath === fromPath) setActivePath(toPath)
      setRenamingPath(null)
      expandAncestors(toPath)
      await loadTree(true)
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Failed to rename')
    }
  }

  const jumpToLine = useCallback((lineNo: number) => {
    const view = editorViewRef.current
    if (!view || lineNo < 1) return false
    const clamped = Math.min(lineNo, view.state.doc.lines)
    const line = view.state.doc.line(clamped)
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: 'center' })
    })
    view.focus()
    return true
  }, [])

  const openSearchHit = useCallback(
    async (hit: FileSearchHit) => {
      pendingJumpLineRef.current = hit.line
      await openFile(hit.path)
      setViewMode('code')
      window.requestAnimationFrame(() => {
        if (pendingJumpLineRef.current !== null && jumpToLine(pendingJumpLineRef.current)) {
          pendingJumpLineRef.current = null
        }
      })
    },
    [openFile, jumpToLine]
  )

  useEffect(() => {
    if (sidebarMode !== 'search' || !onSearchFiles) return
    const q = searchQuery.trim()
    if (q.length < 2) {
      setSearchHits([])
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = window.setTimeout(() => {
      void onSearchFiles(q, 80)
        .then((hits) => {
          if (!cancelled) setSearchHits(hits)
        })
        .catch(() => {
          if (!cancelled) setSearchHits([])
        })
        .finally(() => {
          if (!cancelled) setSearching(false)
        })
    }, 220)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [sidebarMode, searchQuery, onSearchFiles])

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
      } else if (e.key === 'Escape' && renamingPath) {
        setRenamingPath(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activePath, handleSave, quickOpen, renamingPath])

  const isLargeTextFile =
    activeFileKind === 'text' && activeSizeBytes > LARGE_TEXT_FILE_BYTES

  useEffect(() => {
    if (!activePath || isLargeTextFile || activeFileKind !== 'text') {
      setLangExtensions([])
      return
    }
    let cancelled = false
    void loadLanguageExtension(activePath).then((exts) => {
      if (!cancelled) setLangExtensions(exts)
    })
    return () => {
      cancelled = true
    }
  }, [activePath, isLargeTextFile, activeFileKind])

  const extensions = useMemo(() => {
    const surface =
      theme === 'dark' ? flockDarkEditorTheme : flockLightEditorTheme
    return wordWrap
      ? [...langExtensions, surface, EditorView.lineWrapping]
      : [...langExtensions, surface]
  }, [langExtensions, theme, wordWrap])

  const pathParts = activePath ? activePath.split('/') : []

  const renderNodes = (nodes: FileTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const isExpanded =
        Boolean(treeQuery.trim()) || Boolean(expandedDirs[node.path])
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

      if (renamingPath === node.path) {
        return (
          <form
            key={node.path}
            onSubmit={(e) => void handleRenameSubmit(e, node.path)}
            style={{ paddingLeft: `${depth * 11 + 22}px` }}
            className="flex items-center gap-1 rounded-md bg-black/[0.04] py-0.5 pr-1.5 dark:bg-white/[0.06]"
          >
            {renderFileIcon(node.name)}
            <input
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={() => setRenamingPath(null)}
              aria-label="Rename file"
              className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-neutral-900 focus:outline-none dark:text-neutral-100"
            />
          </form>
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
            {dirtyPaths.has(node.path) && (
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
            {onRenameFile && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setConfirmDeletePath(null)
                  setRenamingPath(node.path)
                  setRenameValue(node.path)
                }}
                className="hidden rounded p-0.5 text-neutral-400 hover:bg-black/[0.06] hover:text-neutral-800 group-hover:inline-flex dark:text-neutral-500 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                title={`Rename ${node.path}`}
              >
                <Pencil className="h-2.5 w-2.5" />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => void handleDeleteFile(e, node.path)}
              onBlur={() => {
                if (confirmDeletePath === node.path) setConfirmDeletePath(null)
              }}
              className={`rounded text-[9.5px] font-medium transition-colors ${
                confirmDeletePath === node.path
                  ? 'inline-flex bg-rose-500 px-1.5 py-0.5 text-white hover:bg-rose-600'
                  : 'hidden p-0.5 text-neutral-400 hover:bg-black/[0.06] hover:text-rose-500 group-hover:inline-flex dark:text-neutral-500 dark:hover:bg-white/[0.08] dark:hover:text-rose-400'
              }`}
              title={
                confirmDeletePath === node.path
                  ? `Click again to confirm deleting ${node.path}`
                  : `Delete ${node.path}`
              }
            >
              {confirmDeletePath === node.path ? (
                'Confirm'
              ) : (
                <Trash2 className="h-3 w-3" />
              )}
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
          className="absolute inset-0 z-10 bg-black/15 dark:bg-black/40"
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
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-black/[0.06] px-2 dark:border-white/[0.08]">
            {onSearchFiles ? (
              <div className="inline-flex rounded-md bg-black/[0.045] p-0.5 text-[10px] font-medium dark:bg-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setSidebarMode('files')}
                  className={`rounded px-1.5 py-0.5 transition-colors ${
                    sidebarMode === 'files'
                      ? 'bg-white text-neutral-950 shadow-2xs dark:bg-[#1E1E24] dark:text-neutral-100'
                      : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400'
                  }`}
                >
                  Files
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarMode('search')}
                  className={`rounded px-1.5 py-0.5 transition-colors ${
                    sidebarMode === 'search'
                      ? 'bg-white text-neutral-950 shadow-2xs dark:bg-[#1E1E24] dark:text-neutral-100'
                      : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400'
                  }`}
                >
                  Search
                </button>
              </div>
            ) : (
              <span className="px-0.5 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                Files
              </span>
            )}
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setQuickOpen(true)}
                className="flock-press rounded-md p-1 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="Quick Open file (⌘P)"
              >
                <Search className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSidebarMode('files')
                  setCreatingDir(false)
                  setCreatingFile((v) => {
                    const next = !v
                    if (next && activePath && activePath.includes('/')) {
                      const dir = activePath.slice(0, activePath.lastIndexOf('/') + 1)
                      setNewFilePath(dir)
                    } else if (!next) {
                      setNewFilePath('')
                    }
                    return next
                  })
                }}
                className="flock-press rounded-md p-1 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="New file"
              >
                <FilePlus2 className="h-3 w-3" />
              </button>
              {onCreateDir && (
                <button
                  type="button"
                  onClick={() => {
                    setSidebarMode('files')
                    setCreatingFile(false)
                    setCreatingDir((v) => {
                      const next = !v
                      if (next && activePath && activePath.includes('/')) {
                        const dir = activePath.slice(0, activePath.lastIndexOf('/') + 1)
                        setNewDirPath(dir)
                      } else if (!next) {
                        setNewDirPath('')
                      }
                      return next
                    })
                  }}
                  className="flock-press rounded-md p-1 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                  title="New folder"
                >
                  <FolderPlus className="h-3 w-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setExpandedDirs({})}
                className="flock-press rounded-md p-1 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="Collapse all folders"
              >
                <ChevronsDownUp className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => void loadTree(true)}
                className="flock-press rounded-md p-1 text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="Refresh file tree"
              >
                <RefreshCw
                  className={`h-3 w-3 ${loadingTree ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
          </div>

          {sidebarMode === 'search' && onSearchFiles ? (
            <>
              <div className="relative shrink-0 border-b border-black/[0.05] px-2 py-1.5 dark:border-white/[0.06]">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3 w-3 -translate-y-1/2 text-neutral-400" />
                <input
                  autoFocus
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search text in workspace…"
                  aria-label="Search text in workspace"
                  className="h-6 w-full rounded-md border border-black/[0.06] bg-white pl-6 pr-6 text-[11px] text-neutral-800 placeholder:text-neutral-400 focus:border-neutral-900/20 focus:outline-none dark:border-white/[0.08] dark:bg-[#09090B] dark:text-neutral-200 dark:focus:border-white/25"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear workspace search"
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              <div className="flex-1 overflow-y-auto px-1.5 py-1.5">
                {searching ? (
                  <div className="flex items-center justify-center gap-1.5 py-6 text-[11px] text-neutral-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Searching…
                  </div>
                ) : searchQuery.trim().length < 2 ? (
                  <p className="px-2 py-4 text-center text-[11px] text-neutral-400 dark:text-neutral-600">
                    Type at least 2 characters to search.
                  </p>
                ) : searchHits.length === 0 ? (
                  <p className="px-2 py-4 text-center text-[11px] text-neutral-400 dark:text-neutral-600">
                    No matches found.
                  </p>
                ) : (
                  <div className="flex flex-col gap-0.5">
                    {searchHits.map((hit, idx) => (
                      <button
                        key={`${hit.path}:${hit.line}:${idx}`}
                        type="button"
                        onClick={() => void openSearchHit(hit)}
                        className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                      >
                        <div className="flex items-center justify-between gap-1 font-mono text-[10.5px] text-neutral-800 dark:text-neutral-200">
                          <span className="truncate">{hit.path}</span>
                          <span className="shrink-0 text-[9.5px] text-neutral-400">
                            :{hit.line}
                          </span>
                        </div>
                        <div className="truncate font-mono text-[10px] text-neutral-500 dark:text-neutral-400">
                          {hit.text.trim()}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="relative shrink-0 border-b border-black/[0.05] px-2 py-1.5 dark:border-white/[0.06]">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3 w-3 -translate-y-1/2 text-neutral-400" />
                <input
                  value={treeQuery}
                  onChange={(e) => setTreeQuery(e.target.value)}
                  placeholder="Filter files…"
                  aria-label="Filter workspace files"
                  className="h-6 w-full rounded-md border border-black/[0.06] bg-white pl-6 pr-6 text-[11px] text-neutral-800 placeholder:text-neutral-400 focus:border-neutral-900/20 focus:outline-none dark:border-white/[0.08] dark:bg-[#09090B] dark:text-neutral-200 dark:focus:border-white/25"
                />
                {treeQuery && (
                  <button
                    type="button"
                    onClick={() => setTreeQuery('')}
                    aria-label="Clear file filter"
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              {creatingFile && (
                <form
                  onSubmit={(e) => void handleCreateFile(e)}
                  className="flock-fade-up flex items-center gap-1 border-b border-black/[0.06] bg-white px-2.5 py-1.5 dark:border-white/[0.08] dark:bg-[#09090B]"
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

              {creatingDir && (
                <form
                  onSubmit={(e) => void handleCreateDir(e)}
                  className="flock-fade-up flex items-center gap-1 border-b border-black/[0.06] bg-white px-2.5 py-1.5 dark:border-white/[0.08] dark:bg-[#09090B]"
                >
                  <FolderPlus className="h-3 w-3 shrink-0 text-neutral-400" />
                  <input
                    autoFocus
                    value={newDirPath}
                    onChange={(e) => setNewDirPath(e.target.value)}
                    placeholder="src/components"
                    className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-600"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingDir(false)
                      setNewDirPath('')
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
                ) : displayedTree.length === 0 && !loadingTree ? (
                  <p className="px-2 py-3 text-[11px] text-neutral-400 dark:text-neutral-600">
                    {treeQuery.trim()
                      ? 'No matching files.'
                      : 'No files in workspace.'}
                  </p>
                ) : (
                  renderNodes(displayedTree)
                )}
              </div>
            </>
          )}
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
                <button
                  type="button"
                  onClick={handleCopyPath}
                  className="flock-press ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.08] dark:hover:text-neutral-200"
                  title={copiedPath ? 'Copied path' : `Copy relative path: ${activePath}`}
                >
                  {copiedPath ? (
                    <Check className="flock-copy-pop h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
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
            {activePath && (
              <button
                type="button"
                onClick={() => {
                  const mode = canTogglePreview ? viewMode : 'preview'
                  if (window.flockNative?.openFileWindow) {
                    void window.flockNative.openFileWindow({
                      botId,
                      path: activePath,
                      mode,
                      theme
                    })
                  } else {
                    const params = new URLSearchParams({
                      botId,
                      path: activePath,
                      mode,
                      theme
                    })
                    const url = `${window.location.pathname}${window.location.search}#/file-viewer?${params.toString()}`
                    window.open(
                      url,
                      '_blank',
                      'popup,width=1280,height=860,resizable=yes'
                    )
                  }
                }}
                className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200"
                title="Open in standalone window"
              >
                <ExternalLink className="h-3.5 w-3.5" />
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

        {/* Open file tabs (hidden when outer BotStage tab bar owns per-file tabs) */}
        {!hideInternalTabs && openTabs.length > 0 && (
          <div className="flex h-8 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-black/[0.06] bg-[#FAFAFA] px-1.5 dark:border-white/[0.07] dark:bg-[#0D0D10]">
            {openTabs.map((tabPath) => {
              const name = tabPath.split('/').pop() ?? tabPath
              const isTabActive = activePath === tabPath
              const isTabDirty = dirtyPaths.has(tabPath)
              return (
                <div
                  key={tabPath}
                  role="tab"
                  aria-selected={isTabActive}
                  title={tabPath}
                  onClick={() => void openFile(tabPath)}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault()
                      closeTab(tabPath)
                    }
                  }}
                  className={`group flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11px] transition-colors ${
                    isTabActive
                      ? 'bg-white font-medium text-neutral-950 shadow-[0_1px_2px_rgba(0,0,0,0.05)] ring-1 ring-black/[0.06] dark:bg-[#19191E] dark:text-neutral-100 dark:ring-white/[0.09]'
                      : 'text-neutral-500 hover:bg-black/[0.04] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
                  }`}
                >
                  {renderFileIcon(name)}
                  <span className="max-w-[140px] truncate font-mono text-[10.5px]">
                    {name}
                  </span>
                  {isTabDirty && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                      title="Unsaved changes"
                    />
                  )}
                  <button
                    type="button"
                    aria-label={`Close ${name}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      closeTab(tabPath)
                    }}
                    onBlur={() => {
                      if (confirmCloseTabPath === tabPath) {
                        setConfirmCloseTabPath(null)
                      }
                    }}
                    title={
                      confirmCloseTabPath === tabPath
                        ? 'Click again to discard unsaved changes'
                        : `Close ${name}`
                    }
                    className={`flex items-center justify-center rounded transition-opacity ${
                      confirmCloseTabPath === tabPath
                        ? 'bg-rose-500 px-1.5 py-0.5 text-[9.5px] font-medium text-white opacity-100 hover:bg-rose-600'
                        : `h-3.5 w-3.5 text-neutral-400 hover:bg-black/[0.08] hover:text-neutral-900 dark:hover:bg-white/[0.12] dark:hover:text-neutral-100 ${
                            isTabActive
                              ? 'opacity-75 hover:opacity-100'
                              : 'opacity-0 group-hover:opacity-100'
                          }`
                    }`}
                  >
                    {confirmCloseTabPath === tabPath ? (
                      'Discard'
                    ) : (
                      <X className="h-2.5 w-2.5" />
                    )}
                  </button>
                </div>
              )
            })}
          </div>
        )}

        {fileError && (
          <div className="flex items-center justify-between gap-2 border-b border-rose-200/80 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <span className="min-w-0 truncate" title={fileError}>
              {fileError}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {failedFilePath && (
                <button
                  type="button"
                  onClick={() => void openFile(failedFilePath, true)}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-rose-700 transition-colors hover:bg-rose-200/60 dark:text-rose-200 dark:hover:bg-rose-500/20"
                  title={`Retry loading ${failedFilePath}`}
                >
                  <RefreshCw className="h-2.5 w-2.5" />
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setFileError(null)
                  setFailedFilePath(null)
                }}
                className="rounded p-0.5 text-rose-500 transition-colors hover:bg-rose-200/60 hover:text-rose-800 dark:text-rose-300 dark:hover:bg-rose-500/20 dark:hover:text-rose-100"
                title="Dismiss"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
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
                onCreateEditor={(view) => {
                  editorViewRef.current = view
                  if (pendingJumpLineRef.current !== null) {
                    const ln = pendingJumpLineRef.current
                    pendingJumpLineRef.current = null
                    window.requestAnimationFrame(() => jumpToLine(ln))
                  }
                }}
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
          ) : fileError && failedFilePath ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 bg-white px-6 text-center dark:bg-[#09090B]">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-rose-200/80 bg-rose-50 text-rose-500 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                <FileCode2 className="h-4 w-4" />
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                  Unable to open file
                </p>
                <p className="max-w-sm break-all font-mono text-[10.5px] text-neutral-500 dark:text-neutral-400">
                  {failedFilePath}
                </p>
                <p className="max-w-sm text-[11px] text-rose-600 dark:text-rose-300">
                  {fileError}
                </p>
                {isGeneratingFileError(fileError) && (
                  <p className="text-[10.5px] text-neutral-400 dark:text-neutral-500">
                    Auto-checking every 3s…
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => void openFile(failedFilePath, true)}
                className="inline-flex items-center gap-1.5 rounded-md border border-black/[0.08] bg-[#FAFAFA] px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-200 dark:hover:bg-white/[0.08]"
              >
                <RefreshCw className="h-3 w-3" />
                Retry
              </button>
            </div>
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
                  <button
                    type="button"
                    onClick={() => setAutoSave((v) => !v)}
                    className={`rounded px-1 py-0.25 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:hover:bg-white/[0.07] dark:hover:text-neutral-200 ${
                      autoSave
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-neutral-400 dark:text-neutral-500'
                    }`}
                    title={
                      autoSave
                        ? 'Auto-save enabled (800ms after edit) — click to disable'
                        : 'Auto-save disabled — click to enable'
                    }
                  >
                    {autoSave ? 'Auto-save on' : 'Auto-save off'}
                  </button>
                  <span>UTF-8</span>
                  {saving ? (
                    <span className="text-neutral-600 dark:text-neutral-300">
                      Saving…
                    </span>
                  ) : isDirty ? (
                    <span className="text-neutral-700 dark:text-neutral-300">
                      {autoSave ? 'Unsaved…' : 'Unsaved · ⌘S'}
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
          className="flock-backdrop-in absolute inset-0 z-30 flex items-start justify-center bg-black/20 pt-14 dark:bg-black/55"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flock-pop-in w-full max-w-md overflow-hidden rounded-xl border border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.1] dark:bg-[#141417]"
          >
            <div className="flex items-center gap-2 border-b border-black/[0.06] px-3 py-2.5 dark:border-white/[0.08]">
              <Search className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500" />
              <input
                autoFocus
                value={quickQuery}
                onChange={(e) => setQuickQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' && filteredQuickFiles.length > 0) {
                    e.preventDefault()
                    setQuickIndex((i) => (i + 1) % filteredQuickFiles.length)
                  } else if (e.key === 'ArrowUp' && filteredQuickFiles.length > 0) {
                    e.preventDefault()
                    setQuickIndex(
                      (i) => (i - 1 + filteredQuickFiles.length) % filteredQuickFiles.length
                    )
                  } else if (e.key === 'Enter' && filteredQuickFiles.length > 0) {
                    e.preventDefault()
                    const target =
                      filteredQuickFiles[
                        Math.min(quickIndex, filteredQuickFiles.length - 1)
                      ]
                    if (target) void openFile(target.path)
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
                filteredQuickFiles.map((f, idx) => {
                  const highlighted = idx === quickIndex
                  return (
                    <button
                      key={f.path}
                      type="button"
                      onMouseEnter={() => setQuickIndex(idx)}
                      onClick={() => void openFile(f.path)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                        highlighted
                          ? 'bg-black/[0.07] font-medium text-neutral-950 dark:bg-white/[0.1] dark:text-neutral-50'
                          : 'text-neutral-700 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-white/[0.07] dark:hover:text-neutral-50'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {renderFileIcon(f.name)}
                        <span className="truncate font-mono text-[11.5px]">
                          {f.path}
                        </span>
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
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
})
