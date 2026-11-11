import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { MIGRATIONS, RuntimeDatabase } from '../src/index.js'
import { SqliteAuditLog } from '../src/audit/audit-log.js'

interface LogFixture {
  readonly dir: string
  readonly db: RuntimeDatabase
  readonly log: SqliteAuditLog
  readonly clock: { current: number }
  close(): void
}

function makeLog(): LogFixture {
  const dir = mkdtempSync(join(tmpdir(), 'h1bot-audit-'))
  const clock = { current: 1_700_000_000_000 }
  const db = new RuntimeDatabase(join(dir, 'audit.db'), MIGRATIONS, {
    backup: false,
    now: () => clock.current,
  })
  const log = new SqliteAuditLog(db, { now: () => clock.current })
  return {
    dir,
    db,
    log,
    clock,
    close() {
      db.close()
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Windows occasionally keeps a WAL handle briefly; temp dirs are disposable.
      }
    },
  }
}

const modelPayload = {
  prompt: 'Summarise the notes',
  response: 'Done',
  tokensIn: 120,
  tokensOut: 30,
  model: 'deepseek-chat',
  durationMs: 950,
}

describe('SqliteAuditLog', () => {
  test('allocates a monotonic seq per task and round-trips the payload', () => {
    const h = makeLog()
    try {
      const first = h.log.append({
        taskId: 'task_a',
        runId: 'run_1',
        type: 'model_call',
        payload: modelPayload,
      })
      h.clock.current += 5
      const second = h.log.append({
        taskId: 'task_a',
        runId: 'run_1',
        type: 'tool_call',
        payload: { tool: 'read', args: { path: 'notes.txt' }, result: { ok: true }, durationMs: 12, ok: true },
      })

      expect(first.seq).toBe(1)
      expect(second.seq).toBe(2)
      expect(first.ts).toBe(1_700_000_000_000)
      expect(second.ts).toBe(1_700_000_000_005)
      expect(first.id).not.toBe(second.id)

      const records = h.log.query({ taskId: 'task_a' })
      expect(records.map((record) => record.seq)).toEqual([1, 2])
      expect(records[0]).toMatchObject({ type: 'model_call', runId: 'run_1', payload: modelPayload })
      expect(records[1]).toMatchObject({
        type: 'tool_call',
        payload: { tool: 'read', args: { path: 'notes.txt' }, result: { ok: true }, durationMs: 12, ok: true },
      })
    } finally {
      h.close()
    }
  })

  test('a burst of appends never reuses a seq and never violates the unique index', () => {
    const h = makeLog()
    try {
      const ids = new Set<string>()
      for (let index = 0; index < 64; index += 1) {
        const record = h.log.append({
          taskId: 'task_burst',
          type: 'state_change',
          payload: { from: 'running', to: 'running', reason: `tick ${index}` },
        })
        ids.add(record.id)
      }
      const records = h.log.query({ taskId: 'task_burst' })
      expect(records).toHaveLength(64)
      expect(records.map((record) => record.seq)).toEqual(
        Array.from({ length: 64 }, (_, index) => index + 1),
      )
      expect(ids.size).toBe(64)

      const other = h.log.append({
        taskId: 'task_other',
        type: 'state_change',
        payload: { from: 'queued', to: 'running' },
      })
      expect(other.seq).toBe(1)
    } finally {
      h.close()
    }
  })

  test('query filters by type, runId, since and limit in seq order', () => {
    const h = makeLog()
    try {
      h.log.append({ taskId: 'task_q', runId: 'run_1', type: 'model_call', payload: modelPayload })
      h.log.append({
        taskId: 'task_q',
        runId: 'run_1',
        type: 'tool_call',
        payload: { tool: 'read', args: null, result: null, durationMs: 1, ok: true },
      })
      h.log.append({
        taskId: 'task_q',
        runId: 'run_2',
        type: 'approval',
        payload: { requestId: 'ap_1', tier: 'tier_2', decision: 'approved', decidedBy: 'human' },
      })
      h.log.append({
        taskId: 'task_q',
        runId: 'run_2',
        type: 'state_change',
        payload: { from: 'waiting_approval', to: 'running', reason: 'approved' },
      })

      expect(h.log.query({ taskId: 'task_q', type: 'approval' }).map((record) => record.seq)).toEqual([3])
      expect(h.log.query({ taskId: 'task_q', runId: 'run_2' }).map((record) => record.seq)).toEqual([3, 4])
      expect(h.log.query({ taskId: 'task_q', since: 2 }).map((record) => record.seq)).toEqual([3, 4])
      expect(h.log.query({ taskId: 'task_q', since: 1, limit: 2 }).map((record) => record.seq)).toEqual([2, 3])
      expect(h.log.query({ taskId: 'task_q', limit: 0 })).toEqual([])
      expect(h.log.query({ taskId: 'task_q', runId: 'run_1', since: 0, limit: 1 }).map((record) => record.seq)).toEqual([1])
    } finally {
      h.close()
    }
  })

  test('prune keeps the newest N and the seq watermark stays monotonic', () => {
    const h = makeLog()
    try {
      for (let index = 0; index < 5; index += 1) {
        h.log.append({
          taskId: 'task_prune',
          type: 'state_change',
          payload: { from: 'running', to: 'running', reason: `step ${index}` },
        })
      }

      expect(h.log.prune('task_prune', 2)).toBe(3)
      expect(h.log.query({ taskId: 'task_prune' }).map((record) => record.seq)).toEqual([4, 5])

      const next = h.log.append({
        taskId: 'task_prune',
        type: 'state_change',
        payload: { from: 'running', to: 'done' },
      })
      expect(next.seq).toBe(6)

      // Even a zero-length retention window keeps the newest row so seq cannot restart.
      expect(h.log.prune('task_prune', 0)).toBe(2)
      expect(h.log.query({ taskId: 'task_prune' }).map((record) => record.seq)).toEqual([6])
      expect(
        h.log.append({ taskId: 'task_prune', type: 'state_change', payload: { from: 'done', to: 'done' } }).seq,
      ).toBe(7)
      expect(h.log.prune('task_missing', 1)).toBe(0)
    } finally {
      h.close()
    }
  })
})
