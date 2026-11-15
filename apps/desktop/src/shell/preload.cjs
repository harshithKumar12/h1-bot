/**
 * Sandboxed preload: the only surface the renderer gets. It forwards the shell
 * features S9 owns (native window motion, deep-link hand-off, update status) and
 * the handle to the local runtime server, and nothing else — no Node, no
 * filesystem, no secrets beyond the launch token the shell already holds.
 *
 * Channel strings must stay in sync with `src/shell/ipc.ts`; `test/shell-ipc.test.ts`
 * reads this file and fails when one drifts.
 */
const { contextBridge, ipcRenderer } = require('electron')

const subscribe = (channel) => (listener) => {
  if (typeof listener !== 'function') return () => undefined
  const wrapped = (_event, payload) => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => ipcRenderer.removeListener(channel, wrapped)
}

/**
 * The local server handle, read synchronously: a preload runs before any page
 * script, so the global exists before the renderer's first module and the token
 * never touches a URL, a log line or an argument list.
 */
const readServer = () => {
  try {
    const value = ipcRenderer.sendSync('h1bot:local-server:target')
    if (value && typeof value.url === 'string' && typeof value.token === 'string') return value
  } catch {
    // No server: the renderer shows the shell's startup-error screen.
  }
  return null
}

const server = readServer()
if (server !== null) {
  contextBridge.exposeInMainWorld('__H1BOT_LOCAL_SERVER__', { url: server.url, token: server.token })
}

/**
 * Build flags the renderer needs before its first module: whether this is a
 * packaged install, the OS, and how much space the native window controls take.
 * Read synchronously so a renderer can reserve the strip and set its own drag
 * region without waiting for an async call.
 */
const flags = (() => {
  try {
    const value = ipcRenderer.sendSync('h1bot:app:flags')
    if (value !== null && typeof value === 'object') return value
  } catch {
    // No shell (browser dev server): behave like a packaged=false renderer.
  }
  return null
})()
const packaged = flags?.packaged === true
const platform = typeof flags?.platform === 'string' ? flags.platform : 'unknown'
const nativeWindowControls = {
  // Windows: the OS draws minimise/maximise/close in a transparent overlay.
  overlay: flags?.nativeWindowControls?.overlay === true,
  // macOS: the OS draws the traffic lights over the page (`hiddenInset`).
  inset: flags?.nativeWindowControls?.inset === true,
  // Height of the strip the page must keep clear; 0 when the page owns it.
  height:
    typeof flags?.nativeWindowControls?.height === 'number' ? flags.nativeWindowControls.height : 0,
}
const titleBar = { overlay: nativeWindowControls.overlay, height: nativeWindowControls.height }
contextBridge.exposeInMainWorld('__H1BOT_PACKAGED__', packaged)
contextBridge.exposeInMainWorld('__H1BOT_PLATFORM__', platform)
contextBridge.exposeInMainWorld('__H1BOT_NATIVE_WINDOW_CONTROLS__', nativeWindowControls)
contextBridge.exposeInMainWorld('__H1BOT_TITLEBAR__', titleBar)

// Native window controls live in the strip the main process reserved. The
// injected stylesheet clears the top `height` px; this strip is what the user
// can actually drag the window by. It is inert DOM (no listeners).
function addDragStrip() {
  if (document.body === null || document.getElementById('h1bot-titlebar-drag') !== null) return
  const strip = document.createElement('div')
  strip.id = 'h1bot-titlebar-drag'
  strip.setAttribute('aria-hidden', 'true')
  document.body.appendChild(strip)
}

if (nativeWindowControls.height > 0) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', addDragStrip, { once: true })
  } else {
    addDragStrip()
  }
}

contextBridge.exposeInMainWorld('h1bot', {
  platform,
  nativeWindowControls,
  titleBar,
  version: () => ipcRenderer.invoke('h1bot:app:info'),
  window: {
    reveal: () => ipcRenderer.send('h1bot:window:reveal'),
    dismiss: () => ipcRenderer.send('h1bot:window:dismiss'),
    confirmClose: () => ipcRenderer.send('h1bot:window:confirm-close'),
    minimize: () => ipcRenderer.send('h1bot:window:minimize'),
    toggleMaximize: () => ipcRenderer.send('h1bot:window:toggle-maximize'),
    onCloseRequested: subscribe('h1bot:window:close-requested'),
    onMaximized: subscribe('h1bot:window:maximized'),
  },
  motion: {
    reduced: () => ipcRenderer.invoke('h1bot:motion:reduced'),
  },
  deepLink: {
    onOpen: subscribe('h1bot:deep-link'),
  },
  updates: {
    status: subscribe('h1bot:update:status'),
    check: () => ipcRenderer.invoke('h1bot:update:check'),
    install: () => ipcRenderer.send('h1bot:update:install'),
  },
  /**
   * The local server handle, read live rather than once at preload time: after a
   * crash the supervisor starts a replacement on a new port, and the renderer
   * must be able to ask for the current target instead of the dead one.
   */
  localServer: {
    get: () => readServer(),
    status: subscribe('h1bot:local-server:status'),
    restart: () => ipcRenderer.invoke('h1bot:local-server:restart'),
  },
  startup: {
    /** Redacted log lines from the last failed server start. */
    log: () => ipcRenderer.invoke('h1bot:startup:log'),
    relaunch: () => ipcRenderer.send('h1bot:app:relaunch'),
    failed: (message) => ipcRenderer.send('h1bot:startup:failed', String(message)),
  },
  diagnostics: {
    /** Writes a diagnostics bundle to a file the user picks. */
    export: () => ipcRenderer.invoke('h1bot:diagnostics:export'),
  },
})
