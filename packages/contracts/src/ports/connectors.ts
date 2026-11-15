/**
 * Connectors (X4/M1): the named, user-configured ways a bot reaches an outside
 * system — an MCP server, a plain HTTP API or a local CLI. A connector spec
 * carries only names of secrets, never a secret value; values are resolved
 * through `SecretsPort` at call time.
 */
export const CONNECTOR_KINDS = ['mcp', 'http', 'cli'] as const
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number]

export const CONNECTOR_STATES = ['connected', 'disconnected', 'error'] as const
export type ConnectorState = (typeof CONNECTOR_STATES)[number]

export interface ConnectorSpec {
  readonly id: string
  readonly name: string
  readonly kind: ConnectorKind
  /** MCP URL, HTTP base URL or CLI executable name. */
  readonly endpoint?: string
  readonly enabled: boolean
  /** Tool names this connector exposes, once known. */
  readonly tools?: readonly string[]
  /** `SecretsPort` keys; never the values. */
  readonly secretKeys?: readonly string[]
}

export interface ConnectorStatus {
  readonly connectorId: string
  readonly state: ConnectorState
  readonly tools: readonly string[]
  readonly checkedAt: number
  readonly lastError?: string
}

export interface ConnectorCall {
  readonly connectorId: string
  readonly tool: string
  readonly input: unknown
  /** Optional stable key so a retried call does not act twice. */
  readonly idempotencyKey?: string
}

export interface ConnectorResult {
  readonly connectorId: string
  readonly tool: string
  readonly ok: boolean
  readonly output?: unknown
  readonly error?: string
  readonly at: number
}

/**
 * Registry plus invocation surface for connectors.
 *
 * `call` goes through the same durable runner, permission engine and human
 * approval as any other tool; this port only moves data in and out.
 */
export interface ConnectorPort {
  list(): Promise<readonly ConnectorSpec[]>
  get(id: string): Promise<ConnectorSpec | null>
  /** Insert or replace by id. */
  save(spec: ConnectorSpec): Promise<ConnectorSpec>
  remove(id: string): Promise<boolean>
  status(id: string): Promise<ConnectorStatus>
  call(call: ConnectorCall): Promise<ConnectorResult>
}
