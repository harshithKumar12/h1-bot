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
// Packaged builds must not fall back to sample data; the renderer checks this
// before it decides to use the mock workspace.
const packaged = (() => {
  try {
    const info = ipcRenderer.sendSync('h1bot:app:flags')
    return info?.packaged === true
  } catch {
    return false
  }
})()
contextBridge.exposeInMainWorld('__H1BOT_PACKAGED__', packaged)

contextBridge.exposeInMainWorld('h1bot', {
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
