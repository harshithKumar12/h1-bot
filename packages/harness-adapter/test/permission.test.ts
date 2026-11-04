import { describe, expect, test } from 'bun:test'
import {
  InMemoryPermission,
  type ApprovalResult,
  type PermissionContext,
  type PermissionDecision,
  type PermissionPort,
  type ToolCall,
} from '@h1bot/contracts'
import { PermissionGate } from '../src/permission-gate.js'
import { createPermissionPlugin, enforceToolCall, type PermissionPluginContext } from '../src/permission-plugin.js'

const context: PermissionContext = {
  botId: 'bot_1',
  taskId: 'task_1',
  workspaceDir: 'D:/work/ws',
  level: 'workspace_write',
}

const readCall: ToolCall = { name: 'read', input: { path: 'notes.txt' } }

class RecordingPermission implements PermissionPort {
  readonly checks: Array<{ context: PermissionContext; call: ToolCall }> = []
  readonly approvals: Array<{ context: PermissionContext; call: ToolCall; reason: string }> = []
  constructor(
    private readonly decision: PermissionDecision | (() => never) = 'allow',
    private readonly approval: ApprovalResult | (() => never) = { requestId: 'approval_1', outcome: 'approved', decidedAt: 0 },
  ) {}

  async check(ctx: PermissionContext, call: ToolCall): Promise<PermissionDecision> {
    this.checks.push({ context: ctx, call })
    if (typeof this.decision === 'function') this.decision()
    return this.decision
  }

  async requestApproval(ctx: PermissionContext, call: ToolCall, reason: string): Promise<ApprovalResult> {
    this.approvals.push({ context: ctx, call, reason })
    if (typeof this.approval === 'function') this.approval()
    return this.approval
  }
}

describe('permission gate (H5)', () => {
  test('allow passes the exact context and call through', async () => {
    const port = new RecordingPermission('allow')
    const gate = new PermissionGate(port, context)

    await expect(gate.authorize(readCall)).resolves.toEqual({ allowed: true })
    expect(port.checks).toHaveLength(1)
    expect(port.checks[0]?.context).toBe(context)
    expect(port.checks[0]?.call).toBe(readCall)
    expect(port.approvals).toHaveLength(0)
  })

  test('deny blocks without asking a human', async () => {
    const port = new RecordingPermission('deny')
    const gate = new PermissionGate(port, context)

    const result = await gate.authorize(readCall)
    expect(result.allowed).toBe(false)
    if (result.allowed) throw new Error('expected denial')
    expect(result.code).toBe('permission_denied')
    expect(result.error).toContain('read')
    expect(port.approvals).toHaveLength(0)
  })

  test('ask approved by the human lets the call run', async () => {
    const port = new RecordingPermission('ask', { requestId: 'approval_7', outcome: 'approved', decidedAt: 5 })
    const gate = new PermissionGate(port, context)

    await expect(gate.authorize({ name: 'shell', input: { command: 'ls' } })).resolves.toEqual({ allowed: true })
    expect(port.approvals).toHaveLength(1)
    expect(port.approvals[0]?.call.name).toBe('shell')
    expect(port.approvals[0]?.reason).toContain('shell')
  })

  test('ask rejected returns the approval id so the UI can resolve it', async () => {
    const port = new RecordingPermission('ask', { requestId: 'approval_9', outcome: 'rejected', decidedAt: 6 })
    const gate = new PermissionGate(port, context)

    const result = await gate.authorize({ name: 'shell', input: {} })
    expect(result.allowed).toBe(false)
    if (result.allowed) throw new Error('expected rejection')
    expect(result.code).toBe('approval_rejected')
    expect(result.approvalId).toBe('approval_9')
  })

  test('a throwing check fails closed and never runs the tool', async () => {
    const port = new RecordingPermission(() => {
      throw new Error('policy engine exploded')
    })
    const gate = new PermissionGate(port, context)

    const result = await gate.authorize(readCall)
    expect(result.allowed).toBe(false)
    if (result.allowed) throw new Error('expected denial')
    expect(result.code).toBe('permission_error')
    expect(result.error).toContain('policy engine exploded')
  })

  test('an unknown decision fails closed by asking, not by allowing', async () => {
    const port = new RecordingPermission('maybe' as PermissionDecision, {
      requestId: 'approval_2',
      outcome: 'rejected',
      decidedAt: 1,
    })
    const gate = new PermissionGate(port, context)

    const result = await gate.authorize(readCall)
    expect(result.allowed).toBe(false)
    expect(port.approvals).toHaveLength(1)
  })

  test('a throwing approval fails closed and redacts the reason', async () => {
    const port = new RecordingPermission('ask', () => {
      throw new Error('approval channel leaked sk-live-secret-12345678')
    })
    const gate = new PermissionGate(port, context, (text) => text.replace('sk-live-secret-12345678', '[redacted]'))

    const result = await gate.authorize(readCall)
    expect(result.allowed).toBe(false)
    if (result.allowed) throw new Error('expected denial')
    expect(result.code).toBe('permission_error')
    expect(result.error).not.toContain('sk-live-secret-12345678')
    expect(result.error).toContain('[redacted]')
  })

  test('errors never echo tool input, which may carry secrets', async () => {
    const gate = new PermissionGate(new RecordingPermission('deny'), context)
    const result = await gate.authorize({ name: 'write', input: { path: 'x', content: 'sk-secret-abcdef123456' } })
    if (result.allowed) throw new Error('expected denial')
    expect(result.error).not.toContain('sk-secret')
    expect(result.error).not.toContain('abcdef')
  })

  test('the default in-memory policy still gates shell', async () => {
    const gate = new PermissionGate(new InMemoryPermission(), context)
    await expect(gate.authorize({ name: 'shell', input: {} })).resolves.toEqual({ allowed: true })
    await expect(gate.authorize({ name: 'read', input: {} })).resolves.toEqual({ allowed: true })
  })
})

