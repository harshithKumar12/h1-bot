import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { LocalApiTarget } from './http.js'

/**
 * Node-only helper for the desktop shell: read the descriptor the local server
 * writes after it starts listening. Never imported by the renderer bundle.
 *
 * The descriptor contains the per-launch token, so it is read once and passed
 * straight to the bridge; it is never logged.
 */
export interface ServerDescriptor extends LocalApiTarget {
  readonly host: string
  readonly port: number
  readonly pid: number
  readonly version: string
  readonly startedAt: number
}

export function defaultDescriptorPath(): string {
  return join(homedir(), '.h1bot', 'local-server.json')
}

export function parseDescriptor(value: unknown): ServerDescriptor | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.url !== 'string' || typeof record.token !== 'string') return null
  if (record.token.length < 16) return null
  if (typeof record.host !== 'string' || typeof record.port !== 'number') return null
  return {
    url: record.url,
    token: record.token,
    host: record.host,
    port: record.port,
    pid: typeof record.pid === 'number' ? record.pid : 0,
    version: typeof record.version === 'string' ? record.version : '0.0.0',
    startedAt: typeof record.startedAt === 'number' ? record.startedAt : 0,
  }
}

export function readDescriptor(path: string = defaultDescriptorPath()): ServerDescriptor | null {
  try {
    return parseDescriptor(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return null
  }
}
