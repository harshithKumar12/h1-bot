import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

/**
 * Bot workspaces are not part of the frozen `Bot` row (S4 owns that schema), so
 * the local server keeps the bot -> folder mapping beside the database. It is
 * plain JSON, written atomically, and contains no secret.
 *
 * Every path is absolute. A bot created without a folder gets one under the
 * configured workspace root; nothing outside the user's chosen folder is
 * created implicitly.
 */
export class BotWorkspaceStore {
  private readonly path: string
  private readonly defaultRoot: string
  private readonly values: Record<string, string>

  constructor(path: string, defaultRoot: string) {
    this.path = path
    this.defaultRoot = resolve(defaultRoot)
    this.values = this.read()
  }

  get(botId: string): string | null {
    return this.values[botId] ?? null
  }

  /**
   * Records an explicitly chosen folder. An empty value clears the mapping, so
   * `get(botId)` answers whether the bot has a folder of its own; the lazy
   * default under `defaultRoot` is never recorded.
   */
  set(botId: string, workspaceDir: string | null | undefined): string {
    if (workspaceDir === undefined || workspaceDir === null || workspaceDir.trim() === '') {
      delete this.values[botId]
      this.write()
      return this.resolveFor(botId, null)
    }
    const resolved = this.resolveFor(botId, workspaceDir)
    this.values[botId] = resolved
    this.write()
    return resolved
  }

  remove(botId: string): void {
    delete this.values[botId]
    this.write()
  }

  /** Resolves a requested folder; creates only the per-bot default folder. */
  resolveFor(botId: string, requested: string | null | undefined): string {
    if (requested === undefined || requested === null || requested.trim() === '') {
      const created = join(this.defaultRoot, botId)
      mkdirSync(created, { recursive: true })
      return created
    }
    const trimmed = requested.trim()
    if (!isAbsolute(trimmed)) {
      throw new Error('A bot workspace must be an absolute folder path')
    }
    return resolve(trimmed)
  }

  private read(): Record<string, string> {
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as unknown
      if (parsed === null || typeof parsed !== 'object') return {}
      const out: Record<string, string> = {}
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === 'string' && isAbsolute(value)) out[key] = value
      }
      return out
    } catch {
      return {}
    }
  }

  private write(): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(this.values, null, 2), { mode: 0o600 })
    renameSync(temporary, this.path)
  }
}
