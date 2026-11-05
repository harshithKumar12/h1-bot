/**
 * Update policy and wiring (K4).
 *
 * `electron-updater` is injected so this module stays a plain, testable unit and
 * the packaged app can start without it (a missing dependency disables updates
 * instead of crashing the window). The feed comes from `channelConfig`; nothing
 * here reads a secret, and the version stays whatever the package says (0.0.0
 * until the release owner bumps it).
 */

import type { ChannelConfig } from './channels.js'

export const UPDATE_FIRST_CHECK_DELAY_MS = 10_000
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

export type UpdateState = 'checking' | 'available' | 'none' | 'downloaded' | 'error'

export interface UpdateStatus {
  readonly state: UpdateState
  readonly version?: string
  /** Provider/network message, already stripped of any URL credentials. */
  readonly detail?: string
}

export interface AutoUpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  channel: string | null
  on(event: string, listener: (...args: unknown[]) => void): unknown
  checkForUpdates(): Promise<unknown>
  quitAndInstall(): void
}

export interface UpdaterOptions {
  readonly autoUpdater: AutoUpdaterLike
  readonly config: ChannelConfig
  readonly enabled: boolean
  readonly onStatus?: (status: UpdateStatus) => void
}

export interface Updater {
  /** First check after `delayMs`, then every `intervalMs` while the app runs. */
  start(delayMs?: number): void
  checkNow(): Promise<UpdateStatus>
  install(): void
  stop(): void
}

/** Removes `user:password@` and query strings from a provider error. */
export function safeUpdateDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message
    .replace(/\/\/[^/@\s]+@/g, '//')
    .replace(/([?&][^=\s]+)=[^&\s]*/g, '$1=…')
    .slice(0, 300)
}

export function shouldCheck(now: number, lastCheckedAt: number | null, intervalMs = UPDATE_CHECK_INTERVAL_MS): boolean {
  return lastCheckedAt === null || now - lastCheckedAt >= intervalMs
}

export function createUpdater(options: UpdaterOptions): Updater {
  const { autoUpdater, config, enabled, onStatus } = options
  let timer: ReturnType<typeof setInterval> | null = null
  let lastCheckedAt: number | null = null
  let firstTimer: ReturnType<typeof setTimeout> | null = null

  const report = (status: UpdateStatus): void => {
    onStatus?.(status)
  }

  const bind = (): void => {
    autoUpdater.on('checking-for-update', () => report({ state: 'checking' }))
    autoUpdater.on('update-available', (info) => {
      report({ state: 'available', version: versionOf(info) })
    })
    autoUpdater.on('update-not-available', () => report({ state: 'none' }))
    autoUpdater.on('update-downloaded', (info) => {
      report({ state: 'downloaded', version: versionOf(info) })
    })
    autoUpdater.on('error', (error) => report({ state: 'error', detail: safeUpdateDetail(error) }))
  }

  const checkNow = async (): Promise<UpdateStatus> => {
    if (!enabled) return { state: 'none' }
    lastCheckedAt = Date.now()
    try {
      await autoUpdater.checkForUpdates()
      return { state: 'checking' }
    } catch (error) {
      const status: UpdateStatus = { state: 'error', detail: safeUpdateDetail(error) }
      report(status)
      return status
    }
  }

  return {
    start(delayMs = UPDATE_FIRST_CHECK_DELAY_MS) {
      if (!enabled) return
      autoUpdater.autoDownload = true
      autoUpdater.autoInstallOnAppQuit = true
      autoUpdater.channel = config.updateChannel
      bind()
      firstTimer = setTimeout(() => {
        void checkNow()
        timer = setInterval(() => {
          if (shouldCheck(Date.now(), lastCheckedAt)) void checkNow()
        }, UPDATE_CHECK_INTERVAL_MS)
      }, delayMs)
    },

    checkNow,

    install() {
      if (!enabled) return
      autoUpdater.quitAndInstall()
    },

    stop() {
      if (firstTimer !== null) clearTimeout(firstTimer)
      if (timer !== null) clearInterval(timer)
      firstTimer = null
      timer = null
    },
  }
}

function versionOf(info: unknown): string | undefined {
  if (typeof info !== 'object' || info === null) return undefined
  const version = (info as { version?: unknown }).version
  return typeof version === 'string' ? version : undefined
}
