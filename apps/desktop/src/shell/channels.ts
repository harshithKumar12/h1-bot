/**
 * Release channels (K4). One vocabulary shared by the electron-builder config,
 * the main process and the updater: `dev` packages every commit, `beta` is the
 * opt-in preview and `prod` is what the website's download links serve.
 *
 * Nothing here phones home on its own: `updateUrl` is only read when the
 * packaged app asks for updates (`shouldCheckForUpdates`).
 */
import path from 'node:path'

export type ReleaseChannel = 'dev' | 'beta' | 'prod'

export interface ChannelConfig {
  readonly channel: ReleaseChannel
  /** Bundle id / Windows AppUserModelId. Never contains a user or secret. */
  readonly appId: string
  readonly productName: string
  /** Generic update feed root. `null` disables the updater for that channel. */
  readonly updateUrl: string | null
  /** electron-updater channel name written to app-update.yml. */
  readonly updateChannel: string
}

export interface ChannelEnv {
  readonly H1BOT_UPDATE_URL?: string
  readonly H1BOT_UPDATES?: string
}

/** Placeholder feed host; the release workflow mirrors artifacts there (K5). */
export const DEFAULT_UPDATE_BASE_URL = 'https://updates.h1bot.app'

const CHANNELS: Readonly<Record<ReleaseChannel, Omit<ChannelConfig, 'updateUrl'>>> = {
  // The visible product name is identical on every channel: "H1bot". Channels
  // differ only by bundle id (and therefore the per-user data folder the shell
  // derives from it), never by a "Dev"/"Beta" suffix in a shortcut or title.
  dev: {
    channel: 'dev',
    appId: 'ai.h1bot.desktop.dev',
    productName: 'H1bot',
    updateChannel: 'dev',
  },
  beta: {
    channel: 'beta',
    appId: 'ai.h1bot.desktop.beta',
    productName: 'H1bot',
    updateChannel: 'beta',
  },
  prod: {
    channel: 'prod',
    appId: 'ai.h1bot.desktop',
    productName: 'H1bot',
    updateChannel: 'stable',
  },
}

/**
 * `H1BOT_CHANNEL` accepts the channel names plus the two spellings release
 * tooling tends to use. Anything else is a development build, never `prod`.
 */
export function resolveChannel(raw: string | undefined): ReleaseChannel {
  const value = raw?.trim().toLowerCase()
  if (value === 'dev' || value === 'beta' || value === 'prod') return value
  if (value === 'latest' || value === 'stable') return 'prod'
  return 'dev'
}

export function channelConfig(channel: ReleaseChannel, env: ChannelEnv = {}): ChannelConfig {
  const base = CHANNELS[channel]
  const override = env.H1BOT_UPDATE_URL?.trim()
  const updateUrl =
    override !== undefined && override !== '' ? override : `${DEFAULT_UPDATE_BASE_URL}/${base.channel}`
  return { ...base, updateUrl }
}

/**
 * Per-channel per-user data folder. Derived from the bundle id so dev, beta and
 * prod can run side by side without sharing a database, lock file or token; it
 * is a filesystem path, never a user-visible name.
 */
export function channelDataDir(appDataPath: string, config: ChannelConfig): string {
  return path.join(appDataPath, config.appId)
}

/**
 * Updates are for installed builds only. A dev build (or an explicit
 * `H1BOT_UPDATES=0`) never checks; CI can force them on with `H1BOT_UPDATES=1`
 * to smoke-test a pre-release package without changing its channel.
 */
export function updatesAllowed(input: {
  readonly channel: ReleaseChannel
  readonly packaged: boolean
  readonly env?: ChannelEnv
}): boolean {
  const flag = input.env?.H1BOT_UPDATES?.trim().toLowerCase()
  if (flag === '0' || flag === 'false' || flag === 'off') return false
  if (flag === '1' || flag === 'true' || flag === 'on') return true
  return input.packaged && input.channel !== 'dev'
}
