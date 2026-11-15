import type {
  MemoryClient,
  MemoryEdit,
  MemoryEntryView,
  MemoryExportView,
  MemoryKind,
  MemoryStatusView,
} from '../renderer/data/memory.js'
import type { LocalApiClient } from './http.js'

function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, value)
  }
  const text = search.toString()
  return text === '' ? '' : `?${text}`
}

/**
 * The local server's `/api/memory*` routes (M1/FB8). When the runtime flag is
 * off the server answers `unknown_route`, so `status` rejects and the renderer
 * leaves the work panel untouched.
 */
export class HttpMemoryClient implements MemoryClient {
  private readonly api: LocalApiClient

  constructor(api: LocalApiClient) {
    this.api = api
  }

  status(botId: string): Promise<MemoryStatusView> {
    return this.api.get(`/api/memory${query({ botId })}`)
  }

  optIn(botId: string, enabled: boolean): Promise<{ readonly botId: string; readonly botEnabled: boolean }> {
    return this.api.put('/api/memory/opt-in', { botId, enabled })
  }

  search(botId: string, text: string, kind?: MemoryKind): Promise<readonly MemoryEntryView[]> {
    return this.api.get(`/api/memory/search${query({ botId, q: text, kind })}`)
  }

  update(id: string, patch: MemoryEdit): Promise<MemoryEntryView> {
    return this.api.patch(`/api/memory/${encodeURIComponent(id)}`, { ...patch })
  }

  async remove(id: string): Promise<boolean> {
    const body = await this.api.delete<{ readonly deleted?: boolean }>(
      `/api/memory/${encodeURIComponent(id)}`,
    )
    return body?.deleted === true
  }

  async forgetAll(botId: string): Promise<number> {
    const body = await this.api.post<{ readonly deleted?: number }>('/api/memory/forget', { botId })
    return typeof body?.deleted === 'number' ? body.deleted : 0
  }

  exportBot(botId: string): Promise<MemoryExportView> {
    return this.api.get(`/api/memory/export${query({ botId })}`)
  }

  workflows(botId: string): Promise<readonly MemoryEntryView[]> {
    return this.api.get(`/api/memory/workflows${query({ botId })}`)
  }

  setWorkflowStatus(
    id: string,
    botId: string,
    action: 'confirm' | 'dismiss',
  ): Promise<MemoryEntryView> {
    return this.api.post(`/api/memory/workflows/${encodeURIComponent(id)}/${action}`, { botId })
  }
}
