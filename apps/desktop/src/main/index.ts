import { app, BrowserWindow, dialog, ipcMain, screen, shell } from 'electron'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  truncateSync,
  writeFileSync
} from 'fs'
import { homedir } from 'os'
import { basename, join } from 'path'
import { spawn, ChildProcess } from 'child_process'

const DAEMON_PORT = Number(process.env.FLOCK_PORT || 17420)
const DAEMON_HEALTH_URL = `http://127.0.0.1:${DAEMON_PORT}/health`
const FLOCK_LOG_DIR = join(homedir(), '.flock')
const FLOCK_DAEMON_LOG = join(FLOCK_LOG_DIR, 'daemon.log')
const FLOCK_CONNECTION_FILE = join(FLOCK_LOG_DIR, 'connection.json')
const MAX_LOG_BYTES = 5 * 1024 * 1024

interface HubConnectionConfig {
  serverUrl: string
  authToken: string
}

let mainWindow: BrowserWindow | null = null
const previewWindows = new Map<string, BrowserWindow>()
let daemonProcess: ChildProcess | null = null
let activeHubKey: string | null = null
let normalBounds = { width: 1360, height: 860 }

function isRemoteHubUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    return (
      host !== '127.0.0.1' &&
      host !== 'localhost' &&
      host !== '::1' &&
      host !== '[::1]' &&
      host !== '0.0.0.0'
    )
  } catch {
    return false
  }
}

function readSavedHubConnection(): HubConnectionConfig {
  try {
    if (!existsSync(FLOCK_CONNECTION_FILE)) {
      return { serverUrl: '', authToken: '' }
    }
    const parsed = JSON.parse(readFileSync(FLOCK_CONNECTION_FILE, 'utf8'))
    return {
      serverUrl: typeof parsed?.serverUrl === 'string' ? parsed.serverUrl.trim() : '',
      authToken: typeof parsed?.authToken === 'string' ? parsed.authToken.trim() : ''
    }
  } catch {
    return { serverUrl: '', authToken: '' }
  }
}

function saveHubConnection(cfg: HubConnectionConfig): void {
  try {
    mkdirSync(FLOCK_LOG_DIR, { recursive: true })
    writeFileSync(
      FLOCK_CONNECTION_FILE,
      JSON.stringify(
        {
          serverUrl: cfg.serverUrl.trim(),
          authToken: cfg.authToken.trim()
        },
        null,
        2
      ),
      'utf8'
    )
  } catch {
    // ignore write failures
  }
}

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
    process.platform === 'darwin'
      ? join(process.resourcesPath, 'bin', 'Flock.app', 'Contents', 'MacOS', exe)
      : undefined,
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
      signal: AbortSignal.timeout(300)
    })
    return res.ok
  } catch {
    return false
  }
}

function computeHubKey(cfg: HubConnectionConfig): string {
  return isRemoteHubUrl(cfg.serverUrl)
    ? `${cfg.serverUrl.trim()}|${cfg.authToken.trim()}`
    : 'local'
}

async function stopManagedDaemon(): Promise<void> {
  if (!daemonProcess) return
  const proc = daemonProcess
  daemonProcess = null
  try {
    proc.kill('SIGTERM')
  } catch {
    return
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 1500)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

async function ensureRustDaemon(
  hubCfg: HubConnectionConfig = readSavedHubConnection(),
  forceRestart = false
): Promise<void> {
  const desiredKey = computeHubKey(hubCfg)
  if (!forceRestart && activeHubKey === desiredKey && (await isDaemonHealthy())) {
    return
  }
  if (!forceRestart && activeHubKey === null && desiredKey === 'local' && (await isDaemonHealthy())) {
    activeHubKey = 'local'
    return
  }

  const bin = resolveDaemonBinary()
  if (!bin) return

  if (daemonProcess && (forceRestart || activeHubKey !== desiredKey)) {
    await stopManagedDaemon()
  }

  const args: string[] = ['serve', '--host', '127.0.0.1', '--port', String(DAEMON_PORT)]
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FLOCK_PORT: String(DAEMON_PORT),
    RUST_LOG: process.env.RUST_LOG || 'flock_daemon=info'
  }
  if (isRemoteHubUrl(hubCfg.serverUrl)) {
    args.push('--hub', hubCfg.serverUrl.trim())
    env.FLOCK_HUB_URL = hubCfg.serverUrl.trim()
    if (hubCfg.authToken.trim()) {
      args.push('--hub-token', hubCfg.authToken.trim())
      env.FLOCK_HUB_TOKEN = hubCfg.authToken.trim()
    }
  } else {
    delete env.FLOCK_HUB_URL
    delete env.FLOCK_HUB_TOKEN
  }

  const logFd = openDaemonLogFd()
  daemonProcess = spawn(bin, args, {
    stdio: ['ignore', logFd, logFd],
    env
  })
  activeHubKey = desiredKey
  if (typeof logFd === 'number') {
    try {
      closeSync(logFd)
    } catch {
      // ignore close errors
    }
  }

  // Poll aggressively (25ms intervals, up to 4s) so the daemon is ready as soon as it binds
  for (let i = 0; i < 160; i++) {
    if (await isDaemonHealthy()) break
    await new Promise((r) => setTimeout(r, 25))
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
    // Do NOT enable macOS `vibrancy` with `visualEffectState: 'active'` on an opaque window:
    // WindowServer attaches an NSVisualEffectView behind the whole Chromium surface and
    // re-blurs on every Mission Control (three-finger swipe up) frame, causing severe jank.
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      backgroundThrottling: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  const emitWindowActivity = (active: boolean) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('flock:window-activity', active)
  }
  mainWindow.on('blur', () => emitWindowActivity(false))
  mainWindow.on('hide', () => emitWindowActivity(false))
  mainWindow.on('minimize', () => emitWindowActivity(false))
  mainWindow.on('focus', () => emitWindowActivity(true))
  mainWindow.on('show', () => emitWindowActivity(true))
  mainWindow.on('restore', () => emitWindowActivity(true))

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
  const target = targetPath.trim()
  if (!existsSync(target)) {
    return `FILE_NOT_LOCAL:${target}`
  }
  return shell.openPath(target)
})

