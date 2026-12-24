import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('flockNative', {
  platform: process.platform,
  setHudMode: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('flock:set-hud-mode', enabled)
})
