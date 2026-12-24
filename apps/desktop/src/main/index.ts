import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'path'
import { spawn, ChildProcess } from 'child_process'

let mainWindow: BrowserWindow | null = null
let daemonProcess: ChildProcess | null = null
let normalBounds = { width: 1360, height: 860 }

function startRustDaemon(): void {
  const customBin = process.env.FLOCK_DAEMON_BIN
  if (!customBin) {
    // In dev mode, users may run `pnpm dev:daemon` separately; only auto-spawn when binary path is provided.
    return
  }

  daemonProcess = spawn(customBin, [], {
    stdio: 'ignore',
    env: { ...process.env }
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: normalBounds.width,
    height: normalBounds.height,
    minWidth: 360,
    minHeight: 68,
    show: false,
    backgroundColor: '#09090b',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    vibrancy: process.platform === 'darwin' ? 'under-window' : undefined,
    visualEffectState: 'active',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      webviewTag: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

ipcMain.handle('flock:set-hud-mode', (_event, enabled: boolean) => {
  if (!mainWindow) return
  if (enabled) {
    const [w, h] = mainWindow.getSize()
    normalBounds = { width: w, height: h }
    mainWindow.setAlwaysOnTop(true, 'floating')
    mainWindow.setSize(420, 72, true)
  } else {
    mainWindow.setAlwaysOnTop(false)
    mainWindow.setSize(normalBounds.width, normalBounds.height, true)
  }
})

app.whenReady().then(() => {
  startRustDaemon()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (daemonProcess) {
    daemonProcess.kill()
    daemonProcess = null
  }
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