ipcMain.handle(
  'flock:set-hub-connection',
  async (_event, serverUrl: string, token: string) => {
    const cfg: HubConnectionConfig = {
      serverUrl: typeof serverUrl === 'string' ? serverUrl.trim() : '',
      authToken: typeof token === 'string' ? token.trim() : ''
    }
    saveHubConnection(cfg)
    const desiredKey = computeHubKey(cfg)
    if (desiredKey !== activeHubKey) {
      await ensureRustDaemon(cfg, true)
    }
  }
)

ipcMain.handle('flock:read-local-file', async (_event, filePath: string) => {
  const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('Invalid file path')
  }
  const target = filePath.trim()
  if (!existsSync(target)) {
    throw new Error(`File not found: ${basename(target)}`)
  }
  const st = statSync(target)
  if (st.isDirectory()) {
    throw new Error(`Cannot attach folder "${basename(target)}" as a file`)
  }
  if (st.size === 0) {
    throw new Error(`"${basename(target)}" is empty`)
  }
  if (st.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`"${basename(target)}" exceeds 10 MB limit`)
  }
  const buf = readFileSync(target)
  return {
    filename: basename(target),
    base64: buf.toString('base64'),
    size: buf.byteLength
  }
})

interface OpenFileWindowOptions {
  botId: string
  path: string
  title?: string
  mode?: 'preview' | 'code'
  theme?: 'light' | 'dark'
}

ipcMain.handle(
  'flock:open-file-window',
  (_event, opts: OpenFileWindowOptions) => {
    const botId = typeof opts?.botId === 'string' ? opts.botId.trim() : ''
    const filePath = typeof opts?.path === 'string' ? opts.path.trim() : ''
    if (!botId || !filePath) {
      return { opened: false }
    }

    const key = `${botId}::${filePath}`
    const existing = previewWindows.get(key)
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
      return { opened: true, reused: true }
    }

    const display =
      mainWindow && !mainWindow.isDestroyed()
        ? screen.getDisplayMatching(mainWindow.getBounds())
        : screen.getPrimaryDisplay()
    const workArea = display.workArea
    const width = Math.min(1360, Math.max(720, workArea.width - 80))
    const height = Math.min(920, Math.max(520, workArea.height - 80))
    const x = Math.round(workArea.x + (workArea.width - width) / 2)
    const y = Math.round(workArea.y + (workArea.height - height) / 2)
    const iconPath = join(__dirname, '../../build/icon.png')
    const isDark = opts?.theme === 'dark'
    const windowTitle = opts?.title?.trim() || `${basename(filePath)} — Flock`

    const win = new BrowserWindow({
      width,
      height,
      x,
      y,
      minWidth: 560,
      minHeight: 400,
      show: false,
      title: windowTitle,
      fullscreenable: true,
      icon: existsSync(iconPath) ? iconPath : undefined,
      backgroundColor: isDark ? '#09090B' : '#ffffff',
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      trafficLightPosition:
        process.platform === 'darwin' ? { x: 14, y: 12 } : undefined,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false,
        backgroundThrottling: true
      }
    })

    previewWindows.set(key, win)

    win.on('ready-to-show', () => {
      if (!win.isDestroyed()) win.show()
    })
    win.on('enter-full-screen', () => {
      if (!win.isDestroyed()) {
        win.webContents.send('flock:window-fullscreen', true)
      }
    })
    win.on('leave-full-screen', () => {
      if (!win.isDestroyed()) {
        win.webContents.send('flock:window-fullscreen', false)
      }
    })
    win.on('closed', () => {
      previewWindows.delete(key)
    })

    const params = new URLSearchParams({ botId, path: filePath })
    if (opts?.mode === 'code' || opts?.mode === 'preview') {
      params.set('mode', opts.mode)
    }
    if (opts?.theme === 'dark' || opts?.theme === 'light') {
      params.set('theme', opts.theme)
    }
    const hash = `/file-viewer?${params.toString()}`

    if (process.env.ELECTRON_RENDERER_URL) {
      const base = process.env.ELECTRON_RENDERER_URL.replace(/#.*$/, '')
      void win.loadURL(`${base}#${hash}`)
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'), { hash })
    }

    return { opened: true, reused: false }
  }
)

ipcMain.handle('flock:toggle-window-fullscreen', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return false
  const next = !win.isFullScreen()
  win.setFullScreen(next)
  return next
})

if (
  process.platform === 'darwin' &&
  process.env.FLOCK_DISABLE_MAC_OCCLUSION !== '1'
) {
  app.commandLine.appendSwitch('enable-features', 'MacWebContentsOcclusion')
}

app.whenReady().then(async () => {
  app.setName('Flock')
  if (process.platform === 'darwin') {
    const iconPath = join(__dirname, '../../build/icon.png')
    if (existsSync(iconPath)) {
      app.dock?.setIcon(iconPath)
    }
  }
  // Start the Rust daemon in parallel with opening the window so the splash renders at t=0ms
  void ensureRustDaemon()
  createWindow()

  app.on('activate', () => {
    if (!mainWindow) createWindow()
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
