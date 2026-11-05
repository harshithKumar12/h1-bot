/**
 * Sandboxed preload: the only surface the renderer gets. It forwards the shell
 * features S9 owns (native window motion, deep-link hand-off, update status)
 * and nothing else — no Node, no filesystem, no secrets.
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
})
