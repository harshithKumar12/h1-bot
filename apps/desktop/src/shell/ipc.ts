/**
 * IPC names shared by the main process (`main.mjs`) and the sandboxed preload
 * (`preload.cjs`). Keeping them in one typed module means a rename cannot leave
 * a handler and its caller on different strings.
 */

export const IPC = {
  /** Renderer → main: play the native open animation and focus. */
  windowReveal: 'h1bot:window:reveal',
  /** Renderer → main: play the native close animation and hide. */
  windowDismiss: 'h1bot:window:dismiss',
  /** Renderer → main: the renderer's own close animation finished; close now. */
  windowConfirmClose: 'h1bot:window:confirm-close',
  /** Main → renderer: the OS asked to close (Alt+F4, Cmd+W, app menu). */
  windowCloseRequested: 'h1bot:window:close-requested',
  windowMinimize: 'h1bot:window:minimize',
  windowToggleMaximize: 'h1bot:window:toggle-maximize',
  /** Main → renderer: maximized state changed. */
  windowMaximized: 'h1bot:window:maximized',
  /** Main → renderer: a validated deep link arrived (queued until load). */
  deepLink: 'h1bot:deep-link',
  /** Renderer → main: resolved reduced-motion preference. */
  reducedMotion: 'h1bot:motion:reduced',
  /** Renderer → main: app version + channel for the settings/about row. */
  appInfo: 'h1bot:app:info',
  /** Main → renderer: updater progress. */
  updateStatus: 'h1bot:update:status',
  /** Renderer → main: check for an update now. */
  updateCheck: 'h1bot:update:check',
  /** Renderer → main: quit and install a downloaded update. */
  updateInstall: 'h1bot:update:install',
} as const

export type IpcName = (typeof IPC)[keyof typeof IPC]
