import type { PermissionContext, ToolCall } from '@h1bot/contracts'
import { SafetyError } from '../errors.js'
import type { PermissionEvaluation, PlatformName, ToolProfile } from '../types.js'
import { resolveWorkspacePath } from '../workspace/paths.js'
import { ToolRegistry, createDefaultToolRegistry } from './categories.js'
import { REASON, isPermissionLevel, levelRule } from './levels.js'
import { assessShellCommand, readShellArgv } from './shell-commands.js'

export interface PermissionPolicyOptions {
  readonly registry?: ToolRegistry
  readonly platform?: PlatformName | string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validContext(context: PermissionContext): boolean {
  return (
    typeof context === 'object' &&
    context !== null &&
    typeof context.botId === 'string' &&
    context.botId.length > 0 &&
    context.botId.length <= 200 &&
    typeof context.taskId === 'string' &&
    context.taskId.length > 0 &&
    context.taskId.length <= 200 &&
    typeof context.workspaceDir === 'string' &&
    context.workspaceDir.length > 0 &&
    isPermissionLevel(context.level)
  )
}

function invalidContextEvaluation(): PermissionEvaluation {
  return Object.freeze({
    decision: 'deny' as const,
    category: 'unknown' as const,
    risk: 'critical' as const,
    reasons: [REASON.invalidContext],
    mandatoryApproval: true,
    profile: null,
  })
}

/**
 * Stateless policy: level + tool category + input paths -> allow/ask/deny.
 * It never touches the disk; the bounded workspace adds real-path checks before
 * anything executes. Both layers fail closed.
 */
export class PermissionPolicy {
  readonly registry: ToolRegistry
  private readonly platform: PlatformName | string

  constructor(options: PermissionPolicyOptions = {}) {
    this.registry = options.registry ?? createDefaultToolRegistry()
    this.platform = options.platform ?? process.platform
  }

  evaluate(context: PermissionContext, call: ToolCall): PermissionEvaluation {
    if (!validContext(context)) return invalidContextEvaluation()
    const name = typeof call?.name === 'string' ? call.name : ''
    const profile = this.registry.get(name)
    if (!profile) {
      return Object.freeze({
        decision: 'deny' as const,
        category: 'unknown' as const,
        risk: 'critical' as const,
        reasons: [REASON.unknownTool],
        mandatoryApproval: true,
        profile: null,
      })
    }
    const input = call.input
    if (!isPlainObject(input)) {
      return this.deny(profile, [REASON.invalidInput])
    }

    // Every declared path field must stay inside the workspace. A path escape is
    // a policy violation, never something a human can approve away.
    for (const field of profile.pathFields) {
      const value = input[field]
      if (value === undefined) continue
      if (typeof value !== 'string' || value.length === 0) {
        return this.deny(profile, [REASON.invalidInput])
      }
      try {
        resolveWorkspacePath(context.workspaceDir, value, {
          platform: this.platform,
          allowRoot: profile.category === 'read',
        })
      } catch (error) {
        const code = error instanceof SafetyError ? error.safetyCode : 'workspace_invalid_path'
        return this.deny(profile, [code])
      }
    }

    switch (profile.category) {
      case 'read':
        return this.decision('allow', profile, [REASON.levelAllowsRead])
      case 'write':
        if (levelRule(context.level, 'write') === 'deny') {
          return this.deny(profile, [REASON.levelDenies])
        }
        return this.decision('allow', profile, [REASON.levelAllowsWrite])
      case 'delete':
        if (levelRule(context.level, 'delete') === 'deny') {
          return this.deny(profile, [REASON.levelDenies])
        }
        return this.decision('ask', profile, [REASON.destructive, REASON.mandatory], true)
      case 'shell':
        return this.evaluateShell(context, profile, input)
      case 'network':
        return this.decision('ask', profile, [REASON.networkEgress, REASON.mandatory], true)
      case 'browser':
        return this.decision('ask', profile, [REASON.browserControl, REASON.mandatory], true)
      case 'computer':
        return this.decision('ask', profile, [REASON.computerControl, REASON.mandatory], true)
      default:
        return this.deny(profile, [REASON.unknownTool])
    }
  }

  private evaluateShell(
    context: PermissionContext,
    profile: ToolProfile,
    input: Record<string, unknown>,
  ): PermissionEvaluation {
    if (context.level !== 'restricted_shell') {
      return this.deny(profile, [REASON.shellNeedsRestricted])
    }
    const argv = readShellArgv(input)
    if (!argv.ok) {
      return this.deny(profile, [REASON.shellInvalid])
    }
    const assessment = assessShellCommand(argv.argv, {
      workspaceDir: context.workspaceDir,
      platform: this.platform,
    })
    if (assessment.violations.length > 0) {
      return this.deny(profile, [REASON.shellPathEscape])
    }
    if (assessment.tier === 'dangerous') {
      return this.deny(profile, [REASON.shellDangerous])
    }
    if (assessment.tier === 'network') {
      return this.decision('ask', profile, [REASON.shellNetwork, REASON.networkEgress, REASON.mandatory], true)
    }
    if (assessment.tier === 'mutate') {
      return this.decision('ask', profile, [REASON.shellMutating])
    }
    return this.decision('allow', profile, [REASON.shellReadOnly])
  }

  private decision(
    decision: PermissionEvaluation['decision'],
    profile: ToolProfile,
    reasons: readonly string[],
    mandatory = profile.mandatoryApproval,
  ): PermissionEvaluation {
    return Object.freeze({
      decision,
      category: profile.category,
      risk: profile.risk,
      reasons: Object.freeze([...reasons]),
      mandatoryApproval: decision === 'ask' ? mandatory : profile.mandatoryApproval,
      profile,
    })
  }

  private deny(profile: ToolProfile, reasons: readonly string[]): PermissionEvaluation {
    return Object.freeze({
      decision: 'deny' as const,
      category: profile.category,
      risk: profile.risk,
      reasons: Object.freeze([...reasons]),
      mandatoryApproval: profile.mandatoryApproval,
      profile,
    })
  }
}
