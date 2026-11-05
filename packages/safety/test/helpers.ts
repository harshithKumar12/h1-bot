import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * Temp folder for real filesystem tests. Prefers the harness temp dir on
 * Windows when it exists, otherwise the OS temp dir.
 */
export async function makeTempDir(prefix = 'h1bot-safety-'): Promise<string> {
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

/** Small helper: reads a plain object out of the executor's redacted output. */
export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new Error('expected an object')
  }
  return value as Record<string, unknown>
}
