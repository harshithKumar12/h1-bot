import { app, BrowserWindow, ipcMain, nativeTheme, session, shell } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { channelConfig, resolveChannel, updatesAllowed } from '../../dist/shell/channels.js'
import { findDeepLink, parseDeepLink } from '../../dist/shell/deep-link.js'
import { createUpdater, safeUpdateDetail } from '../../dist/shell/updater.js'
import { createWindowMotion } from '../../dist/shell/window-motion.js'
import { IPC } from '../../dist/shell/ipc.js'

/**
 * The desktop shell (S9): window, native open/close motion, deep-link hand-off
 * and the update channel. The renderer is S3's and only talks to the shell
 * through the `window.h1bot` preload bridge. No secret is read or logged here.
 */

const dirname = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(dirname, '..', '..')
const channel = resolveChannel(process.env.H1BOT_CHANNEL)
const config = channelConfig(channel, process.env)
const DEV_SERVER_URL = process.env.H1BOT_DEV_SERVER_URL ?? 'http://localhost:5273'
const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:'])

/** @type {BrowserWindow | null} */
let mainWindow = null
let rendererReady = false
let isQuitting = false
let allowWindowClose = false
let closeTimer = null
/** @type {string[]} */
let pendingDeepLinks = []
/** @type {ReturnType<typeof createWindowMotion> | null} */
let motion = null
/** @type {ReturnType<typeof createUpdater> | null} */
let updater = null

const reducedMotion = () => nativeTheme.shouldUseReducedMotion === true

function registerProtocol() {
  if (process.defaultApp && process.argv.length >= 2) {
    // `electron .` on Windows: register the entry script, not just electron.exe.
    app.setAsDefaultProtocolClient('h1bot', process.execPath, [path.resolve(process.argv[1])])
    return
  }
  app.setAsDefaultProtocolClient('h1bot')
}

function isAppUrl(target) {
  try {
    const url = new URL(target)
    if (url.protocol === 'file:') return path.normalize(fileURLToPath(url)).startsWith(appRoot)
    if (!app.isPackaged && url.origin === new URL(DEV_SERVER_URL).origin) return true
  } catch {
    return false
  }
  return false
}

function openExternal(target) {
  try {
    if (EXTERNAL_PROTOCOLS.has(new URL(target).protocol)) void shell.openExternal(target)
  } catch {
    // Ignore anything that is not a URL rather than throwing in the main process.
  }
}

function send(channelName, payload) {
  if (mainWindow === null || mainWindow.isDestroyed()) return
  mainWindow.webContents.send(channelName, payload)
}

function deliverDeepLink(raw) {
  const payload = parseDeepLink(raw)
  if (payload === null) return
  if (mainWindow === null || !rendererReady) {
    pendingDeepLinks.push(raw)
    return
  }
  send(IPC.deepLink, payload)
}

function flushDeepLinks() {
  const queued = pendingDeepLinks
  pendingDeepLinks = []
  for (const raw of queued) deliverDeepLink(raw)
}

function frameScheduler() {
  return {
    now: () => performance.now(),
    requestFrame: (callback) => setTimeout(() => callback(performance.now()), 16),
    cancelFrame: (handle) => clearTimeout(handle),
  }
}

function windowMotion() {
  if (mainWindow === null) return null
  const win = mainWindow
  return createWindowMotion({
    window: {
      isVisible: () => win.isVisible(),
      show: () => win.show(),
      focus: () => win.focus(),
      hide: () => win.hide(),
      close: () => win.close(),
      setOpacity: (opacity) => {
        if (!win.isDestroyed()) win.setOpacity(opacity)
      },
      setBounds: (bounds) => {
        if (!win.isDestroyed() && !win.isMinimized() && !win.isMaximized() && !win.isFullScreen()) {
          win.setBounds(bounds)
        }
      },
      getBounds: () => win.getBounds(),
      isMaximized: () => win.isMaximized(),
      isFullScreen: () => win.isFullScreen(),
    },
    scheduler: frameScheduler(),
    reducedMotion: () => reducedMotion(),
  })
}

