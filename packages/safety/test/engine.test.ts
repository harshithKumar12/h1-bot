import { describe, expect, test } from 'bun:test'
import type { PermissionContext } from '@h1bot/contracts'
import { SafetyError } from '../src/errors.js'
import { ApprovalGate } from '../src/permissions/approval-gate.js'
import { PermissionEngine } from '../src/permissions/engine.js'

const base: PermissionContext = {
  botId: 'bot_1',
  taskId: 'task_1',
  workspaceDir: 'C:\\work\\space',
  level: 'workspace_write',
}

function clock(start = 1_000_000) {
  let value = start
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms
    },
  }
}

function engineWithAutoApprove(time = clock()) {
  const gate = new ApprovalGate({
    now: time.now,
    onChange: (record) => {
      if (record.status === 'pending') gate.decide(record.id, 'approved')
    },
  })
  const engine = new PermissionEngine({ now: time.now, gate, platform: 'win32' })
  return { engine, gate, time }
}

describe('permission engine', () => {
  test('check returns the policy decision without side effects', async () => {
    const { engine } = engineWithAutoApprove()
    expect(await engine.check(base, { name: 'read_file', input: { path: 'a.txt' } })).toBe('allow')
    expect(await engine.check(base, { name: 'delete_file', input: { path: 'a.txt' } })).toBe('ask')
    expect(await engine.check(base, { name: 'nope', input: {} })).toBe('deny')
  })

  test('authorize returns a single-use grant for an allowed call', async () => {
    const { engine } = engineWithAutoApprove()
    const grant = await engine.authorize(base, { name: 'read_file', input: { path: 'a.txt' } })
    expect(grant.grantId.startsWith('grant_')).toBe(true)
    expect(grant.evaluation.decision).toBe('allow')
    expect(grant.approvalId).toBeUndefined()
    engine.consumeGrant(grant)
    expect(() => engine.consumeGrant(grant)).toThrow(
      expect.objectContaining({ safetyCode: 'approval_replayed' }),
    )
  })

  test('authorize blocks for approval and records the approval id', async () => {
    const { engine } = engineWithAutoApprove()
    const grant = await engine.authorize(base, { name: 'delete_file', input: { path: 'a.txt' } })
    expect(grant.evaluation.decision).toBe('ask')
    expect(grant.approvalId).toBeDefined()
    expect(engine.gate.get(grant.approvalId!)?.status).toBe('approved')
    engine.consumeGrant(grant)
  })

  test('authorize consumes an approval collected by the UI', async () => {
    const engine = new PermissionEngine({ platform: 'win32' })
    const call = { name: 'delete_file', input: { path: 'a.txt' } }
    const request = engine.gate.create(base, call, 'Delete it', { mandatory: true })
    engine.gate.decide(request.id, 'approved')

    const grant = await engine.authorize(base, call, { approvalId: request.id })
    expect(grant.approvalId).toBe(request.id)
    engine.consumeGrant(grant)
    // The approval itself is single use as well.
    await expect(engine.authorize(base, call, { approvalId: request.id })).rejects.toMatchObject({
      safetyCode: 'approval_replayed',
    })
  })

  test('authorize refuses a denial and says why', async () => {
    const { engine } = engineWithAutoApprove()
    await expect(
      engine.authorize({ ...base, level: 'read_only' }, { name: 'write_file', input: { path: 'a.txt' } }),
    ).rejects.toMatchObject({ safetyCode: 'permission_denied' })
  })

  test('authorize refuses when the human rejects', async () => {
    const gate = new ApprovalGate({
      onChange: (record) => {
        if (record.status === 'pending') gate.decide(record.id, 'rejected')
      },
    })
    const engine = new PermissionEngine({ gate, platform: 'win32' })
    await expect(
      engine.authorize(base, { name: 'delete_file', input: { path: 'a.txt' } }),
    ).rejects.toMatchObject({ safetyCode: 'approval_rejected' })
  })

  test('authorize refuses when the request times out', async () => {
    const engine = new PermissionEngine({ platform: 'win32' })
    await expect(
      engine.authorize(base, { name: 'delete_file', input: { path: 'a.txt' } }, { timeoutMs: 10 }),
    ).rejects.toMatchObject({ safetyCode: 'approval_rejected' })
  })

  test('a grant expires', async () => {
    const time = clock()
    const { engine } = engineWithAutoApprove(time)
    const grant = await engine.authorize(base, { name: 'read_file', input: { path: 'a.txt' } })
    time.advance(60_001)
    expect(() => engine.consumeGrant(grant)).toThrow(
      expect.objectContaining({ safetyCode: 'approval_expired' }),
    )
  })

  test('requestApproval refuses a denied action', async () => {
    const { engine } = engineWithAutoApprove()
    await expect(
      engine.requestApproval(
        { ...base, level: 'read_only' },
        { name: 'delete_file', input: { path: 'a.txt' } },
        'x',
      ),
    ).rejects.toBeInstanceOf(SafetyError)
  })

  test('requestApproval returns the human outcome', async () => {
    const { engine } = engineWithAutoApprove()
    const result = await engine.requestApproval(
      base,
      { name: 'delete_file', input: { path: 'a.txt' } },
      'Delete it',
    )
    expect(result.outcome).toBe('approved')
  })

  test('evaluate refuses malformed contexts without throwing', () => {
    const { engine } = engineWithAutoApprove()
    const evaluation = engine.evaluate(
      { botId: 'b', taskId: 't', workspaceDir: 'relative', level: 'read_only' },
      { name: 'read_file', input: { path: 'a' } },
    )
    expect(evaluation.decision).toBe('deny')
  })

  test('normalizeContext rejects a bad level and control characters', () => {
    const { engine } = engineWithAutoApprove()
    expect(() =>
      engine.normalizeContext({ ...base, level: 'root' as never }),
    ).toThrow(expect.objectContaining({ safetyCode: 'invalid_permission_context' }))
    expect(() => engine.normalizeContext({ ...base, botId: 'bot\u0000' })).toThrow(SafetyError)
    expect(() => engine.normalizeContext({ ...base, workspaceDir: '' })).toThrow(SafetyError)
  })

  test('normalized context has the workspace root trimmed', () => {
    const { engine } = engineWithAutoApprove()
    const normalized = engine.normalizeContext({ ...base, workspaceDir: 'C:\\work\\space\\' })
    expect(normalized.workspaceDir).toBe('C:\\work\\space')
    expect(Object.isFrozen(normalized)).toBe(true)
  })
})
