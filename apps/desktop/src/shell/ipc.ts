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
  /**
   * Preload → main (synchronous): build flags the renderer needs before its
   * first module runs, i.e. whether this is a packaged install.
   */
  appFlags: 'h1bot:app:flags',
  /** Main → renderer: updater progress. */
  updateStatus: 'h1bot:update:status',
  /** Renderer → main: check for an update now. */
  updateCheck: 'h1bot:update:check',
  /** Renderer → main: quit and install a downloaded update. */
  updateInstall: 'h1bot:update:install',
  /**
   * Preload → main (synchronous): the loopback URL + per-launch token of the
   * local server. The token never travels in a URL, a log line or an argument,
   * and the renderer only ever sees it through the preload bridge.
   */
  localServer: 'h1bot:local-server:target',
  /** Main → renderer: the local server stopped, is restarting, or is ready. */
  localServerStatus: 'h1bot:local-server:status',
  /** Renderer → main: start a fresh local server after a stop/failure. */
  localServerRestart: 'h1bot:local-server:restart',
  /** Error screen → main: write a diagnostics bundle to a file the user picks. */
  diagnosticsExport: 'h1bot:diagnostics:export',
  /** Error screen → main: the startup log lines, already redacted. */
  startupLog: 'h1bot:startup:log',
  /** Renderer → main: it could not reach the local server in a packaged build. */
  startupFailed: 'h1bot:startup:failed',
  /** Error screen → main: try the whole startup again. */
  appRelaunch: 'h1bot:app:relaunch',
} as const

export type IpcName = (typeof IPC)[keyof typeof IPC]
