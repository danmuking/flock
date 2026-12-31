import { contextBridge, ipcRenderer, webUtils } from 'electron'
import os from 'os'

contextBridge.exposeInMainWorld('flockNative', {
  platform: process.platform,
  hostname: os.hostname(),
  nodeId: process.env.FLOCK_NODE_ID || undefined,
  setHudMode: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('flock:set-hud-mode', enabled),
  pickDirectory: (): Promise<string | null> =>
    ipcRenderer.invoke('flock:pick-directory'),
  openPath: (targetPath: string): Promise<string> =>
    ipcRenderer.invoke('flock:open-path', targetPath),
  setHubConnection: (serverUrl: string, token: string): Promise<void> =>
    ipcRenderer.invoke('flock:set-hub-connection', serverUrl, token),
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  readLocalFile: (
    filePath: string
  ): Promise<{ filename: string; base64: string; size: number }> =>
    ipcRenderer.invoke('flock:read-local-file', filePath),
  openFileWindow: (opts: {
    botId: string
    filePath: string
    botName?: string
    theme?: 'light' | 'dark'
    nodeId?: string
  }): Promise<void> => ipcRenderer.invoke('flock:open-file-window', opts),
  onWindowActivity: (cb: (active: boolean) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, active: boolean) => {
      cb(Boolean(active))
    }
    ipcRenderer.on('flock:window-activity', handler)
    return () => {
      ipcRenderer.removeListener('flock:window-activity', handler)
    }
  }
})
