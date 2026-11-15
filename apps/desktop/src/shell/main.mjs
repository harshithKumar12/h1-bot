import { app, BrowserWindow, dialog, ipcMain, nativeTheme, session, shell } from 'electron'
import { mkdirSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { channelConfig, channelDataDir, resolveChannel, updatesAllowed } from '../../dist/shell/channels.js'
import { findDeepLink, parseDeepLink } from '../../dist/shell/deep-link.js'
import { redeemPairingCode } from '../../dist/shell/pairing.js'
import { createUpdater, safeUpdateDetail } from '../../dist/shell/updater.js'
import { createWindowMotion } from '../../dist/shell/window-motion.js'
import { IPC } from '../../dist/shell/ipc.js'
import { readBuildConfig, PACKAGED_ORIGINS } from '../../dist/shell/build-config.js'
import {
  nativeWindowControls,
  readTitleBarTheme,
  windowControlsCss,
} from '../../dist/shell/window-chrome.js'
import { RuntimeServer, RuntimeServerError } from '../../dist/shell/runtime-server.js'

/**
 * The desktop shell (S9): window, native open/close motion, deep-link hand-off,
 * the update channel, and the local runtime server.
 *
 * The server is a child process (`resources/runtime/h1bot-runtime.exe`) started
 * before the window so the renderer always has a target. Its launch token goes
 * to the renderer through the preload bridge only; it is never logged, never
 * put in a URL and never passed on a command line.
 */

const dirname = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(dirname, '..', '..')
const shellDir = path.join(appRoot, 'dist', 'shell')
const channel = resolveChannel(process.env.H1BOT_CHANNEL)
const config = channelConfig(channel, process.env)
const buildConfig = readBuildConfig(shellDir)
const titleBarTheme = readTitleBarTheme(shellDir)
/** Windows overlay, macOS inset traffic lights, or a fully page-owned frame. */
const windowControls = nativeWindowControls(process.platform, titleBarTheme)
const DEV_SERVER_URL = process.env.H1BOT_DEV_SERVER_URL ?? 'http://localhost:5273'
const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:'])
/** Development only: the runtime server is built by `bun run build:runtime`. */
const DEV_RUNTIME_ROOT = path.resolve(appRoot, 'build', 'runtime')

// The visible name is "H1bot" on every channel. Data stays per channel by
// deriving the folder from the bundle id, before the single-instance lock and
// the runtime server read `userData`.
app.setName(config.productName)
app.setPath('userData', channelDataDir(app.getPath('appData'), config))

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
/** @type {RuntimeServer | null} */
let runtime = null
/** Loopback URL + launch token while the server runs. Never logged. */
let serverTarget = null
/** Why startup failed, when it did; drives the error screen. */
let startupFailure = null
/** @type {'starting' | 'ready' | 'restarting' | 'failed'} */
let serverStatus = 'starting'

const reducedMotion = () => nativeTheme.shouldUseReducedMotion === true

function dataDir() {
  return app.getPath('userData')
}

/**
 * Tell the window what the local server is doing. The renderer blocks on
 * `restarting`/`failed` instead of talking to a dead port, and recovers when a
 * later `ready` arrives with the new target loaded.
 */
function broadcastServerStatus() {
  send(IPC.localServerStatus, { state: serverStatus })
}

/**
 * Adopt a target from the supervisor and point the window at it. The server
 * picks a new loopback port after a crash and the guard refuses the old
 * document's origin, so a replacement is only reachable after a reload.
 */
function applyServerTarget(target, reload) {
  serverTarget = target
  serverStatus = 'ready'
  send(IPC.localServer, { url: target.url, token: target.token })
  broadcastServerStatus()
  if (!reload || mainWindow === null || mainWindow.isDestroyed()) return
  // Dev loads from the Vite server; the preload picks up the live target after
  // the reload. A packaged window is served by the sidecar itself.
  void mainWindow.loadURL(app.isPackaged ? `${target.url}/` : DEV_SERVER_URL)
}

function runtimeRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'runtime')
  return DEV_RUNTIME_ROOT
}

/**
 * The built renderer the local server serves on `/`. It ships beside the asar
 * (`resources/renderer`), not inside it: the sidecar is a separate process and
 * cannot read an asar archive.
 */
function rendererRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'renderer')
  return path.join(appRoot, 'dist', 'renderer')
}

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
    // The packaged UI is served by the loopback server itself (same origin as
    // the API), so in-app navigation must not be pushed to the browser.
    if (app.isPackaged && serverTarget !== null && url.origin === new URL(serverTarget.url).origin) return true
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

function deviceLabel() {
  const name = os.hostname().trim()
  return name === '' ? 'This computer' : name.slice(0, 80)
}

function devicePlatform() {
  if (process.platform === 'darwin') return 'macos'
  if (process.platform === 'linux') return 'linux'
  return 'windows'
}

/**
 * A `h1bot://pair` hand-off is redeemed here, in the main process, through the
 * loopback runtime. The renderer is told the outcome; it never sees the code
 * being exchanged for a credential, and the website never redeems it.
 */
