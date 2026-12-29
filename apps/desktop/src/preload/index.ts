import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('flockNative', {
  platform: process.platform,
  setHudMode: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('flock:set-hud-mode', enabled),
  pickDirectory: (): Promise<string | null> =>
    ipcRenderer.invoke('flock:pick-directory'),
  openPath: (targetPath: string): Promise<string> =>
    ipcRenderer.invoke('flock:open-path', targetPath),
  setHubConnection: (serverUrl: string, token: string): Promise<void> =>
    ipcRenderer.invoke('flock:set-hub-connection', serverUrl, token)
})
