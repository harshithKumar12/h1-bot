/**
 * @h1bot/automation — owns: S8.
 *
 * Paid-plan automation manager: triggers, workflows, agents, execution engine,
 * MCP tool hosting, integrations, templates and plan gating. Post-MVP items
 * (memory, learned workflows, always-on schedules, cloud VMs, delegation) are
 * implemented behind feature flags.
 */
export const PACKAGE = '@h1bot/automation'
export const OWNER = 'S8'

export function describe(): string {
  return `${PACKAGE} (owner: ${OWNER})`
}

export * from './types.js'
export * from './persistence.js'
export * from './util.js'
export * from './errors.js'
export * from './flags.js'
export * from './gate.js'
export * from './conditions.js'
export * from './cron.js'
export * from './registry.js'
export * from './templates.js'
export * from './integrations.js'
export * from './execution.js'
export * from './workflow-engine.js'
export * from './agents.js'
export * from './memory.js'
export * from './scheduler.js'
export * from './cloud.js'
export * from './mcp.js'
export * from './manager.js'
export * from './durable-trigger-router.js'
export * from './delegation.js'
export * from './browser/index.js'
