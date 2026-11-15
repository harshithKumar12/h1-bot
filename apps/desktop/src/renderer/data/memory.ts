/**
 * Desktop view of per-bot memory (M1/FB8).
 *
 * The bridge maps the local server's `/api/memory*` routes onto this interface.
 * The mock backend leaves `DesktopBackend.memory` undefined, so the work panel
 * keeps exactly its four tabs unless a live runtime reports the flag on.
 */

export type MemoryKind = 'summary' | 'fact' | 'workflow'
export type MemoryStatus = 'proposed' | 'confirmed' | 'dismissed'

export interface MemoryEntryView {
  readonly id: string
  readonly key: string
  readonly kind: MemoryKind
  readonly value: unknown
  readonly tags: readonly string[]
  readonly status?: MemoryStatus
  readonly createdAt: number
  readonly updatedAt: number
  readonly expiresAt?: number
  readonly bytes?: number
}

export interface MemoryUsageView {
  readonly entries: number
  readonly bytes: number
  readonly budgetBytes: number
}

/** `GET /api/memory`: the probe that decides whether the tab exists at all. */
export interface MemoryStatusView {
  readonly enabled: boolean
  readonly botId: string
  readonly botEnabled: boolean
  readonly usage: MemoryUsageView
  readonly entries: readonly MemoryEntryView[]
}

export interface MemoryExportView {
  readonly version: 1
  readonly botId: string
  readonly exportedAt: number
  readonly usage: MemoryUsageView
  readonly entries: readonly MemoryEntryView[]
}

export interface MemoryEdit {
  readonly key?: string
  readonly value?: unknown
  readonly tags?: readonly string[]
}

export interface MemoryClient {
  status(botId: string): Promise<MemoryStatusView>
  optIn(botId: string, enabled: boolean): Promise<{ readonly botId: string; readonly botEnabled: boolean }>
  search(botId: string, text: string, kind?: MemoryKind): Promise<readonly MemoryEntryView[]>
  update(id: string, patch: MemoryEdit): Promise<MemoryEntryView>
  remove(id: string): Promise<boolean>
  forgetAll(botId: string): Promise<number>
  exportBot(botId: string): Promise<MemoryExportView>
  workflows(botId: string): Promise<readonly MemoryEntryView[]>
  setWorkflowStatus(id: string, botId: string, action: 'confirm' | 'dismiss'): Promise<MemoryEntryView>
}

export const MEMORY_KIND_LABELS: Readonly<Record<MemoryKind, string>> = {
  summary: 'Summary',
  fact: 'Fact',
  workflow: 'Workflow',
}

export const MEMORY_STATUS_LABELS: Readonly<Record<MemoryStatus, string>> = {
  proposed: 'Proposed',
  confirmed: 'Confirmed',
  dismissed: 'Dismissed',
}

/** One bounded line of a stored JSON value, for a list row. */
export function memoryValuePreview(value: unknown, max = 160): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
