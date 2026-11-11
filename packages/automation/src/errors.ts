import { FatalError } from '@h1bot/contracts'

/**
 * Stable machine codes for every automation failure. They are safe to show in
 * diagnostics and never contain secrets, tool input or provider responses.
 */
export type AutomationErrorCode =
  | 'automation_not_entitled'
  | 'integrations_not_entitled'
  | 'plan_expired'
  | 'entitlement_missing'
  | 'feature_disabled'
  | 'invalid_definition'
  | 'not_found'
  | 'already_exists'
  | 'workflow_disabled'
  | 'workflow_failed'
  | 'trigger_disabled'
  | 'trigger_not_found'
  | 'webhook_signature_invalid'
  | 'webhook_timestamp_invalid'
  | 'webhook_replay'
  | 'event_not_matched'
  | 'execution_denied'
  | 'approval_rejected'
  | 'tool_unavailable'
  | 'tool_failed'
  | 'tool_timeout'
  | 'step_limit_exceeded'
  | 'loop_limit_exceeded'
  | 'delegation_denied'
  | 'delegation_approval_required'
  | 'memory_disabled'
  | 'memory_not_found'
  | 'learned_workflows_disabled'
  | 'integration_not_configured'
  | 'integration_not_found'
  | 'template_not_found'
  | 'template_parameter_missing'
  | 'template_parameter_invalid'
  | 'cloud_disabled'
  | 'cloud_consent_required'
  | 'cloud_provider_unknown'
  | 'cloud_capacity_exceeded'
  | 'invalid_webhook_path'

/**
 * Automation failures are fatal by default: retrying a malformed definition or
 * a denied approval cannot succeed. Adapter failures are wrapped explicitly by
 * the execution engine into retryable/fatal errors where that distinction
 * matters.
 */
export class AutomationError extends FatalError {
  override readonly code: AutomationErrorCode

  constructor(code: AutomationErrorCode, message: string, details?: unknown) {
    super(message, { code, details })
    this.name = 'AutomationError'
    this.code = code
  }
}

export function automationErrorCode(error: unknown): AutomationErrorCode | undefined {
  return error instanceof AutomationError ? error.code : undefined
}
