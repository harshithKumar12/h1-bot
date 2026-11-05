import type { ToolCall } from '@h1bot/contracts'
import type { PermissionGate, PermissionGateResult } from './permission-gate.js'

/**
 * The vendored hook surface we use. Kept structural so the adapter can be
 * tested without importing the vendored core.
 */
export interface PermissionPluginContext {
  readonly tool: {
    readonly hook: (
      name: 'execute.before',
      callback: (input: {
        readonly tool: string
        readonly sessionID: string
        readonly agent: string
        readonly messageID: string
        readonly id: string
        readonly input: unknown
      }) => Promise<void> | void,
    ) => Promise<{ readonly dispose: () => Promise<void> }>
  }
}

export interface PermissionPlugin {
  readonly id: string
  readonly setup: (context: PermissionPluginContext) => Promise<void>
}

/**
 * Reject a tool call when the gate says no. Throwing from `execute.before`
 * fails exactly that call (the core wraps it as a Tool.Error), so the tool
 * body never runs. This is the enforcement half of H5.
 */
export async function enforceToolCall(gate: PermissionGate, call: ToolCall): Promise<PermissionGateResult> {
  const result = await gate.authorize(call)
  if (!result.allowed) throw new Error(result.error)
  return result
}

/** Plugin registered with the embedded host; gates every core tool call. */
export function createPermissionPlugin(gate: PermissionGate): PermissionPlugin {
  return {
    id: 'h1bot.harness.permission',
    setup: async (context) => {
      await context.tool.hook('execute.before', async (event) => {
        await enforceToolCall(gate, { name: event.tool, input: event.input })
      })
    },
  }
}