async function redeemDeepLink(payload) {
  if (payload.kind !== 'pair') return
  if (serverTarget === null) {
    send(IPC.deepLink, {
      ...payload,
      pairing: {
        ok: false,
        state: 'unreachable',
        code: 'local_server_unavailable',
        message: 'The app is still starting. Try again in a moment.',
      },
    })
    return
  }
  const result = await redeemPairingCode({
    target: serverTarget,
    payload,
    deviceName: deviceLabel(),
    platform: devicePlatform(),
  })
  send(IPC.deepLink, { ...payload, pairing: result })
}

function deliverDeepLink(raw) {
  const payload = parseDeepLink(raw)
  if (payload === null) return
  if (mainWindow === null || !rendererReady) {
    pendingDeepLinks.push(raw)
    return
  }
  // Redeem exactly once, when the renderer can be told the outcome. The link
  // itself only ever carries the single-use code; the device credential never
  // leaves the runtime (it lives in the OS credential store).
  void redeemDeepLink(payload)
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

/**
 * Start the local runtime server. A packaged build refuses to fall back to
 * anything: the window only opens once the loopback server answers, and a
 * failure shows the startup-error screen with a diagnostics export.
 */
async function startRuntime() {
  const instance = new RuntimeServer({
    runtimeRoot: runtimeRoot(),
    dataDir: dataDir(),
    version: app.getVersion(),
    packaged: app.isPackaged,
    controlPlaneUrl: buildConfig.controlPlaneUrl,
    websiteUrl: buildConfig.websiteUrl,
    rendererDir: rendererRoot(),
    allowedOrigins: app.isPackaged ? PACKAGED_ORIGINS : [new URL(DEV_SERVER_URL).origin, ...PACKAGED_ORIGINS],
    logger: (line) => console.warn(`[h1bot] ${line}`),
    onStopped: ({ willRestart }) => {
      // The old target is dead: do not let the renderer keep using it.
      serverTarget = null
      serverStatus = willRestart ? 'restarting' : 'failed'
      broadcastServerStatus()
    },
    onRestart: (target) => {
      // A crash restart comes back on a new port, so reload the window at it
      // once the blocking screen has covered the gap.
      applyServerTarget(target, true)
    },
    onFatal: (error) => {
      startupFailure = error
      serverStatus = 'failed'
      broadcastServerStatus()
    },
  })
  runtime = instance
  startupFailure = null
  applyServerTarget(await instance.start(), false)
  return serverTarget
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    // Windows keeps the native caption buttons over a hidden, transparent
    // overlay; macOS keeps its native traffic lights via `hiddenInset`; the
    // renderer's fake dots are hidden by the injected CSS below. Linux keeps
    // the frameless window and its own in-page controls.
    ...(windowControls.overlay
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: titleBarTheme.color,
            symbolColor: titleBarTheme.symbolColor,
            height: titleBarTheme.height,
          },
        }
      : windowControls.inset
        ? { titleBarStyle: 'hiddenInset' }
        : { frame: false }),
    backgroundColor: titleBarTheme.backgroundColor,
    title: config.productName,
    // Installed builds take the taskbar icon from the executable (electron-builder
    // `win.icon`); dev uses the generated PNG when the icon script has run.
    ...(!app.isPackaged && existsSync(path.join(appRoot, 'resources', 'taskbar.png'))
      ? { icon: path.join(appRoot, 'resources', 'taskbar.png') }
      : {}),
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

  // The page title is "H1Bot"; the product name (window, taskbar and Alt+Tab)
  // is exactly "H1bot" on every channel.
  win.on('page-title-updated', (event) => {
    event.preventDefault()
    win.setTitle(config.productName)
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, target) => {
    if (isAppUrl(target)) return
    event.preventDefault()
    openExternal(target)
  })

  win.webContents.on('dom-ready', () => {
    if (windowControls.height === 0) return
    // The window is still hidden until `ready-to-show`, so this lands before
    // the first paint and the fake dots never flash.
    void win.webContents.insertCSS(windowControlsCss(titleBarTheme))
  })

  win.webContents.on('did-finish-load', () => {
    rendererReady = true
    flushDeepLinks()
    send(IPC.reducedMotion, reducedMotion())
    // A reload during a restart arrives on a page whose subscription starts
    // after this event, so the renderer also reads the target directly; the
    // status keeps the blocking screen honest if the server stopped again.
    broadcastServerStatus()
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

  if (startupFailure !== null || (app.isPackaged && serverTarget === null)) {
    void win.loadFile(path.join(dirname, 'startup-error.html'))
  } else if (app.isPackaged) {
    // Serve the UI from the local server so the window and the API share an
    // origin: the guard refuses cross-origin calls and CORS preflights.
    void win.loadURL(`${serverTarget.url}/`)
  } else {
    void win.loadURL(DEV_SERVER_URL)
  }

  if (!app.isPackaged && process.env.H1BOT_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' })
}

/**
 * The diagnostics bundle the error screen saves. Built from the shell only:
 * the failed start log, versions, and paths. It never contains a launch token,
 * because the supervisor redacts every line it records.
 */
function diagnosticsBundle() {
  const manifestPath = path.join(runtimeRoot(), 'manifest.json')
  let manifest = null
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    manifest = null
  }
  return {
    generatedAt: new Date().toISOString(),
    app: { version: app.getVersion(), channel, packaged: app.isPackaged },
    platform: { os: process.platform, arch: process.arch, versions: process.versions },
    build: buildConfig,
    runtime: {
      root: runtimeRoot(),
      manifest,
      installed: statSafe(path.join(runtimeRoot(), 'manifest.json')),
      serverPid: runtime?.pid ?? null,
      restartAttempts: runtime?.attempts ?? 0,
    },
    failure: startupFailure === null ? null : { name: startupFailure.name, message: startupFailure.message },
    log: runtime?.log ?? '',
  }
}

function statSafe(target) {
  try {
    return statSync(target).isFile()
  } catch {
    return false
  }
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
  ipcMain.handle(IPC.appInfo, () => ({ version: app.getVersion(), channel, packaged: app.isPackaged }))
  ipcMain.on(IPC.appFlags, (event) => {
    event.returnValue = {
      packaged: app.isPackaged,
      channel,
      platform: process.platform,
      nativeWindowControls: windowControls,
      // Backwards-compatible shape for the previous preload payload.
      titleBar: { overlay: windowControls.overlay, height: windowControls.height },
    }
  })
  ipcMain.handle(IPC.updateCheck, async () => updater?.checkNow() ?? { state: 'none' })
  ipcMain.on(IPC.updateInstall, () => updater?.install())
  // Synchronous on purpose: the preload reads it before the first page script,
  // so `__H1BOT_LOCAL_SERVER__` exists before the renderer bundle runs.
  ipcMain.on(IPC.localServer, (event) => {
    event.returnValue = serverTarget === null ? null : { url: serverTarget.url, token: serverTarget.token }
  })
  // The blocking screen's Retry: a fresh supervised start that does not depend
  // on the crash backoff timer still having attempts left.
  ipcMain.handle(IPC.localServerRestart, async () => {
    if (runtime === null) return { ok: false, message: 'The local server is not available.' }
    serverStatus = 'restarting'
    broadcastServerStatus()
    try {
      const target = await runtime.restart()
      startupFailure = null
      applyServerTarget(target, true)
      return { ok: true }
    } catch (error) {
      serverStatus = 'failed'
      broadcastServerStatus()
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle(IPC.startupLog, () => runtime?.log ?? '')
  // Packaged builds never fall back to mock data: when the renderer cannot
  // reach the local server, the window is replaced by the error page.
  ipcMain.on(IPC.startupFailed, (_event, message) => {
    startupFailure = new RuntimeServerError(
      typeof message === 'string' && message !== '' ? message : 'The local server is not reachable.',
      runtime?.log ?? '',
    )
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      void mainWindow.loadFile(path.join(dirname, 'startup-error.html'))
    }
  })
  ipcMain.on(IPC.appRelaunch, () => {
    isQuitting = true
    app.relaunch()
    app.exit(0)
  })
  ipcMain.handle(IPC.diagnosticsExport, async () => {
    const bundle = JSON.stringify(diagnosticsBundle(), null, 2)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const defaultPath = path.join(app.getPath('downloads'), `h1bot-diagnostics-${stamp}.json`)
    const picked = await dialog.showSaveDialog(
      mainWindow === null ? { defaultPath } : { window: mainWindow, defaultPath },
    )
    if (picked.canceled || picked.filePath === undefined) return { saved: false }
    try {
      mkdirSync(path.dirname(picked.filePath), { recursive: true })
      writeFileSync(picked.filePath, bundle, 'utf8')
      return { saved: true, path: picked.filePath }
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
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

  // Chromium omits `Origin` on same-origin GET/HEAD requests, but the local API
  // guard requires every browser request to declare one (it is what proves the
  // request came from the app's own page). Restate the UI document's origin for
  // requests aimed at the local server; nothing else is touched, and requests to
  // any other host pass through unchanged.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders }
    if (serverTarget !== null && details.url.startsWith(`${serverTarget.url}/`)) {
      // Always restate the current origin: after a restart the window may still
      // hold the previous port in its own origin until the reload lands.
      requestHeaders.Origin = new URL(serverTarget.url).origin
    }
    callback({ requestHeaders })
  })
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
    // Stop the sidecar with the app: no orphan keeps the loopback port or the
    // instance lock (a killed app leaves a stale lock the next launch reclaims).
    void runtime?.stop()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('activate', () => {
    if (mainWindow === null) createWindow()
    else void motion?.reveal()
  })

  void app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId(config.appId)
    registerProtocol()
    hardenSession()
    registerIpc()

    try {
      await startRuntime()
    } catch (error) {
      startupFailure = error instanceof RuntimeServerError ? error : new RuntimeServerError(String(error), runtime?.log ?? '')
      console.error('[h1bot] the local server could not start')
    }

    createWindow()
    void startUpdater()

    const link = findDeepLink(process.argv)
    if (link !== null) deliverDeepLink(link)
  })

  // A crash in the main process must not leave the sidecar behind.
  app.on('will-quit', () => {
    void runtime?.stop()
  })
}
