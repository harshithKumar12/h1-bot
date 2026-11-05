import { PERMISSION_LEVELS, type PermissionLevel } from '@h1bot/contracts'
import type { ToolCategory } from '../types.js'

export type LevelRule = 'allow' | 'ask' | 'deny'

/**
 * Permission matrix (checklist P2). Read-only can look but not touch; workspace
 * write may change files inside the workspace; restricted shell adds commands,
 * with dangerous ones blocked and anything unknown asking first.
 */
export const LEVEL_CAPABILITIES: Readonly<
  Record<PermissionLevel, Readonly<Record<ToolCategory, LevelRule>>>
> = Object.freeze({
  read_only: Object.freeze({
    read: 'allow',
    write: 'deny',
    delete: 'deny',
    shell: 'deny',
    network: 'ask',
    browser: 'ask',
    computer: 'ask',
    unknown: 'deny',
  }),
  workspace_write: Object.freeze({
    read: 'allow',
    write: 'allow',
    delete: 'ask',
    shell: 'deny',
    network: 'ask',
    browser: 'ask',
    computer: 'ask',
    unknown: 'deny',
  }),
  restricted_shell: Object.freeze({
    read: 'allow',
    write: 'allow',
    delete: 'ask',
    shell: 'allow',
    network: 'ask',
    browser: 'ask',
    computer: 'ask',
    unknown: 'deny',
  }),
})

export function isPermissionLevel(value: unknown): value is PermissionLevel {
  return typeof value === 'string' && (PERMISSION_LEVELS as readonly string[]).includes(value)
}

export function levelRule(level: PermissionLevel, category: ToolCategory): LevelRule {
  return LEVEL_CAPABILITIES[level][category]
}

/** Stable reason codes used by the engine, approval records and diagnostics. */
export const REASON = Object.freeze({
  invalidContext: 'invalid_permission_context',
  unknownTool: 'unknown_tool',
  invalidInput: 'invalid_tool_input',
  pathOutsideWorkspace: 'path_outside_workspace',
  levelDenies: 'permission_level_denies',
  levelAllowsRead: 'permission_level_allows_read',
  levelAllowsWrite: 'permission_level_allows_write',
  destructive: 'destructive_action',
  networkEgress: 'network_egress',
  browserControl: 'browser_control',
  computerControl: 'computer_control',
  shellNeedsRestricted: 'shell_requires_restricted_level',
  shellReadOnly: 'shell_read_only_command',
  shellMutating: 'shell_mutating_command',
  shellNetwork: 'shell_network_command',
  shellDangerous: 'shell_command_denied',
  shellInvalid: 'shell_command_invalid',
  shellPathEscape: 'shell_path_outside_workspace',
  mandatory: 'mandatory_approval',
  alwaysApproveMatch: 'always_approve_match',
})

const EXPLANATIONS: Readonly<Record<string, string>> = Object.freeze({
  [REASON.invalidContext]: 'The permission request is missing a bot, task or workspace.',
  [REASON.unknownTool]: 'This tool is not registered, so it cannot run.',
  [REASON.invalidInput]: 'The tool input is not valid for this tool.',
  [REASON.pathOutsideWorkspace]: 'The path is outside this bot’s workspace folder.',
  [REASON.levelDenies]: 'This bot’s permission level does not allow that action.',
  [REASON.levelAllowsRead]: 'Reading inside the workspace is allowed at this level.',
  [REASON.levelAllowsWrite]: 'Writing inside the workspace is allowed at this level.',
  [REASON.destructive]: 'This action deletes something, so you must approve it.',
  [REASON.networkEgress]: 'This action sends data over the network, so you must approve it.',
  [REASON.browserControl]: 'This action controls a browser, so you must approve it.',
  [REASON.computerControl]: 'This action controls your computer, so you must approve it.',
  [REASON.shellNeedsRestricted]: 'Shell commands require the Restricted shell permission level.',
  [REASON.shellReadOnly]: 'This command only reads, so it is allowed.',
  [REASON.shellMutating]: 'This command can change files or run other code, so you must approve it.',
  [REASON.shellNetwork]: 'This command reaches the network, so you must approve it.',
  [REASON.shellDangerous]: 'This command can destroy data or change the system, so it is blocked.',
  [REASON.shellInvalid]: 'The shell command is malformed or uses shell syntax that is not allowed.',
  [REASON.shellPathEscape]: 'The command refers to a path outside this bot’s workspace folder.',
  [REASON.mandatory]: 'This action always needs approval; it cannot be remembered.',
  [REASON.alwaysApproveMatch]: 'You already approved this exact action for this bot.',
})

export function explainReason(code: string): string {
  const explanation = EXPLANATIONS[code]
  if (explanation) return explanation
  if (code.startsWith('shell_violation:')) {
    return 'The command refers to something outside this bot’s workspace folder.'
  }
  return 'The safety policy refused this action.'
}

export function explainReasons(codes: readonly string[]): string {
  const unique = [...new Set(codes)]
  return unique.map(explainReason).join(' ')
}
