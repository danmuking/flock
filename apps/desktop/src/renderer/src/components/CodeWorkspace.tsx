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
  Folder,
  FolderOpen,
  RefreshCw,
  Save
} from 'lucide-react'
import type { FileContentResponse, FileTreeNode } from '../types/protocol'

interface CodeWorkspaceProps {
  botId: string
  onFetchTree: () => Promise<FileTreeNode[]>
  onReadFile: (path: string) => Promise<FileContentResponse>
  onWriteFile: (path: string, content: string) => Promise<void>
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

export const CodeWorkspace: React.FC<CodeWorkspaceProps> = ({
  botId,
  onFetchTree,
  onReadFile,
  onWriteFile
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

  const isDirty = activePath !== null && content !== savedContent

  const loadTree = useCallback(async () => {
    setLoadingTree(true)
    try {
      const nodes = await onFetchTree()
      setTree(nodes)
      // Auto-expand top-level folders for quick orientation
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

  const openFile = async (path: string) => {
    setFileError(null)
    setJustSaved(false)
    try {
      const res = await onReadFile(path)
      setActivePath(res.path)
      setContent(res.content)
      setSavedContent(res.content)
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Unable to open file')
    }
  }

  const handleSave = useCallback(async () => {
    if (!activePath || !isDirty || saving) return
    setSaving(true)
    setFileError(null)
    try {
      await onWriteFile(activePath, content)
      setSavedContent(content)
      setJustSaved(true)
      window.setTimeout(() => setJustSaved(false), 1500)
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Failed to save file')
    } finally {
      setSaving(false)
    }
  }, [activePath, content, isDirty, onWriteFile, saving])

  // ⌘S / Ctrl+S saves active file immediately
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (activePath) {
          e.preventDefault()
          void handleSave()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activePath, handleSave])

  const extensions = useMemo(
    () => (activePath ? getLanguageExtension(activePath) : []),
    [activePath]
  )

  const renderNodes = (nodes: FileTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const isExpanded = Boolean(expandedDirs[node.path])
      const isSelected = activePath === node.path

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
              className="flex w-full items-center gap-1.5 py-1 pr-2 text-left text-xs text-zinc-300 hover:bg-white/5"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
              )}
              {isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-indigo-400/80" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
              )}
              <span className="truncate">{node.name}</span>
            </button>
            {isExpanded &&
              node.children &&
              renderNodes(node.children, depth + 1)}
          </div>
        )
      }

      return (
        <button
          key={node.path}
          type="button"
          onClick={() => void openFile(node.path)}
          style={{ paddingLeft: `${depth * 12 + 24}px` }}
          className={`flex w-full items-center justify-between gap-1.5 py-1 pr-2 text-left text-xs transition-colors ${
            isSelected
              ? 'bg-indigo-500/15 text-indigo-200'
              : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200'
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-70" />
            <span className="truncate">{node.name}</span>
          </span>
          {isSelected && isDirty && (
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
          )}
        </button>
      )
    })

  return (
    <div className="flex h-full w-full min-w-0 bg-zinc-950">
      {/* Left compact file tree */}
      <div className="flex w-56 shrink-0 flex-col border-r border-white/10 bg-zinc-950/80">
        <div className="flex h-10 items-center justify-between border-b border-white/5 px-3">
          <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Files
          </span>
          <button
            type="button"
            onClick={() => void loadTree()}
            className="rounded-md p-1 text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
            title="Refresh file tree"
          >
            <RefreshCw
              className={`h-3 w-3 ${loadingTree ? 'animate-spin' : ''}`}
            />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-1.5">
          {tree.length === 0 && !loadingTree ? (
            <p className="px-3 py-2 text-xs text-zinc-600">
              No files found in workspace.
            </p>
          ) : (
            renderNodes(tree)
          )}
        </div>
      </div>

      {/* Right CodeMirror 6 editor */}
      <div className="flex min-w-0 flex-1 flex-col bg-[#282c34]">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-white/10 bg-zinc-950 px-3">
          <span className="truncate font-mono text-xs text-zinc-300">
            {activePath || 'Select a file to inspect or edit'}
          </span>

          {activePath && (
            <button
              type="button"
              disabled={!isDirty || saving}
              onClick={() => void handleSave()}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                justSaved
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : isDirty
                    ? 'bg-indigo-500 text-white hover:bg-indigo-400'
                    : 'bg-white/5 text-zinc-500'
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
          <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200">
            {fileError}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-auto">
          {activePath ? (
            <CodeMirror
              value={content}
              height="100%"
              theme={oneDark}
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
            <div className="flex h-full flex-col items-center justify-center gap-2 bg-zinc-950 text-zinc-600">
              <FileCode2 className="h-8 w-8 opacity-30" />
              <p className="text-xs">
                Pick any file from this Bot&apos;s isolated workspace to edit
                inline
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
