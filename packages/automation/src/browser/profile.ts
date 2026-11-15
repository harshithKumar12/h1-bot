import { chmodSync, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { BrowserError } from './errors.js'

/**
 * One Chromium profile directory per bot (X4).
 *
 * Isolation is the whole point: the automation browser never reads the user's
 * own profile, so cookies, saved logins and extensions cannot leak in either
 * direction. A profile lives under a root the app owns, and the directory name
 * is derived from the bot id with a strict whitelist so a crafted id can never
 * escape the root.
 */
export class BrowserProfileStore {
  private readonly root: string

  constructor(root: string) {
    this.root = resolve(root)
  }

  get rootDir(): string {
    return this.root
  }

  pathFor(botId: string): string {
    const safe = safeSegment(botId)
    const dir = resolve(this.root, safe)
    if (dir !== this.root && !dir.startsWith(this.root + sep)) {
      throw new BrowserError('browser_launch_failed', 'The browser profile path escaped its root')
    }
    return dir
  }

  /** Create the profile directory with owner-only permissions. */
  ensure(botId: string): string {
    const dir = this.pathFor(botId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try {
      chmodSync(dir, 0o700)
    } catch {
      // Windows ignores POSIX modes; the directory is still under the app root.
    }
    if (!statSync(dir).isDirectory()) {
      throw new BrowserError('browser_launch_failed', 'The browser profile path is not a directory')
    }
    return dir
  }

  /** Resolve a directory that already exists; used by tests and diagnostics. */
  realPathFor(botId: string): string | null {
    const dir = this.pathFor(botId)
    try {
      return realpathSync(dir)
    } catch {
      return null
    }
  }

  /** Delete one bot's profile. Only ever called for that bot's own directory. */
  remove(botId: string): void {
    rmSync(this.pathFor(botId), { recursive: true, force: true })
  }
}

export function defaultProfileRoot(dataDir: string): string {
  return join(dataDir, 'browser-profiles')
}

function safeSegment(botId: string): string {
  const trimmed = botId.trim()
  if (trimmed === '' || trimmed === '.' || trimmed === '..') {
    throw new BrowserError('browser_launch_failed', 'A browser session needs a bot id')
  }
  const safe = trimmed.replace(/[^A-Za-z0-9._-]/g, '_')
  if (safe === '.' || safe === '..' || safe === '') {
    throw new BrowserError('browser_launch_failed', 'A browser session needs a usable bot id')
  }
  return safe
}
