import { mkdtemp, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import type { DbExecutor, DbValue } from '../src/index.js'

/**
 * Temp folder for real filesystem tests. Prefers the harness temp dir on
 * Windows when it exists, otherwise the OS temp dir.
 */
export async function makeTempDir(prefix = 'h1bot-sandbox-'): Promise<string> {
  const preferred = process.platform === 'win32' ? 'D:\\Temp\\opencode' : undefined
  const base = preferred ?? os.tmpdir()
  let root: string
  try {
    root = await mkdtemp(path.join(base, prefix))
  } catch {
    root = await mkdtemp(path.join(os.tmpdir(), prefix))
  }
  return root
}

export async function removeTempDir(target: string): Promise<void> {
  await rm(target, { recursive: true, force: true, maxRetries: 3 })
}

/**
 * Directory link used by the symlink tests. Windows junctions need no admin
 * rights, so the tests still run on a normal developer machine.
 */
export async function makeDirLink(target: string, linkPath: string): Promise<boolean> {
  try {
    await symlink(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
    return true
  } catch {
    return false
  }
}

/** Adapts Bun's driver to the runtime-shaped `DbExecutor` the stores take. */
export class BunExecutor implements DbExecutor {
  constructor(private readonly db: Database) {}

  run(sql: string, params: readonly DbValue[] = []): number {
    return this.db
      .prepare(sql)
      .run(...(params as DbValue[]))
      .changes
  }

  get<T>(sql: string, params: readonly DbValue[] = []): T | undefined {
    const row = this.db.prepare(sql).get(...(params as DbValue[]))
    return row === null ? undefined : (row as T | undefined)
  }

  all<T>(sql: string, params: readonly DbValue[] = []): T[] {
    return this.db.prepare(sql).all(...(params as DbValue[])) as T[]
  }
}
