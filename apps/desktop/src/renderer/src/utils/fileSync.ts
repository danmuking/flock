export interface FileSyncMessage {
  type: 'file-saved'
  botId: string
  path: string
  ts: number
}

const CHANNEL_NAME = 'flock:file-sync'

function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^\/+/, '')
}

/**
 * Broadcasts that a workspace file was saved so other windows/viewers showing
 * the same `(botId, path)` can refresh automatically.
 */
export function notifyFileSaved(botId: string, path: string): void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return
  }
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME)
    const msg: FileSyncMessage = {
      type: 'file-saved',
      botId,
      path: normalizePath(path),
      ts: Date.now()
    }
    channel.postMessage(msg)
    channel.close()
  } catch {
    // Ignore environments where BroadcastChannel is unavailable/blocked
  }
}

/**
 * Subscribes to cross-window save notifications matching `botId` and `path`.
 */
export function subscribeFileSaved(
  botId: string,
  path: string,
  onSaved: (msg: FileSyncMessage) => void
): () => void {
  if (
    typeof window === 'undefined' ||
    typeof BroadcastChannel === 'undefined' ||
    !botId ||
    !path
  ) {
    return () => {}
  }
  const targetPath = normalizePath(path)
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME)
    const handler = (event: MessageEvent<unknown>) => {
      const data = event.data as Partial<FileSyncMessage> | null
      if (
        !data ||
        data.type !== 'file-saved' ||
        data.botId !== botId ||
        typeof data.path !== 'string'
      ) {
        return
      }
      if (normalizePath(data.path) === targetPath) {
        onSaved(data as FileSyncMessage)
      }
    }
    channel.addEventListener('message', handler)
    return () => {
      channel.removeEventListener('message', handler)
      channel.close()
    }
  } catch {
    return () => {}
  }
}

export function isGeneratingFileError(message: string | null | undefined): boolean {
  if (!message) return false
  return /file not found:|still be generating/i.test(message)
}
