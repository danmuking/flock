import { useCallback } from 'react'
import type {
  FileContentResponse,
  FileSearchHit,
  FileTreeNode
} from '../types/protocol'

type ApiFetchFn = (path: string, init?: RequestInit) => Promise<Response>

/**
 * Modular workspace file API hook extracted from `useDaemon.ts`.
 * Covers tree listing, read/write/delete, rename, mkdir, and text search.
 */
export function useFilesApi(apiFetch: ApiFetchFn) {
  const fetchFileTree = useCallback(
    async (botId: string) => {
      const res = await apiFetch(`/api/bots/${botId}/files`)
      if (!res.ok) throw new Error('Failed to load workspace files')
      return (await res.json()) as FileTreeNode[]
    },
    [apiFetch]
  )

  const readFile = useCallback(
    async (botId: string, path: string) => {
      const res = await apiFetch(
        `/api/bots/${botId}/files/content?path=${encodeURIComponent(path)}`
      )
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to read file')
      }
      return (await res.json()) as FileContentResponse
    },
    [apiFetch]
  )

  const writeFile = useCallback(
    async (botId: string, path: string, content: string) => {
      const res = await apiFetch(`/api/bots/${botId}/files/content`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content })
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to save file')
      }
    },
    [apiFetch]
  )

  const deleteFile = useCallback(
    async (botId: string, path: string) => {
      const res = await apiFetch(
        `/api/bots/${botId}/files/content?path=${encodeURIComponent(path)}`,
        { method: 'DELETE' }
      )
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to delete file')
      }
    },
    [apiFetch]
  )

  const renameFile = useCallback(
    async (botId: string, from: string, to: string) => {
      const res = await apiFetch(`/api/bots/${botId}/files/rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to })
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to rename')
      }
    },
    [apiFetch]
  )

  const createDir = useCallback(
    async (botId: string, path: string) => {
      const res = await apiFetch(`/api/bots/${botId}/files/mkdir`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path })
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to create folder')
      }
    },
    [apiFetch]
  )

  const searchFiles = useCallback(
    async (botId: string, query: string, limit?: number) => {
      const params = new URLSearchParams({ q: query })
      if (typeof limit === 'number') params.set('limit', String(limit))
      const res = await apiFetch(`/api/bots/${botId}/files/search?${params}`)
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(err.error || 'Failed to search workspace')
      }
      return (await res.json()) as FileSearchHit[]
    },
    [apiFetch]
  )

  return {
    fetchFileTree,
    readFile,
    writeFile,
    deleteFile,
    renameFile,
    createDir,
    searchFiles
  }
}
