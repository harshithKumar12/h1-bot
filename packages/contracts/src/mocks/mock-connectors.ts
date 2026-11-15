import type {
  ConnectorCall,
  ConnectorPort,
  ConnectorResult,
  ConnectorSpec,
  ConnectorStatus,
} from '../index.js'

export interface InMemoryConnectorOptions {
  readonly now?: () => number
  /** Script the output of a successful call; defaults to echoing tool + input. */
  readonly onCall?: (call: ConnectorCall) => unknown
}

/**
 * Contract mock (X4). Specs hold secret *names* only. `call` fails closed for an
 * unknown, disabled or unlisted tool and never touches a real network.
 */
export class InMemoryConnectors implements ConnectorPort {
  private readonly now: () => number
  private readonly onCall: (call: ConnectorCall) => unknown
  private readonly specs = new Map<string, ConnectorSpec>()
  private readonly overrides = new Map<string, ConnectorStatus>()

  constructor(options: InMemoryConnectorOptions = {}) {
    this.now = options.now ?? Date.now
    this.onCall = options.onCall ?? ((call) => ({ tool: call.tool, input: call.input }))
  }

  async list(): Promise<readonly ConnectorSpec[]> {
    return [...this.specs.values()].map((spec) => ({ ...spec }))
  }

  async get(id: string): Promise<ConnectorSpec | null> {
    const spec = this.specs.get(id)
    return spec === undefined ? null : { ...spec }
  }

  async save(spec: ConnectorSpec): Promise<ConnectorSpec> {
    if (spec.id.trim().length === 0) throw new Error('connector_id_required')
    const stored: ConnectorSpec = {
      ...spec,
      tools: [...(spec.tools ?? [])],
      secretKeys: [...(spec.secretKeys ?? [])],
    }
    this.specs.set(stored.id, stored)
    this.overrides.delete(stored.id)
    return { ...stored }
  }

  async remove(id: string): Promise<boolean> {
    this.overrides.delete(id)
    return this.specs.delete(id)
  }

  async status(id: string): Promise<ConnectorStatus> {
    const spec = this.specs.get(id)
    if (spec === undefined) {
      return {
        connectorId: id,
        state: 'error',
        tools: [],
        checkedAt: this.now(),
        lastError: 'connector_not_found',
      }
    }
    const override = this.overrides.get(id)
    if (override !== undefined) return { ...override }
    return {
      connectorId: id,
      state: spec.enabled ? 'connected' : 'disconnected',
      tools: [...(spec.tools ?? [])],
      checkedAt: this.now(),
    }
  }

  /** Test hook: make the next `status` report a specific state. */
  setStatus(status: ConnectorStatus): void {
    this.overrides.set(status.connectorId, { ...status, tools: [...status.tools] })
  }

  async call(call: ConnectorCall): Promise<ConnectorResult> {
    const at = this.now()
    const base = { connectorId: call.connectorId, tool: call.tool, at }
    const spec = this.specs.get(call.connectorId)
    if (spec === undefined) {
      return { ...base, ok: false, error: 'connector_not_found' }
    }
    if (!spec.enabled) {
      return { ...base, ok: false, error: 'connector_disabled' }
    }
    if (spec.tools !== undefined && !spec.tools.includes(call.tool)) {
      return { ...base, ok: false, error: 'tool_not_found' }
    }
    return { ...base, ok: true, output: this.onCall(call) }
  }
}
