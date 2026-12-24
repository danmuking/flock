import React, { useCallback, useEffect, useMemo, useState } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { oneDark } from '@codemirror/theme-one-dark'
import { javascript } from '@codemirror/lang-javascript'
import { rust } from '@codemirror/lang-rust'
import { json } from '@codemirror/lang-json'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X
} from 'lucide-react'
import type { FileContentResponse, FileTreeNode } from '../types/protocol'

interface CodeWorkspaceProps {
  botId: string
  theme: 'light' | 'dark'
  onFetchTree: () => Promise<FileTreeNode[]>
  onReadFile: (path: string) => Promise<FileContentResponse>
  onWriteFile: (path: string, content: string) => Promise<void>
  onDeleteFile: (path: string) => Promise<void>
}

function getLanguageExtension(path: string) {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  switch (ext) {
    case 'ts':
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
      return [json()]
    case 'css':
    case 'scss':
      return [css()]
    case 'html':
    case 'htm':
      return [html()]
    case 'md':
    case 'mdx':
      return [markdown()]
    case 'py':
      return [python()]
    default:
      return []
  }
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

export const CodeWorkspace: React.FC<CodeWorkspaceProps> = ({
  botId,
  theme,
  onFetchTree,
  onReadFile,
  onWriteFile,
  onDeleteFile
}) => {
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [loadingTree, setLoadingTree] = useState(false)
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({})
  const [activePath, setActivePath] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [savedContent, setSavedContent] = useState('')
  const [fileError, setFileError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)

  const [creatingFile, setCreatingFile] = useState(false)
  const [newFilePath, setNewFilePath] = useState('')

  const [quickOpen, setQuickOpen] = useState(false)
  const [quickQuery, setQuickQuery] = useState('')

  const isDirty = activePath !== null && content !== savedContent
  const flatFiles = useMemo(() => flattenFiles(tree), [tree])

  const filteredQuickFiles = useMemo(() => {
    const q = quickQuery.trim().toLowerCase()
    if (!q) return flatFiles.slice(0, 12)
    return flatFiles
      .filter((f) => f.path.toLowerCase().includes(q))
      .slice(0, 12)
  }, [flatFiles, quickQuery])

  const loadTree = useCallback(async () => {
    setLoadingTree(true)
    try {
      const nodes = await onFetchTree()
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
  }, [onFetchTree])

  useEffect(() => {
    setActivePath(null)
    setContent('')
    setSavedContent('')
    setFileError(null)
    void loadTree()
  }, [botId, loadTree])

  const openFile = useCallback(
    async (path: string) => {
      setFileError(null)
      setJustSaved(false)
      setQuickOpen(false)
      setQuickQuery('')
      try {
        const res = await onReadFile(path)
        setActivePath(res.path)
        setContent(res.content)
        setSavedContent(res.content)
      } catch (err) {
        setFileError(
          err instanceof Error ? err.message : 'Unable to open file'
        )
      }
    },
    [onReadFile]
  )

  const handleSave = useCallback(async () => {
    if (!activePath || !isDirty || saving) return
    setSaving(true)
    setFileError(null)
    try {
      await onWriteFile(activePath, content)
      setSavedContent(content)
      setJustSaved(true)
      void loadTree()
      window.setTimeout(() => setJustSaved(false), 1500)
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Failed to save file')
    } finally {
      setSaving(false)
    }
  }, [activePath, content, isDirty, loadTree, onWriteFile, saving])

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault()
    const path = newFilePath.trim().replace(/^\/+/, '')
    if (!path) return
    setFileError(null)
    try {
      await onWriteFile(path, '')
      setCreatingFile(false)
      setNewFilePath('')
      await loadTree()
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
      await loadTree()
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

  const extensions = useMemo(
    () => (activePath ? getLanguageExtension(activePath) : []),
    [activePath]
  )

  const renderNodes = (nodes: FileTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const isExpanded = Boolean(expandedDirs[node.path])
      const isSelected = activePath === node.path
      const badgeColor = node.git_status
        ? GIT_BADGE_CLASS[node.git_status] ?? 'text-zinc-500'
        : ''

      if (node.is_dir) {
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() =>
                setExpandedDirs((prev) => ({
                  ...prev,
                  [node.path]: !prev[node.path]
                }))
              }
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
              className="flex w-full items-center justify-between gap-1.5 py-1 pr-2 text-left text-xs text-zinc-700 hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-white/5"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {isExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400 dark:text-zinc-500" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400 dark:text-zinc-500" />
                )}
                {isExpanded ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400/80" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400 dark:text-zinc-500" />
                )}
                <span className="truncate">{node.name}</span>
              </span>
              {node.git_status && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500 dark:bg-amber-400/80" />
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
          onClick={() => void openFile(node.path)}
          style={{ paddingLeft: `${depth * 12 + 24}px` }}
          className={`group flex w-full cursor-pointer items-center justify-between gap-1.5 py-1 pr-2 text-left text-xs transition-colors ${
            isSelected
              ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200'
              : 'text-zinc-600 hover:bg-zinc-200/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-200'
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-70" />
            <span className={`truncate ${badgeColor}`}>{node.name}</span>
          </span>

          <span className="flex shrink-0 items-center gap-1">
            {isSelected && isDirty && (
              <span className="h-1.5 w-1.5 rounded-full bg-indigo-500 dark:bg-indigo-400" />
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
              className="hidden rounded p-0.5 text-zinc-400 hover:text-rose-600 group-hover:inline-flex dark:text-zinc-500 dark:hover:text-rose-400"
              title={`Delete ${node.path}`}
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </span>
        </div>
      )
    })

  return (
    <div className="relative flex h-full w-full min-w-0 bg-white dark:bg-zinc-950">
      {/* Left compact file tree */}
      <div className="flex w-56 shrink-0 flex-col border-r border-zinc-200 bg-zinc-50/90 dark:border-white/10 dark:bg-zinc-950/80">
        <div className="flex h-10 items-center justify-between border-b border-zinc-200/80 px-3 dark:border-white/5">
          <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Files
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => setQuickOpen(true)}
              className="rounded-md p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:hover:bg-white/5 dark:hover:text-zinc-200"
              title="Quick Open file (⌘P)"
            >
              <Search className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => setCreatingFile((v) => !v)}
              className="rounded-md p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:hover:bg-white/5 dark:hover:text-zinc-200"
              title="New file"
            >
              <FilePlus2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => void loadTree()}
              className="rounded-md p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:hover:bg-white/5 dark:hover:text-zinc-200"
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
            className="flex items-center gap-1 border-b border-zinc-200 bg-white px-2 py-1.5 dark:border-white/10 dark:bg-zinc-900/90"
          >
            <input
              autoFocus
              value={newFilePath}
              onChange={(e) => setNewFilePath(e.target.value)}
              placeholder="src/newFile.ts"
              className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-600"
            />
            <button
              type="button"
              onClick={() => {
                setCreatingFile(false)
                setNewFilePath('')
              }}
              className="text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
            >
              <X className="h-3 w-3" />
            </button>
          </form>
        )}

        <div className="flex-1 overflow-y-auto py-1.5">
          {tree.length === 0 && !loadingTree ? (
            <p className="px-3 py-2 text-xs text-zinc-400 dark:text-zinc-600">
              No files found in workspace.
            </p>
          ) : (
            renderNodes(tree)
          )}
        </div>
      </div>

      {/* Right CodeMirror 6 editor */}
      <div className="flex min-w-0 flex-1 flex-col bg-white dark:bg-[#282c34]">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-zinc-200 bg-zinc-50/70 px-3 dark:border-white/10 dark:bg-zinc-950">
          <span className="truncate font-mono text-xs text-zinc-700 dark:text-zinc-300">
            {activePath || 'Select a file or press ⌘P to search'}
          </span>

          {activePath && (
            <button
              type="button"
              disabled={!isDirty || saving}
              onClick={() => void handleSave()}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                justSaved
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                  : isDirty
                    ? 'bg-indigo-600 text-white hover:bg-indigo-500'
                    : 'bg-zinc-200/70 text-zinc-500 dark:bg-white/5 dark:text-zinc-500'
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
                  {saving ? 'Saving…' : 'Save (⌘S)'}
                </>
              )}
            </button>
          )}
        </div>

        {fileError && (
          <div className="border-b border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            {fileError}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-auto">
          {activePath ? (
            <CodeMirror
              value={content}
              height="100%"
              theme={theme === 'dark' ? oneDark : 'light'}
              extensions={extensions}
              onChange={(val) => setContent(val)}
              basicSetup={{
                lineNumbers: true,
                highlightActiveLine: true,
                bracketMatching: true,
                autocompletion: true
              }}
              className="h-full text-[13px]"
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 bg-white text-zinc-400 dark:bg-zinc-950 dark:text-zinc-600">
              <FileCode2 className="h-8 w-8 opacity-30" />
              <p className="text-xs">
                Pick any file or press ⌘P to quick-open inside this Bot&apos;s
                workspace
              </p>
            </div>
          )}
        </div>
      </div>

      {/* ⌘P Quick Open fuzzy search palette */}
      {quickOpen && (
        <div
          onClick={() => setQuickOpen(false)}
          className="absolute inset-0 z-30 flex items-start justify-center bg-zinc-900/25 pt-14 backdrop-blur-xs dark:bg-black/50"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-white/15 dark:bg-zinc-900/95"
          >
            <div className="flex items-center gap-2 border-b border-zinc-200 px-3 py-2.5 dark:border-white/10">
              <Search className="h-4 w-4 text-zinc-400 dark:text-zinc-500" />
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
                className="flex-1 bg-transparent text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
              <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-white/5">
                ESC
              </span>
            </div>

            <div className="max-h-64 overflow-y-auto py-1">
              {filteredQuickFiles.length === 0 ? (
                <p className="px-3 py-3 text-center text-xs text-zinc-400 dark:text-zinc-500">
                  No matching files
                </p>
              ) : (
                filteredQuickFiles.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => void openFile(f.path)}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-700 hover:bg-indigo-50 hover:text-indigo-700 dark:text-zinc-300 dark:hover:bg-indigo-500/20 dark:hover:text-white"
                  >
                    <span className="truncate font-mono">{f.path}</span>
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
}
