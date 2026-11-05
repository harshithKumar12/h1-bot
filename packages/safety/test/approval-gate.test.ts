import { describe, expect, test } from 'bun:test'
import type { PermissionContext } from '@h1bot/contracts'
import { SafetyError } from '../src/errors.js'
import { ApprovalGate, InMemoryApprovalStore } from '../src/permissions/approval-gate.js'
import { Redactor } from '../src/redaction/redactor.js'

const context: PermissionContext = {
  botId: 'bot_1',
  taskId: 'task_1',
  workspaceDir: 'C:\\work\\space',
  level: 'workspace_write',
}

const call = { name: 'delete_file', input: { path: 'a.txt' } }

function clock(start = 1_000_000) {
  let value = start
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms
      return value
    },
  }
}

function makeGate(options: ConstructorParameters<typeof ApprovalGate>[0] = {}) {
  const time = clock()
  const decisions: string[] = []
  const gate = new ApprovalGate({
    now: time.now,
    onChange: (record) => decisions.push(`${record.id}:${record.status}`),
    ...options,
  })
  return { gate, time, decisions }
}

describe('approval gate', () => {
  test('blocks until a human approves', async () => {
    const { gate } = makeGate()
    const created = gate.create(context, call, 'Deleting a file')
    const waiting = gate.wait(created.id)
    expect(gate.listPending()).toHaveLength(1)

    gate.decide(created.id, 'approved')
    const result = await waiting
    expect(result.outcome).toBe('approved')
    expect(gate.get(created.id)?.status).toBe('approved')
    expect(gate.listPending()).toHaveLength(0)
  })

  test('a rejection resolves as rejected', async () => {
    const { gate } = makeGate()
    const created = gate.create(context, call, 'Delete it')
    const waiting = gate.wait(created.id)
    gate.decide(created.id, 'rejected')
    expect((await waiting).outcome).toBe('rejected')
  })

  test('expires unattended requests and refuses a late decision', async () => {
    const { gate, time } = makeGate()
    const created = gate.create(context, call, 'Delete it', { timeoutMs: 1_000 })
    time.advance(1_001)
    expect(() => gate.decide(created.id, 'approved')).toThrow(SafetyError)
    expect(gate.get(created.id)?.status).toBe('expired')

    const other = gate.create(context, call, 'Delete it', { timeoutMs: 1_000 })
    time.advance(1_001)
    const result = await gate.wait(other.id)
    expect(result.outcome).toBe('rejected')
  })

  test('the gate expiry timer settles the promise on its own', async () => {
    const gate = new ApprovalGate()
    const created = gate.create(context, call, 'Delete it', { timeoutMs: 20 })
    const result = await gate.wait(created.id)
    expect(result.outcome).toBe('rejected')
    expect(gate.get(created.id)?.status).toBe('expired')
  })

  test('an approval is single use', () => {
    const { gate } = makeGate()
    const created = gate.create(context, call, 'Delete it')
    gate.decide(created.id, 'approved')

    const consumed = gate.consume(created.id, context, call)
    expect(consumed.consumedAt).toBeDefined()
    expect(() => gate.consume(created.id, context, call)).toThrow(
      expect.objectContaining({ safetyCode: 'approval_replayed' }),
    )
  })

  test('refuses an approval for a different input, task, bot or workspace', () => {
    const cases: Array<[string, PermissionContext, { name: string; input: unknown }]> = [
      ['input', context, { name: 'delete_file', input: { path: 'b.txt' } }],
      ['task', { ...context, taskId: 'task_2' }, call],
      ['bot', { ...context, botId: 'bot_2' }, call],
      ['workspace', { ...context, workspaceDir: 'C:\\work\\other' }, call],
      ['tool', context, { name: 'write_file', input: { path: 'a.txt' } }],
    ]
    for (const [, caseContext, caseCall] of cases) {
      const { gate } = makeGate()
      const created = gate.create(context, call, 'Delete it')
      gate.decide(created.id, 'approved')
      expect(() => gate.consume(created.id, caseContext, caseCall)).toThrow(
        expect.objectContaining({ safetyCode: 'approval_fingerprint_mismatch' }),
      )
    }
  })

  test('treats key order as irrelevant when fingerprinting', () => {
    const { gate } = makeGate()
    const created = gate.create(
      context,
      { name: 'delete_file', input: { path: 'a.txt', recursive: false } },
      'Delete it',
    )
    gate.decide(created.id, 'approved')
    expect(() =>
      gate.consume(created.id, context, {
        name: 'delete_file',
        input: { recursive: false, path: 'a.txt' },
      }),
    ).not.toThrow()
  })

  test('cannot consume a pending or rejected request', () => {
    const { gate } = makeGate()
    const pending = gate.create(context, call, 'Delete it')
    expect(() => gate.consume(pending.id, context, call)).toThrow(
      expect.objectContaining({ safetyCode: 'approval_rejected' }),
    )
    gate.decide(pending.id, 'rejected')
    expect(() => gate.consume(pending.id, context, call)).toThrow(SafetyError)
  })

  test('cannot decide the same request twice', () => {
    const { gate } = makeGate()
    const created = gate.create(context, call, 'Delete it')
    gate.decide(created.id, 'approved')
    expect(() => gate.decide(created.id, 'rejected')).toThrow(
      expect.objectContaining({ safetyCode: 'approval_not_pending' }),
    )
  })

  test('unknown approval ids are refused', () => {
    const { gate } = makeGate()
    expect(() => gate.decide('apr_missing', 'approved')).toThrow(
      expect.objectContaining({ safetyCode: 'approval_not_found' }),
    )
    expect(() => gate.consume('apr_missing', context, call)).toThrow(SafetyError)
  })

  test('mandatory approvals cannot be remembered', () => {
    const { gate } = makeGate()
    const created = gate.create(context, call, 'Delete it', { mandatory: true })
    expect(() =>
      gate.decide(created.id, 'approved', { remember: 'bot' }),
    ).toThrow(expect.objectContaining({ safetyCode: 'approval_not_permitted' }))
  })

  test('a task-scoped always-approve matches only that task and that call', () => {
    const { gate } = makeGate()
    const first = gate.create(context, call, 'Delete it')
    gate.decide(first.id, 'approved', { remember: 'task' })
    expect(gate.listFlags()).toHaveLength(1)

    const sameTask = gate.create(context, call, 'Delete it')
    expect(sameTask.status).toBe('approved')
    expect(sameTask.decidedBy).toBe('auto')

    const otherTask = gate.create({ ...context, taskId: 'task_2' }, call, 'Delete it')
    expect(otherTask.status).toBe('pending')

    const otherInput = gate.create(context, { name: 'delete_file', input: { path: 'b.txt' } }, 'Delete it')
    expect(otherInput.status).toBe('pending')
  })

  test('a bot-scoped always-approve covers other tasks of the same bot', () => {
    const { gate } = makeGate()
    const first = gate.create(context, call, 'Delete it')
    gate.decide(first.id, 'approved', { remember: 'bot' })
    const otherTask = gate.create({ ...context, taskId: 'task_9' }, call, 'Delete it')
    expect(otherTask.status).toBe('approved')
    const otherBot = gate.create({ ...context, botId: 'bot_9' }, call, 'Delete it')
    expect(otherBot.status).toBe('pending')
  })

  test('an always-approve flag expires and has a use cap', () => {
    const { gate, time } = makeGate({ rememberTtlMs: 1_000, rememberMaxUses: 2 })
    const first = gate.create(context, call, 'Delete it')
    gate.decide(first.id, 'approved', { remember: 'bot' })

    expect(gate.create(context, call, 'x').status).toBe('approved')
    expect(gate.create(context, call, 'x').status).toBe('approved')
    // Third use is past the cap.
    expect(gate.create(context, call, 'x').status).toBe('pending')

    const { gate: laterGate, time: laterTime } = makeGate({ rememberTtlMs: 1_000 })
    const seed = laterGate.create(context, call, 'x')
    laterGate.decide(seed.id, 'approved', { remember: 'bot' })
    laterTime.advance(1_001)
    expect(laterGate.create(context, call, 'x').status).toBe('pending')
    void time
  })

  test('a revoked flag no longer matches', () => {
    const { gate } = makeGate()
    const first = gate.create(context, call, 'Delete it')
    gate.decide(first.id, 'approved', { remember: 'bot' })
    const flag = gate.listFlags()[0]
    expect(flag).toBeDefined()
    expect(gate.revokeFlag(flag?.id ?? '')).toBe(true)
    expect(gate.create(context, call, 'x').status).toBe('pending')
    expect(gate.revokeFlag('missing')).toBe(false)
  })

  test('tool input and reason are redacted in the record', () => {
    const { gate } = makeGate({ redactor: new Redactor() })
    const created = gate.create(
      context,
      {
        name: 'shell',
        input: { argv: ['curl', '-H', 'Authorization: Bearer sk-ant-abcdefghijklmnopqrstuvwxyz'], apiKey: 'sk-ant-abcdefghijklmnopqrstuvwxyz' },
      },
      'Running with sk-ant-abcdefghijklmnopqrstuvwxyz',
    )
    const serialized = JSON.stringify(created)
    expect(serialized).not.toContain('sk-ant-abcdefghijklmnopqrstuvwxyz')
    expect(created.reason).toContain('[redacted')
  })

  test('lists pending requests per task and bot', () => {
    const { gate } = makeGate()
    const one = gate.create(context, call, 'x')
    gate.create({ ...context, taskId: 'task_2' }, call, 'x')
    gate.create({ ...context, botId: 'bot_2' }, call, 'x')

    expect(gate.listPending()).toHaveLength(3)
    expect(gate.listPending({ botId: 'bot_1', taskId: 'task_1' })).toHaveLength(1)
    expect(gate.listPending({ botId: 'bot_1' })).toHaveLength(2)
    gate.decide(one.id, 'approved')
    expect(gate.listPending({ botId: 'bot_1', taskId: 'task_1' })).toHaveLength(0)
  })

  test('close expires everything still pending', async () => {
    const { gate } = makeGate()
    const one = gate.create(context, call, 'x')
    const waiting = gate.wait(one.id)
    gate.close()
    expect((await waiting).outcome).toBe('rejected')
    expect(gate.get(one.id)?.status).toBe('expired')
  })

  test('a synchronous UI decision from onChange still resolves', async () => {
    const store = new InMemoryApprovalStore()
    const gate = new ApprovalGate({
      store,
      onChange: (record) => {
        if (record.status === 'pending') gate.decide(record.id, 'approved')
      },
    })
    const result = await gate.request(context, call, 'x', { timeoutMs: 5_000 })
    expect(result.outcome).toBe('approved')
  })

  test('a throwing onChange listener cannot break the gate', async () => {
    const gate = new ApprovalGate({
      onChange: () => {
        throw new Error('ui exploded')
      },
    })
    const created = gate.create(context, call, 'x')
    gate.decide(created.id, 'approved')
    expect(gate.get(created.id)?.status).toBe('approved')
  })

  test('rejects a rejected remember request', () => {
    const { gate } = makeGate()
    const created = gate.create(context, call, 'x')
    expect(() => gate.decide(created.id, 'rejected', { remember: 'bot' })).toThrow(
      expect.objectContaining({ safetyCode: 'approval_not_permitted' }),
    )
  })
})
