import type { RunbookDefinition } from '../types.js'
import { ENTERPRISE_FEATURE_RUNBOOK } from './enterprise-feature.js'
import { INCIDENT_RESPONSE_RUNBOOK } from './incident-response.js'
import { MULTI_CHANNEL_MARKETING_RUNBOOK } from './multi-channel-marketing.js'
import { STARTUP_MVP_RUNBOOK } from './startup-mvp.js'

export { ENTERPRISE_FEATURE_RUNBOOK } from './enterprise-feature.js'
export { INCIDENT_RESPONSE_RUNBOOK } from './incident-response.js'
export { MULTI_CHANNEL_MARKETING_RUNBOOK } from './multi-channel-marketing.js'
export { STARTUP_MVP_RUNBOOK } from './startup-mvp.js'

/** The four shipped runbooks, in the order the UI should list them. */
export const RUNBOOKS: readonly RunbookDefinition[] = Object.freeze([
  STARTUP_MVP_RUNBOOK,
  ENTERPRISE_FEATURE_RUNBOOK,
  MULTI_CHANNEL_MARKETING_RUNBOOK,
  INCIDENT_RESPONSE_RUNBOOK,
])

export function findRunbook(id: string): RunbookDefinition | undefined {
  return RUNBOOKS.find((runbook) => runbook.id === id)
}