describe('permission plugin (H5 enforcement)', () => {
  test('registers an execute.before hook and lets allowed calls through', async () => {
    let hookName: string | undefined
    let callback: ((event: Record<string, unknown>) => Promise<void> | void) | undefined
    const pluginContext: PermissionPluginContext = {
      tool: {
        hook: async (name, cb) => {
          hookName = name
          callback = cb
          return { dispose: async () => undefined }
        },
      },
    }
    const port = new RecordingPermission('allow')
    const plugin = createPermissionPlugin(new PermissionGate(port, context))

    await plugin.setup(pluginContext)
    expect(plugin.id).toBe('h1bot.harness.permission')
    expect(hookName).toBe('execute.before')
    expect(callback).toBeDefined()

    await callback?.({
      tool: 'read',
      sessionID: 'ses_1',
      agent: 'build',
      messageID: 'msg_1',
      id: 'call_1',
      input: { path: 'notes.txt' },
    })

    expect(port.checks).toHaveLength(1)
    expect(port.checks[0]?.call).toEqual({ name: 'read', input: { path: 'notes.txt' } })
  })

  test('a denied call throws so the core aborts the call before the body runs', async () => {
    let callback: ((event: Record<string, unknown>) => Promise<void> | void) | undefined
    const plugin = createPermissionPlugin(new PermissionGate(new RecordingPermission('deny'), context))
    await plugin.setup({
      tool: {
        hook: async (_name, cb) => {
          callback = cb
          return { dispose: async () => undefined }
        },
      },
    })

    await expect(
      callback?.({
        tool: 'shell',
        sessionID: 'ses_1',
        agent: 'build',
        messageID: 'msg_1',
        id: 'call_1',
        input: { command: 'rm -rf /' },
      }),
    ).rejects.toThrow(/denied by policy/)
  })

  test('enforceToolCall returns the gate result for allowed calls', async () => {
    const gate = new PermissionGate(new RecordingPermission('allow'), context)
    await expect(enforceToolCall(gate, readCall)).resolves.toEqual({ allowed: true })
  })
})
