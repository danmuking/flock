import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  Folder,
  GitBranch,
  Loader2,
  RefreshCw,
  Server,
  X
} from 'lucide-react'
import type { DirectoryListResponse } from '../types/protocol'

interface RemoteFolderBrowserProps {
  open: boolean
  nodeId: string
  nodeLabel: string
  initialPath?: string
  onListDirectories: (
    path?: string,
    nodeId?: string
  ) => Promise<DirectoryListResponse>
  onSelect: (path: string) => void
  onClose: () => void
}

export const RemoteFolderBrowser: React.FC<RemoteFolderBrowserProps> = ({
  open,
  nodeId,
  nodeLabel,
  initialPath,
  onListDirectories,
  onSelect,
  onClose
}) => {
  const [data, setData] = useState<DirectoryListResponse | null>(null)
  const [pathInput, setPathInput] = useState(initialPath ?? '')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const listFnRef = useRef(onListDirectories)
  listFnRef.current = onListDirectories
  const initialPathRef = useRef(initialPath)
  initialPathRef.current = initialPath
  const reqSeqRef = useRef(0)

  const loadPath = useCallback(
    async (target?: string, allowFallback = false) => {
      const seq = ++reqSeqRef.current
      setLoading(true)
      setError(null)
      try {
        const res = await listFnRef.current(target, nodeId)
        if (seq !== reqSeqRef.current) return
        setData(res)
        setPathInput(res.current_path)
      } catch (err) {
        if (seq !== reqSeqRef.current) return
        if (allowFallback && target) {
          try {
            const fallback = await listFnRef.current(undefined, nodeId)
            if (seq !== reqSeqRef.current) return
            setData(fallback)
            setPathInput(fallback.current_path)
            setError(null)
            return
          } catch {
            if (seq !== reqSeqRef.current) return
          }
        }
        setError(err instanceof Error ? err.message : 'Failed to list directories')
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [nodeId]
  )

  // Only load once per modal open (or when switching target node), never resetting on re-renders.
  useEffect(() => {
    if (!open) return
    void loadPath(initialPathRef.current?.trim() || undefined, true)
  }, [open, nodeId, loadPath])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
      onClick={(e) => {
        e.stopPropagation()
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[78vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-black/[0.1] bg-white shadow-2xl dark:border-white/[0.12] dark:bg-[#141417]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-black/[0.07] px-4 py-3 dark:border-white/[0.08]">
          <div className="flex min-w-0 items-center gap-2">
            <Server className="h-4 w-4 shrink-0 text-neutral-500" />
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-neutral-950 dark:text-neutral-100">
                Browse Folder on {nodeLabel}
              </div>
              <div className="truncate text-[10px] text-neutral-500 dark:text-neutral-400">
                Selecting directly from the remote target device
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close folder browser"
            className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Path Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void loadPath(pathInput.trim() || undefined, false)
          }}
          className="flex items-center gap-1.5 border-b border-black/[0.06] bg-[#FAFAFA] px-3 py-2 dark:border-white/[0.06] dark:bg-[#0F0F12]"
        >
          <button
            type="button"
            disabled={!data?.parent_path || loading}
            onClick={() => data?.parent_path && void loadPath(data.parent_path, false)}
            title="Parent directory"
            aria-label="Parent directory"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-black/[0.08] bg-white text-neutral-600 hover:bg-black/[0.04] disabled:opacity-40 dark:border-white/[0.1] dark:bg-[#17171A] dark:text-neutral-300"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <input
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            placeholder="/path/on/device"
            className="min-w-0 flex-1 rounded-md border border-black/[0.09] bg-white px-2.5 py-1 font-mono text-[11px] text-neutral-900 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.1] dark:bg-[#17171A] dark:text-neutral-100"
          />
          <button
            type="submit"
            disabled={loading}
            className="h-7 shrink-0 rounded-md border border-black/[0.08] bg-white px-2.5 text-[11px] font-medium text-neutral-700 hover:bg-black/[0.04] dark:border-white/[0.1] dark:bg-[#17171A] dark:text-neutral-300"
          >
            Go
          </button>
          <button
            type="button"
            onClick={() => void loadPath(data?.current_path || undefined, false)}
            title="Refresh"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-black/[0.08] bg-white text-neutral-500 hover:bg-black/[0.04] dark:border-white/[0.1] dark:bg-[#17171A]"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </form>

        {/* Entries */}
        <div className="min-h-[240px] flex-1 overflow-y-auto p-2">
          {error && (
            <div className="mb-2 rounded-lg border border-rose-500/20 bg-rose-500/[0.06] px-3 py-2 text-[11px] text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}
          {loading && !data ? (
            <div className="flex h-48 items-center justify-center gap-2 text-xs text-neutral-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading folders…
            </div>
          ) : data && data.entries.length === 0 ? (
            <div className="flex h-40 items-center justify-center text-xs text-neutral-400">
              No subdirectories here.
            </div>
          ) : (
            <div className="space-y-0.5">
              {data?.entries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => void loadPath(entry.path, false)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-800 transition-colors hover:bg-black/[0.045] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Folder className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                    <span className="truncate font-mono text-[11.5px]">
                      {entry.name}
                    </span>
                  </span>
                  {entry.is_git && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded bg-black/[0.045] px-1.5 py-0.5 text-[9.5px] font-medium text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-300">
                      <GitBranch className="h-2.5 w-2.5" />
                      git
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-black/[0.07] bg-[#FAFAFA] px-4 py-2.5 dark:border-white/[0.08] dark:bg-[#0F0F12]">
          <code className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-neutral-500 dark:text-neutral-400">
            {data?.current_path ?? ''}
          </code>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-black/[0.04] dark:border-white/[0.1] dark:bg-[#17171A] dark:text-neutral-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!data?.current_path}
              onClick={() => {
                if (data?.current_path) {
                  onSelect(data.current_path)
                  onClose()
                }
              }}
              className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200"
            >
              Select This Folder
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
