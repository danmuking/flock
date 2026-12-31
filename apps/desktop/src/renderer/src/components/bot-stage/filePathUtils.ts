import type { DeviceNode } from '../../types/protocol'

function matchesOs(nodeOs: string, nativePlatform: string): boolean {
  const os = nodeOs.toLowerCase()
  if (!nativePlatform) return false
  if (nativePlatform === 'darwin') return os === 'darwin' || os === 'macos'
  if (nativePlatform === 'win32') return os === 'win32' || os === 'windows'
  return os === nativePlatform
}

/**
 * Resolves the exact Flock node ID for the user's local machine so inserted
 * oversized file paths (`[node:<id>] /abs/path`) route to the right device.
 *
 * Priority:
 * 1. Explicit `FLOCK_NODE_ID` exposed by Electron preload.
 * 2. Matching online node whose `id` or `name` equals/contains local `hostname`.
 * 3. `is_local` node with matching OS.
 * 4. First `online` node with matching OS (remote Hub + local MacBook).
 * 5. Any `is_local` node, or `local-<platform>` / `local`.
 */
export function resolveSourceNodeId(nodes: DeviceNode[]): string {
  const nativeNodeId = window.flockNative?.nodeId?.trim() ?? ''
  if (nativeNodeId) {
    const exact = nodes.find((n) => n.id === nativeNodeId)
    return exact ? exact.id : nativeNodeId
  }

  const rawHost = window.flockNative?.hostname?.trim().toLowerCase() ?? ''
  const shortHost = rawHost.replace(/\.local$/i, '').split('.')[0] ?? ''
  if (shortHost) {
    const hostMatch = nodes.find((n) => {
      const id = n.id.toLowerCase()
      const name = n.name.toLowerCase()
      return (
        id === rawHost ||
        id === shortHost ||
        name === rawHost ||
        name === shortHost ||
        id.includes(shortHost) ||
        name.includes(shortHost)
      )
    })
    if (hostMatch) return hostMatch.id
  }

  const nativePlatform = window.flockNative?.platform?.toLowerCase() ?? ''
  const localSameOs = nodes.find(
    (n) => n.is_local && matchesOs(n.os, nativePlatform)
  )
  if (localSameOs) return localSameOs.id

  const onlineSameOs = nodes.find(
    (n) => n.online && matchesOs(n.os, nativePlatform)
  )
  if (onlineSameOs) return onlineSameOs.id

  const anyLocal = nodes.find((n) => n.is_local)
  if (anyLocal) return anyLocal.id

  if (nativePlatform) return `local-${nativePlatform}`
  return 'local'
}

export function formatTaggedLocalFilePath(
  sourceNodeId: string,
  rawPath: string
): string {
  const trimmed = rawPath.trim()
  const quoted = /\s/.test(trimmed)
    ? `"${trimmed.replace(/"/g, '\\"')}"`
    : trimmed
  return `[node:${sourceNodeId}] ${quoted}`
}
