import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Brain,
  Check,
  FileText,
  History,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import type {
  BotMemoryHistoryEntry,
  BotMemorySnapshot,
  TidyResponse
} from '../types/protocol'

interface BotMemoryPaneProps {
  botId: string
  botName: string
  memoryRevision?: number
  onFetchMemory: (botId: string) => Promise<BotMemorySnapshot>
  onSaveFile: (
    botId: string,
    path: string,
    content: string
  ) => Promise<BotMemorySnapshot>
  onDeleteFile: (botId: string, path: string) => Promise<BotMemorySnapshot>
  onTriggerTidy: (botId: string) => Promise<TidyResponse>
  onFetchHistory: (botId: string, limit?: number) => Promise<BotMemoryHistoryEntry[]>
  onUndo: (botId: string, historyId?: string) => Promise<BotMemorySnapshot>
}

const CORE_FILES = [
  {
    path: 'MEMORY.md',
    label: 'MEMORY.md',
    maxBytes: 16 * 1024,
    hint: 'Durable facts (- YYYY-MM-DD fact). Auto-injected each session.'
  },
  {
    path: 'SOUL.md',
    label: 'SOUL.md',
    maxBytes: 8 * 1024,
    hint: 'Bot identity, role, and working style. Auto-injected each session.'
  },
  {
    path: 'USER.md',
    label: 'USER.md',
    maxBytes: 8 * 1024,
    hint: 'Private owner reference notes (not auto-injected into prompts).'
  }
] as const

