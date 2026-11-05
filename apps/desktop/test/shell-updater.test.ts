import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { channelConfig } from '../src/shell/channels'
import {
  UPDATE_CHECK_INTERVAL_MS,
  createUpdater,
  safeUpdateDetail,
  shouldCheck,
  type AutoUpdaterLike,
  type UpdateStatus,
} from '../src/shell/updater'

class FakeAutoUpdater implements AutoUpdaterLike {
  autoDownload = false
  autoInstallOnAppQuit = false
  channel: string | null = null
  checks = 0
  installed = 0
  private handlers = new Map<string, Array<(...args: unknown[]) => void>>()

  on(event: string, listener: (...args: unknown[]) => void): this {
    const list = this.handlers.get(event) ?? []
    list.push(listener)
    this.handlers.set(event, list)
    return this
  }
  async checkForUpdates(): Promise<unknown> {
    this.checks += 1
    return null
  }
  quitAndInstall(): void {
    this.installed += 1
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.handlers.get(event) ?? []) listener(...args)
  }
}

describe('updater policy (K4)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('sanitises provider errors before they reach a log or the UI', () => {
    const detail = safeUpdateDetail(
      new Error('GET https://builder:pw123@updates.example/feed?token=secretvalue&x=1 failed'),
    )
    expect(detail).not.toContain('pw123')
    expect(detail).not.toContain('secretvalue')
    expect(detail).toContain('//updates.example')
    expect(safeUpdateDetail('x'.repeat(500)).length).toBe(300)
  })

  it('checks at most once per interval', () => {
    expect(shouldCheck(0, null)).toBe(true)
    expect(shouldCheck(1000, 0)).toBe(false)
    expect(shouldCheck(UPDATE_CHECK_INTERVAL_MS, 0)).toBe(true)
  })

  it('does nothing at all when updates are disabled', async () => {
    const autoUpdater = new FakeAutoUpdater()
    const statuses: UpdateStatus[] = []
    const updater = createUpdater({
      autoUpdater,
      config: channelConfig('dev'),
      enabled: false,
      onStatus: (status) => statuses.push(status),
    })
    updater.start(10)
    await vi.advanceTimersByTimeAsync(10)
    expect(await updater.checkNow()).toEqual({ state: 'none' })
    updater.install()
    expect(autoUpdater.checks).toBe(0)
    expect(autoUpdater.installed).toBe(0)
    expect(statuses).toEqual([])
  })

  it('wires the feed, checks after the delay and forwards status', async () => {
    const autoUpdater = new FakeAutoUpdater()
    const statuses: UpdateStatus[] = []
    const updater = createUpdater({
      autoUpdater,
      config: channelConfig('beta'),
      enabled: true,
      onStatus: (status) => statuses.push(status),
    })

    updater.start(10)
    expect(autoUpdater.autoDownload).toBe(true)
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true)
    expect(autoUpdater.channel).toBe('beta')
    expect(autoUpdater.checks).toBe(0)

    await vi.advanceTimersByTimeAsync(10)
    expect(autoUpdater.checks).toBe(1)

    autoUpdater.emit('checking-for-update')
    autoUpdater.emit('update-available', { version: '0.1.0' })
    autoUpdater.emit('update-not-available')
    autoUpdater.emit('update-downloaded', { version: '0.1.0' })
    autoUpdater.emit('error', new Error('boom'))
    expect(statuses).toEqual([
      { state: 'checking' },
      { state: 'available', version: '0.1.0' },
      { state: 'none' },
      { state: 'downloaded', version: '0.1.0' },
      { state: 'error', detail: 'boom' },
    ])

    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS)
    expect(autoUpdater.checks).toBe(2)

    updater.install()
    expect(autoUpdater.installed).toBe(1)
  })

  it('stops its timers', async () => {
    const autoUpdater = new FakeAutoUpdater()
    const updater = createUpdater({
      autoUpdater,
      config: channelConfig('prod'),
      enabled: true,
    })
    updater.start(10)
    updater.stop()
    await vi.advanceTimersByTimeAsync(30)
    expect(autoUpdater.checks).toBe(0)
  })

  it('reports a failed check instead of throwing', async () => {
    const autoUpdater = new FakeAutoUpdater()
    autoUpdater.checkForUpdates = async () => {
      throw new Error('https://user:pass@host/feed?token=abc')
    }
    const statuses: UpdateStatus[] = []
    const updater = createUpdater({
      autoUpdater,
      config: channelConfig('prod'),
      enabled: true,
      onStatus: (status) => statuses.push(status),
    })
    const status = await updater.checkNow()
    expect(status.state).toBe('error')
    expect(status.detail).not.toContain('pass')
    expect(statuses.at(-1)?.state).toBe('error')
  })
})
