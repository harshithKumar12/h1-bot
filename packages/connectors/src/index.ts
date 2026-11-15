/**
 * @h1bot/connectors — owns: FB9.
 *
 * A connector-driven nudge loop: poll or push connectors, read-only Gmail and
 * Calendar through `ConnectorPort` (MCP), per-connector scopes and rate limits,
 * quiet hours, dedupe, rules and approval tiers. Every nudge lands in the
 * in-app inbox and, outside quiet hours, in the notifier. The loop never writes
 * through a connector and never acts without the tier policy and an approval.
 *
 * The whole package sits behind the `connectors` feature flag (default off).
 */
export const PACKAGE = '@h1bot/connectors'
export const OWNER = 'FB9'

export function describe(): string {
  return `${PACKAGE} (owner: ${OWNER})`
}

export * from './types.js'
export * from './errors.js'
export * from './util.js'
export * from './scopes.js'
export * from './rate-limit.js'
export * from './cursors.js'
export * from './dedupe.js'
export * from './quiet-hours.js'
export * from './items.js'
export * from './mcp-connectors.js'
export * from './inbox.js'
export * from './notifier.js'
export * from './rules.js'
export * from './approvals.js'
export * from './flags.js'
export * from './loop.js'
