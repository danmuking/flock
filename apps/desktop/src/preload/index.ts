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
  onWindowActivity: (cb: (active: boolean) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, active: boolean) => {
      cb(Boolean(active))
    }
    ipcRenderer.on('flock:window-activity', handler)
    return () => {
      ipcRenderer.removeListener('flock:window-activity', handler)
    }
  },
  openFileWindow: (opts: {
    botId: string
    path: string
    title?: string
    mode?: 'preview' | 'code'
    theme?: 'light' | 'dark'
  }): Promise<{ opened: boolean; reused?: boolean }> =>
    ipcRenderer.invoke('flock:open-file-window', opts),
  toggleWindowFullscreen: (): Promise<boolean> =>
    ipcRenderer.invoke('flock:toggle-window-fullscreen'),
  onWindowFullscreen: (cb: (fullscreen: boolean) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, fs: boolean) => {
      cb(Boolean(fs))
    }
    ipcRenderer.on('flock:window-fullscreen', handler)
    return () => {
      ipcRenderer.removeListener('flock:window-fullscreen', handler)
    }
  }
})
