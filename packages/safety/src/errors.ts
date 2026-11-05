import { FatalError, NeedsApprovalError } from '@h1bot/contracts'

/**
 * Stable machine codes for everything safety can refuse. Messages are safe to
 * show in the UI and in diagnostics: they never contain secret values.
 */
export type SafetyErrorCode =
  | 'invalid_permission_context'
  | 'permission_denied'
  | 'workspace_invalid_path'
  | 'workspace_escape'
  | 'workspace_symlink_escape'
  | 'workspace_symlink_denied'
  | 'workspace_root_denied'
  | 'workspace_read_only'
  | 'path_not_found'
  | 'path_exists'
  | 'not_a_directory'
  | 'not_a_file'
  | 'file_too_large'
  | 'tree_too_large'
  | 'invalid_tool_input'
  | 'tool_unknown'
  | 'tool_not_supported'
  | 'approval_not_found'
  | 'approval_not_pending'
  | 'approval_rejected'
  | 'approval_expired'
  | 'approval_replayed'
  | 'approval_fingerprint_mismatch'
  | 'approval_not_permitted'
  | 'shell_metacharacter_rejected'
  | 'shell_command_denied'
  | 'shell_command_not_allowed'
  | 'shell_requires_restricted_level'
  | 'network_shell_command'
  | 'secret_invalid_key'
  | 'secret_invalid_value'
  | 'secret_store_failed'
  | 'secret_store_unavailable'
  | 'secret_corrupt'
  | 'secret_index_failed'
  | 'timeout'
  | 'aborted'
  | 'output_too_large'
  | 'invalid_launch_token'
  | 'invalid_guard_config'
  | 'invalid_host'
  | 'invalid_origin'
  | 'invalid_fetch_metadata'
  | 'invalid_content_type'
  | 'missing_content_length'
  | 'body_too_large'
  | 'method_not_allowed'
  | 'browser_navigation_denied'
  | 'not_loopback_bind'
  | 'io_error'

export class SafetyError extends FatalError {
  readonly safetyCode: SafetyErrorCode

  constructor(code: SafetyErrorCode, message: string, details?: unknown) {
    super(message, { code, details })
    this.name = 'SafetyError'
    this.safetyCode = code
  }
}

/** The action is legal but a human has to say yes first (checklist P1/P4). */
export class ApprovalRequiredError extends NeedsApprovalError {
  readonly safetyCode: SafetyErrorCode

  constructor(code: SafetyErrorCode, message: string, details?: unknown) {
    super(message, { code, details })
    this.name = 'ApprovalRequiredError'
    this.safetyCode = code
  }
}

export function isSafetyError(error: unknown): error is SafetyError {
  return error instanceof SafetyError
}

/** Never surfaces an exception message that might carry a secret. */
export function safeErrorMessage(error: unknown): string {
  if (error instanceof SafetyError) return error.message
  if (error instanceof ApprovalRequiredError) return error.message
  return 'The safety layer refused this action.'
}
