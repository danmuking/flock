import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  statSync,
  truncateSync
} from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { spawn, ChildProcess } from 'child_process'

const DAEMON_PORT = Number(process.env.FLOCK_PORT || 17420)
const DAEMON_HEALTH_URL = `http://127.0.0.1:${DAEMON_PORT}/health`
const FLOCK_LOG_DIR = join(homedir(), '.flock')
const FLOCK_DAEMON_LOG = join(FLOCK_LOG_DIR, 'daemon.log')
const MAX_LOG_BYTES = 5 * 1024 * 1024

let mainWindow: BrowserWindow | null = null
let daemonProcess: ChildProcess | null = null
let normalBounds = { width: 1360, height: 860 }

function openDaemonLogFd(): number | 'ignore' {
  try {
    mkdirSync(FLOCK_LOG_DIR, { recursive: true })
    if (existsSync(FLOCK_DAEMON_LOG)) {
      const size = statSync(FLOCK_DAEMON_LOG).size
      if (size > MAX_LOG_BYTES) {
        truncateSync(FLOCK_DAEMON_LOG, 0)
      }
    }
    appendFileSync(
      FLOCK_DAEMON_LOG,
      `\n=== Flock daemon starting at ${new Date().toISOString()} ===\n`
    )
    return openSync(FLOCK_DAEMON_LOG, 'a')
  } catch {
    return 'ignore'
  }
}

function resolveDaemonBinary(): string | null {
  const exe = process.platform === 'win32' ? 'flock-daemon.exe' : 'flock-daemon'
  const candidates = [
    process.env.FLOCK_DAEMON_BIN,
    join(process.resourcesPath, 'bin', exe),
    join(__dirname, '../../../../crates/flock-daemon/target/release', exe),
    join(__dirname, '../../../../crates/flock-daemon/target/debug', exe)
  ].filter((p): p is string => Boolean(p))

  for (const path of candidates) {
    if (existsSync(path)) return path
  }
  return null
}

async function isDaemonHealthy(): Promise<boolean> {
  try {
    const res = await fetch(DAEMON_HEALTH_URL, {
      signal: AbortSignal.timeout(800)
    })
    return res.ok
  } catch {
    return false
  }
}

async function ensureRustDaemon(): Promise<void> {
  if (await isDaemonHealthy()) return

  const bin = resolveDaemonBinary()
  if (!bin) return

  const logFd = openDaemonLogFd()
  daemonProcess = spawn(bin, [], {
    stdio: ['ignore', logFd, logFd],
    env: {
      ...process.env,
      FLOCK_PORT: String(DAEMON_PORT),
      RUST_LOG: process.env.RUST_LOG || 'flock_daemon=info'
    }
  })
  if (typeof logFd === 'number') {
    try {
      closeSync(logFd)
    } catch {
      // ignore close errors
    }
  }

  // Wait up to 4s for the Rust daemon to accept connections before showing the window
  for (let i = 0; i < 20; i++) {
    if (await isDaemonHealthy()) break
    await new Promise((r) => setTimeout(r, 200))
  }
}

function createWindow(): void {
  const iconPath = join(__dirname, '../../build/icon.png')
  mainWindow = new BrowserWindow({
    width: normalBounds.width,
    height: normalBounds.height,
    minWidth: 360,
    minHeight: 68,
    show: false,
    icon: existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: '#ffffff',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    trafficLightPosition:
      process.platform === 'darwin' ? { x: 14, y: 12 } : undefined,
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

  mainWindow.on('closed', () => {
    mainWindow = null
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

ipcMain.handle('flock:pick-directory', async () => {
  if (!mainWindow) return null
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
})

ipcMain.handle('flock:open-path', async (_event, targetPath: string) => {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    return 'Invalid path'
  }
  return shell.openPath(targetPath.trim())
})

app.whenReady().then(async () => {
  app.setName('Flock')
  if (process.platform === 'darwin') {
    const iconPath = join(__dirname, '../../build/icon.png')
    if (existsSync(iconPath)) {
      app.dock?.setIcon(iconPath)
    }
  }
  await ensureRustDaemon()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  if (daemonProcess) {
    daemonProcess.kill()
    daemonProcess = null
  }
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