async function dismissWindow() {
  if (mainWindow === null || motion === null) return
  await motion.dismiss()
  // macOS keeps the process in the Dock; Windows and Linux close with the window.
  if (process.platform !== 'darwin') {
    isQuitting = true
    app.quit()
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    frame: false,
    backgroundColor: '#2E0A0E',
    title: config.productName,
    webPreferences: {
      preload: path.join(dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  })

  mainWindow = win
  rendererReady = false
  motion = windowMotion()

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, target) => {
    if (isAppUrl(target)) return
    event.preventDefault()
    openExternal(target)
  })

  win.webContents.on('did-finish-load', () => {
    rendererReady = true
    flushDeepLinks()
    send(IPC.reducedMotion, reducedMotion())
  })

  win.on('maximize', () => send(IPC.windowMaximized, true))
  win.on('unmaximize', () => send(IPC.windowMaximized, false))
  // Keep the animation target in step with a user resize/move, but never
  // overwrite it with a mid-animation frame.
  win.on('resize', () => motion?.rememberBounds())
  win.on('move', () => motion?.rememberBounds())

  win.on('close', (event) => {
    if (allowWindowClose || isQuitting) return
    event.preventDefault()
    send(IPC.windowCloseRequested, null)
    // A hung or unresponsive renderer must not leave the window unclosable.
    closeTimer = setTimeout(() => {
      closeTimer = null
      void dismissWindow()
    }, 500)
  })

  win.on('closed', () => {
    if (closeTimer !== null) clearTimeout(closeTimer)
    closeTimer = null
    mainWindow = null
    rendererReady = false
    motion = null
  })

  win.once('ready-to-show', () => {
    void motion?.reveal()
  })

  win.on('enter-full-screen', () => send(IPC.windowMaximized, true))
  win.on('leave-full-screen', () => send(IPC.windowMaximized, win.isMaximized()))

  if (app.isPackaged) void win.loadFile(path.join(appRoot, 'dist', 'renderer', 'index.html'))
  else void win.loadURL(DEV_SERVER_URL)

  if (!app.isPackaged && process.env.H1BOT_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' })
}

function registerIpc() {
  ipcMain.on(IPC.windowReveal, () => void motion?.reveal())
  ipcMain.on(IPC.windowDismiss, () => void dismissWindow())
  ipcMain.on(IPC.windowConfirmClose, () => {
    if (closeTimer !== null) clearTimeout(closeTimer)
    closeTimer = null
    void dismissWindow()
  })
  ipcMain.on(IPC.windowMinimize, () => mainWindow?.minimize())
  ipcMain.on(IPC.windowToggleMaximize, () => {
    if (mainWindow === null) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
    send(IPC.windowMaximized, mainWindow.isMaximized())
  })
  ipcMain.handle(IPC.reducedMotion, () => reducedMotion())
  ipcMain.handle(IPC.appInfo, () => ({ version: app.getVersion(), channel }))
  ipcMain.handle(IPC.updateCheck, async () => updater?.checkNow() ?? { state: 'none' })
  ipcMain.on(IPC.updateInstall, () => updater?.install())
}

async function startUpdater() {
  const enabled =
    updatesAllowed({ channel, packaged: app.isPackaged, env: process.env }) && config.updateUrl !== null
  if (!enabled) return

  try {
    const { autoUpdater } = await import('electron-updater')
    const instance = createUpdater({
      autoUpdater,
      config,
      enabled,
      onStatus: (status) => send(IPC.updateStatus, status),
    })
    instance.start()
    updater = instance
  } catch (error) {
    // A missing updater dependency disables updates; it never blocks the window.
    console.warn('[h1bot] updater unavailable:', safeUpdateDetail(error))
  }
}

function hardenSession() {
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write')
  })
  session.defaultSession.setPermissionCheckHandler(
    (_contents, permission) => permission === 'clipboard-sanitized-write',
  )
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (mainWindow !== null) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      void motion?.reveal()
    }
    const link = findDeepLink(argv)
    if (link !== null) deliverDeepLink(link)
  })

  // macOS delivers the URL here instead of argv.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (mainWindow !== null) void motion?.reveal()
    deliverDeepLink(url)
  })

  app.on('before-quit', () => {
    isQuitting = true
    allowWindowClose = true
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('activate', () => {
    if (mainWindow === null) createWindow()
    else void motion?.reveal()
  })

  void app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId(config.appId)
    registerProtocol()
    hardenSession()
    registerIpc()
    createWindow()
    void startUpdater()

    const link = findDeepLink(process.argv)
    if (link !== null) deliverDeepLink(link)
  })
}
