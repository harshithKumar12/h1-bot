import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { MIGRATIONS, RuntimeDatabase } from '../src/index.js'
import { SqliteAuditLog } from '../src/audit/audit-log.js'
import { buildTrajectory } from '../src/audit/trajectory.js'

const logs = new Map<RuntimeDatabase, string>()

function makeLog(): SqliteAuditLog {
  const dir = mkdtempSync(join(tmpdir(), 'h1bot-trajectory-'))
  const db = new RuntimeDatabase(join(dir, 'audit.db'), MIGRATIONS, { backup: false })
  // The temp dir is removed after the test closes the handle.
  logs.set(db, dir)
  return new SqliteAuditLog(db)
}

function closeLogs(): void {
  for (const [db, dir] of logs) {
    try {
      db.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // Windows occasionally keeps a WAL handle briefly; temp dirs are disposable.
    }
  }
  logs.clear()
}

describe('buildTrajectory', () => {
  test('rebuilds a three-step run with tool calls, an approval and state changes in order', () => {
    const log = makeLog()
    try {
      const taskId = 'task_traj'
      const runId = 'run_traj'
      log.append({
        taskId,
        runId,
        type: 'model_call',
        payload: { prompt: 'plan', response: 'read the notes', tokensIn: 100, tokensOut: 50, model: 'deepseek-chat', durationMs: 1000 },
      })
      log.append({
        taskId,
        runId,
        type: 'tool_call',
        payload: { tool: 'read', args: { path: 'notes.txt' }, result: { text: 'hi' }, durationMs: 120, ok: true },
      })
      log.append({
        taskId,
        runId,
        type: 'approval',
        payload: { requestId: 'ap_1', tier: 'tier_2', decision: 'approved', decidedBy: 'human' },
      })
      log.append({
        taskId,
        runId,
        type: 'state_change',
        payload: { from: 'running', to: 'paused', reason: 'awaiting human' },
      })
      log.append({
        taskId,
        runId,
        type: 'model_call',
        payload: { prompt: 'continue', response: 'write the summary', tokensIn: 200, tokensOut: 80, model: 'deepseek-chat', durationMs: 1200 },
      })
      log.append({
        taskId,
        runId,
        type: 'tool_call',
        payload: { tool: 'write', args: { path: 'summary.md' }, result: { ok: true }, durationMs: 80, ok: true },
      })
      log.append({
        taskId,
        runId,
        type: 'state_change',
        payload: { from: 'paused', to: 'running' },
      })
      log.append({
        taskId,
        runId,
        type: 'model_call',
        payload: { prompt: 'finish', response: 'done', tokensIn: 50, tokensOut: 20, model: 'deepseek-chat', durationMs: 800 },
      })
      log.append({
        taskId,
        runId,
        type: 'state_change',
        payload: { from: 'running', to: 'done', reason: 'goal met' },
      })

      const records = log.query({ taskId })
      const trajectory = buildTrajectory(records)

      expect(trajectory.taskId).toBe(taskId)
      expect(trajectory.runId).toBe(runId)
      expect(trajectory.steps).toHaveLength(3)
      expect(trajectory.steps.map((step) => step.modelCall?.prompt)).toEqual(['plan', 'continue', 'finish'])
      expect(trajectory.steps.map((step) => step.toolCalls.map((call) => call.tool))).toEqual([
        ['read'],
        ['write'],
        [],
      ])
      expect(trajectory.steps[0]?.approvals.map((approval) => approval.requestId)).toEqual(['ap_1'])
      expect(trajectory.steps[0]?.approvals[0]?.decision).toBe('approved')
      expect(trajectory.steps[0]?.stateChanges.map((change) => change.to)).toEqual(['paused'])
      expect(trajectory.steps[1]?.stateChanges.map((change) => change.to)).toEqual(['running'])
      expect(trajectory.steps[2]?.stateChanges.map((change) => change.to)).toEqual(['done'])

      const flattened = trajectory.steps.flatMap((step) => [
        ...(step.modelCall ? [step.modelCall.seq] : []),
        ...step.toolCalls.map((call) => call.seq),
        ...step.approvals.map((approval) => approval.seq),
        ...step.stateChanges.map((change) => change.seq),
      ])
      // oxlint-disable-next-line unicorn/no-array-sort
      expect(flattened).toEqual([...flattened].sort((left, right) => left - right))

      expect(trajectory.totals).toEqual({
        steps: 3,
        modelCalls: 3,
        toolCalls: 2,
        tokensIn: 350,
        tokensOut: 150,
        tokensTotal: 500,
        modelDurationMs: 3000,
        toolDurationMs: 200,
        approvalsAsked: 1,
        approvalsApproved: 1,
        approvalsRejected: 0,
      })
    } finally {
      closeLogs()
    }
  })

  test('a run with no approvals still builds and is deterministic', () => {
    const log = makeLog()
    try {
      const taskId = 'task_plain'
      log.append({
        taskId,
        type: 'model_call',
        payload: { prompt: 'one', response: 'a', tokensIn: 10, tokensOut: 5, model: 'deepseek-chat', durationMs: 100 },
      })
      log.append({
        taskId,
        type: 'model_call',
        payload: { prompt: 'two', response: 'b', tokensIn: 20, tokensOut: 10, model: 'deepseek-chat', durationMs: 200 },
      })

      const records = log.query({ taskId })
      const trajectory = buildTrajectory(records)
      expect(trajectory.steps).toHaveLength(2)
      expect(trajectory.steps.every((step) => step.approvals.length === 0)).toBe(true)
      expect(trajectory.totals.approvalsAsked).toBe(0)
      expect(trajectory.totals.approvalsApproved).toBe(0)
      expect(trajectory.totals.approvalsRejected).toBe(0)
      expect(trajectory.totals.tokensTotal).toBe(45)

      const shuffled = [records[1]!, records[0]!]
      expect(buildTrajectory(shuffled)).toEqual(trajectory)
    } finally {
      closeLogs()
    }
  })

  test('records before the first model call are not dropped, and empty input builds an empty trajectory', () => {
    const log = makeLog()
    try {
      log.append({
        taskId: 'task_lead',
        type: 'state_change',
        payload: { from: 'queued', to: 'running' },
      })
      log.append({
        taskId: 'task_lead',
        type: 'model_call',
        payload: { prompt: 'go', response: 'ok', tokensIn: 1, tokensOut: 1, model: 'm', durationMs: 10 },
      })

      const trajectory = buildTrajectory(log.query({ taskId: 'task_lead' }))
      expect(trajectory.steps).toHaveLength(2)
      expect(trajectory.steps[0]?.modelCall).toBeNull()
      expect(trajectory.steps[0]?.stateChanges.map((change) => change.from)).toEqual(['queued'])
      expect(trajectory.steps[1]?.modelCall?.prompt).toBe('go')

      expect(buildTrajectory([])).toEqual({
        taskId: null,
        runId: null,
        steps: [],
        totals: {
          steps: 0,
          modelCalls: 0,
          toolCalls: 0,
          tokensIn: 0,
          tokensOut: 0,
          tokensTotal: 0,
          modelDurationMs: 0,
          toolDurationMs: 0,
          approvalsAsked: 0,
          approvalsApproved: 0,
          approvalsRejected: 0,
        },
      })
    } finally {
      closeLogs()
    }
  })
})