const TOPIC_MAX_BYTES = 20 * 1024

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return 'Never'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export const BotMemoryPane: React.FC<BotMemoryPaneProps> = ({
  botId,
  botName,
  memoryRevision = 0,
  onFetchMemory,
  onSaveFile,
  onDeleteFile,
  onTriggerTidy,
  onFetchHistory,
  onUndo
}) => {
  const [snapshot, setSnapshot] = useState<BotMemorySnapshot | null>(null)
  const [history, setHistory] = useState<BotMemoryHistoryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedPath, setSelectedPath] = useState<string>('MEMORY.md')
  const [draft, setDraft] = useState<string>('')
  const [saving, setSaving] = useState(false)
  const [tidying, setTidying] = useState(false)
  const [undoingId, setUndoingId] = useState<string | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [showNewTopic, setShowNewTopic] = useState(false)
  const [newTopicName, setNewTopicName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [externalUpdatePending, setExternalUpdatePending] = useState(false)

  const getFileContent = useCallback(
    (snap: BotMemorySnapshot | null, path: string): string => {
      if (!snap) return ''
      if (path === 'SOUL.md') return snap.soul
      if (path === 'USER.md') return snap.user
      if (path === 'MEMORY.md') return snap.memory
      if (path.startsWith('memory/')) {
        const name = path.slice('memory/'.length)
        return snap.topics.find((t) => t.name === name)?.content ?? ''
      }
      return ''
    },
    []
  )

  const savedContent = useMemo(
    () => getFileContent(snapshot, selectedPath),
    [snapshot, selectedPath, getFileContent]
  )
  const isDirty = snapshot !== null && draft !== savedContent

  const loadAll = useCallback(
    async (preserveDraftIfDirty = false) => {
      setError(null)
      try {
        const [snap, hist] = await Promise.all([
          onFetchMemory(botId),
          onFetchHistory(botId, 50)
        ])
        setSnapshot(snap)
        setHistory(hist)
        setExternalUpdatePending(false)
        if (!preserveDraftIfDirty) {
          setDraft(getFileContent(snap, selectedPath))
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load memory')
      } finally {
        setLoading(false)
      }
    },
    [botId, onFetchMemory, onFetchHistory, getFileContent, selectedPath]
  )

  // Initial load when bot changes
  useEffect(() => {
    setLoading(true)
    setSelectedPath('MEMORY.md')
    setShowHistory(false)
    setShowNewTopic(false)
    setError(null)
    setNotice(null)
    let cancelled = false
    Promise.all([onFetchMemory(botId), onFetchHistory(botId, 50)])
      .then(([snap, hist]) => {
        if (cancelled) return
        setSnapshot(snap)
        setHistory(hist)
        setDraft(snap.memory)
        setExternalUpdatePending(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Failed to load memory')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [botId, onFetchMemory, onFetchHistory])

  // Auto-sync when WS memory_updated arrives for this Bot
  useEffect(() => {
    if (memoryRevision === 0) return
    if (isDirty) {
      setExternalUpdatePending(true)
      return
    }
    void loadAll(false)
  }, [memoryRevision]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectFile = (path: string) => {
    setSelectedPath(path)
    setDraft(getFileContent(snapshot, path))
    setError(null)
    setExternalUpdatePending(false)
  }

  const handleSave = useCallback(async () => {
    if (!snapshot || saving) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const updated = await onSaveFile(botId, selectedPath, draft)
      setSnapshot(updated)
      setDraft(getFileContent(updated, selectedPath))
      setExternalUpdatePending(false)
      const hist = await onFetchHistory(botId, 50)
      setHistory(hist)
      setNotice(`Saved ${selectedPath}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save file')
    } finally {
      setSaving(false)
    }
  }, [
    snapshot,
    saving,
    onSaveFile,
    botId,
    selectedPath,
    draft,
    getFileContent,
    onFetchHistory
  ])

  const handleCreateTopic = async (e: React.FormEvent) => {
    e.preventDefault()
    const raw = newTopicName.trim()
    if (!raw) return
    const filename = raw.endsWith('.md') ? raw : `${raw}.md`
    const relPath = `memory/${filename}`
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const starter = `# ${filename.replace(/\.md$/, '')}\n\n`
      const updated = await onSaveFile(botId, relPath, starter)
      setSnapshot(updated)
      setSelectedPath(relPath)
      setDraft(getFileContent(updated, relPath))
      setNewTopicName('')
      setShowNewTopic(false)
      const hist = await onFetchHistory(botId, 50)
      setHistory(hist)
      setNotice(`Created ${relPath}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create topic')
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteTopic = async () => {
    if (!selectedPath.startsWith('memory/')) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const updated = await onDeleteFile(botId, selectedPath)
      setSnapshot(updated)
      setSelectedPath('MEMORY.md')
      setDraft(updated.memory)
      const hist = await onFetchHistory(botId, 50)
      setHistory(hist)
      setNotice(`Deleted ${selectedPath}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete topic')
    } finally {
      setSaving(false)
    }
  }

  const handleTriggerTidy = async () => {
    if (tidying) return
    setTidying(true)
    setError(null)
    setNotice(null)
    try {
      const res = await onTriggerTidy(botId)
      if (res.status === 'failed') {
        setError(res.summary)
      } else {
        setNotice(`${res.status}: ${res.summary}`)
      }
      await loadAll(isDirty)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tidy-up failed')
    } finally {
      setTidying(false)
    }
  }

  const handleUndo = async (historyId?: string) => {
    setUndoingId(historyId ?? 'latest')
    setError(null)
    setNotice(null)
    try {
      const updated = await onUndo(botId, historyId)
      setSnapshot(updated)
      setDraft(getFileContent(updated, selectedPath))
      const hist = await onFetchHistory(botId, 50)
      setHistory(hist)
      setNotice('Reverted memory change')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Undo failed')
    } finally {
      setUndoingId(null)
    }
  }

  const currentMaxBytes = useMemo(() => {
    const core = CORE_FILES.find((f) => f.path === selectedPath)
    return core ? core.maxBytes : TOPIC_MAX_BYTES
  }, [selectedPath])

  const currentHint = useMemo(() => {
    const core = CORE_FILES.find((f) => f.path === selectedPath)
    return (
      core?.hint ??
      'Topic note under memory/. Referenced on demand by the Bot.'
    )
  }, [selectedPath])

  const draftBytes = useMemo(() => new TextEncoder().encode(draft).length, [draft])
  const draftLines = useMemo(
    () => (draft.length === 0 ? 0 : draft.split('\n').length),
    [draft]
  )
  const isOverLimit =
    draftBytes > currentMaxBytes ||
    (selectedPath === 'MEMORY.md' && draftLines > 200)

  const undoableCount = useMemo(
    () =>
      history.filter(
        (h) =>
          h.status === 'applied' &&
          !h.undone &&
          (h.action === 'tidy' || h.action === 'manual_edit')
      ).length,
    [history]
  )

  if (loading && !snapshot) {
    return (
      <div className="flex h-full items-center justify-center bg-white text-xs text-neutral-400 dark:bg-[#09090B] dark:text-neutral-500">
        <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
        Loading memory for {botName}…
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-white dark:bg-[#09090B]">
      {/* Top Toolbar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.05] px-3 py-2 dark:border-white/[0.06]">
        <div className="flex min-w-0 items-center gap-1.5">
          <Brain className="h-3.5 w-3.5 shrink-0 text-neutral-500 dark:text-neutral-400" />
          <span className="truncate text-xs font-medium text-neutral-900 dark:text-neutral-100">
            Bot Memory
          </span>
          {snapshot?.tidy.last_run && (
            <span
              className="hidden truncate text-[10px] text-neutral-400 sm:inline dark:text-neutral-500"
              title={`Last Tidy-up: ${snapshot.tidy.last_run}`}
            >
              · Tidied {formatShortTime(snapshot.tidy.last_run)}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={tidying || Boolean(snapshot?.tidy.running)}
            onClick={() => void handleTriggerTidy()}
            className="flex h-6 items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 text-[11px] font-medium text-neutral-700 transition-colors hover:bg-black/[0.04] hover:text-neutral-950 disabled:opacity-50 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-200 dark:hover:bg-white/[0.08]"
            title="Run tool-free Tidy-up to consolidate recent conversations into MEMORY.md"
          >
            {tidying || snapshot?.tidy.running ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            Tidy up
          </button>

          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className={`flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
              showHistory
                ? 'border-neutral-900 bg-neutral-950 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-950'
                : 'border-black/[0.08] bg-white text-neutral-600 hover:bg-black/[0.04] hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-300 dark:hover:bg-white/[0.08]'
            }`}
            title="Memory edit & Tidy-up history"
          >
            <History className="h-3 w-3" />
            History
            {undoableCount > 0 && (
              <span className="font-mono text-[10px] opacity-75">
                {undoableCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => void loadAll(false)}
            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
            title="Refresh memory files"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {error && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-500/20 bg-rose-500/8 px-3 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="shrink-0 opacity-70 hover:opacity-100"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {notice && !error && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-emerald-500/20 bg-emerald-500/8 px-3 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
          <div className="flex min-w-0 items-center gap-1.5">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 opacity-70 hover:opacity-100"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {externalUpdatePending && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-500/20 bg-amber-500/8 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
          <span>Memory was updated externally while you have unsaved edits.</span>
          <button
            type="button"
            onClick={() => void loadAll(false)}
            className="rounded bg-amber-500/20 px-1.5 py-0.5 font-medium hover:bg-amber-500/30"
          >
            Reload
          </button>
        </div>
      )}

      {showHistory ? (
        /* History & Undo Panel */
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-2.5">
          {history.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-xs text-neutral-400 dark:text-neutral-500">
              <History className="mb-2 h-5 w-5 opacity-40" />
              <p>No memory changes recorded yet.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {history.map((item) => {
                const canUndo =
                  item.status === 'applied' &&
                  !item.undone &&
                  (item.action === 'tidy' || item.action === 'manual_edit')
                return (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-black/[0.06] bg-[#FAFAFA] px-2.5 py-2 dark:border-white/[0.07] dark:bg-[#111114]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-medium text-neutral-700 dark:bg-white/[0.08] dark:text-neutral-200">
                          {item.action}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            item.status === 'failed'
                              ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                              : item.undone
                                ? 'bg-black/[0.05] text-neutral-400 line-through dark:bg-white/[0.06] dark:text-neutral-500'
                                : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {item.undone ? 'undone' : item.status}
                        </span>
                        <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
                          {formatShortTime(item.created_at)}
                        </span>
                      </div>
                      <p className="mt-1 break-words text-[11px] text-neutral-700 dark:text-neutral-300">
                        {item.summary}
                      </p>
                    </div>
                    {canUndo && (
                      <button
                        type="button"
                        disabled={undoingId !== null}
                        onClick={() => void handleUndo(item.id)}
                        className="flex shrink-0 items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 py-1 text-[10.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-950 hover:text-white disabled:opacity-40 dark:border-white/[0.1] dark:bg-[#18181B] dark:text-neutral-200 dark:hover:bg-neutral-100 dark:hover:text-neutral-950"
                        title="Revert this change"
                      >
                        {undoingId === item.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3 w-3" />
                        )}
                        Undo
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        /* File Tabs + Markdown Editor */
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-black/[0.05] bg-[#FAFAFA] px-3 py-1.5 dark:border-white/[0.06] dark:bg-[#0E0E11]">
            {CORE_FILES.map((file) => {
              const active = selectedPath === file.path
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => handleSelectFile(file.path)}
                  className={`flex items-center gap-1 rounded-md px-2 py-1 font-mono text-[10.5px] transition-colors ${
                    active
                      ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                      : 'text-neutral-600 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.07] dark:hover:text-neutral-100'
                  }`}
                >
                  <FileText className="h-2.5 w-2.5" />
                  {file.label}
                </button>
              )
            })}

            {snapshot?.topics.map((topic) => {
              const rel = `memory/${topic.name}`
              const active = selectedPath === rel
              return (
                <button
                  key={rel}
                  type="button"
                  onClick={() => handleSelectFile(rel)}
                  className={`flex max-w-[150px] items-center gap-1 rounded-md px-2 py-1 font-mono text-[10.5px] transition-colors ${
                    active
                      ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                      : 'text-neutral-600 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.07] dark:hover:text-neutral-100'
                  }`}
                  title={rel}
                >
                  <span className="truncate">{topic.name}</span>
                </button>
              )
            })}

            <button
              type="button"
              onClick={() => setShowNewTopic((v) => !v)}
              className="flex items-center gap-0.5 rounded-md border border-dashed border-black/[0.14] px-1.5 py-1 text-[10.5px] text-neutral-500 transition-colors hover:border-neutral-900 hover:text-neutral-950 dark:border-white/[0.14] dark:text-neutral-400 dark:hover:border-neutral-200 dark:hover:text-neutral-100"
              title="Create new memory/<topic>.md file"
            >
              <Plus className="h-2.5 w-2.5" />
              Topic
            </button>
          </div>

          {showNewTopic && (
            <form
              onSubmit={(e) => void handleCreateTopic(e)}
              className="flex shrink-0 items-center gap-1.5 border-b border-black/[0.06] bg-[#FAFAFA] px-3 py-1.5 dark:border-white/[0.06] dark:bg-[#111114]"
            >
              <span className="font-mono text-[10.5px] text-neutral-400">
                memory/
              </span>
              <input
                value={newTopicName}
                onChange={(e) => setNewTopicName(e.target.value)}
                placeholder="architecture.md"
                autoFocus
                className="min-w-0 flex-1 rounded border border-black/[0.1] bg-white px-2 py-0.5 font-mono text-[11px] text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:outline-none dark:border-white/[0.1] dark:bg-[#09090B] dark:text-neutral-100 dark:focus:border-neutral-300"
              />
              <button
                type="submit"
                disabled={!newTopicName.trim() || saving}
                className="rounded bg-neutral-950 px-2 py-0.5 text-[10.5px] font-medium text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950"
              >
                Create
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowNewTopic(false)
                  setNewTopicName('')
                }}
                className="text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </form>
          )}

          {/* File Context Hint */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.04] px-3 py-1 text-[10.5px] text-neutral-400 dark:border-white/[0.04] dark:text-neutral-500">
            <span className="truncate">{currentHint}</span>
            {selectedPath.startsWith('memory/') && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleDeleteTopic()}
                className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-neutral-400 transition-colors hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                title={`Delete ${selectedPath}`}
              >
                <Trash2 className="h-2.5 w-2.5" />
                Delete
              </button>
            )}
          </div>

          {/* Markdown Textarea */}
          <div className="min-h-0 flex-1 p-2.5">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault()
                  if (isDirty && !isOverLimit) {
                    void handleSave()
                  }
                }
              }}
              spellCheck={false}
              placeholder={
                selectedPath === 'MEMORY.md'
                  ? '- 2026-12-29 Prefer pnpm over npm in this repo.'
                  : `Write ${selectedPath}…`
              }
              className="h-full w-full resize-none rounded-lg border border-black/[0.07] bg-[#FAFAFA] p-2.5 font-mono text-[11.5px] leading-relaxed text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:bg-white focus:outline-none dark:border-white/[0.08] dark:bg-[#0E0E11] dark:text-neutral-100 dark:placeholder:text-neutral-600 dark:focus:border-neutral-300 dark:focus:bg-[#111114]"
            />
          </div>

          {/* Footer: Path + Size + Save */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-black/[0.05] px-3 py-1.5 text-[10.5px] dark:border-white/[0.06]">
            <div className="flex min-w-0 items-center gap-2 text-neutral-400 dark:text-neutral-500">
              <span
                className={
                  isOverLimit
                    ? 'font-mono font-medium text-rose-600 dark:text-rose-400'
                    : 'font-mono'
                }
              >
                {formatBytes(draftBytes)} / {formatBytes(currentMaxBytes)}
              </span>
              {selectedPath === 'MEMORY.md' && (
                <span
                  className={
                    draftLines > 200
                      ? 'font-mono font-medium text-rose-600 dark:text-rose-400'
                      : 'font-mono'
                  }
                >
                  · {draftLines}/200 lines
                </span>
              )}
              {snapshot?.home && (
                <span
                  className="hidden truncate font-mono text-[10px] opacity-70 lg:inline"
                  title={snapshot.home}
                >
                  · {snapshot.home}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {isDirty && (
                <button
                  type="button"
                  onClick={() => setDraft(savedContent)}
                  className="rounded-md px-2 py-0.5 text-[10.5px] text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.07] dark:hover:text-neutral-100"
                >
                  Reset
                </button>
              )}
              <button
                type="button"
                disabled={!isDirty || saving || isOverLimit}
                onClick={() => void handleSave()}
                className="flex items-center gap-1 rounded-md bg-neutral-950 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-35 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
              >
                {saving ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Save className="h-3 w-3" />
                )}
                Save
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
