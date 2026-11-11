import { describe, expect, test } from 'bun:test'
import type { ProgressArtifact, ProgressPort, RunId } from '@h1bot/contracts'
import {
  PROGRESS_DIGEST_MARKER,
  ProgressLedger,
  compactionDigest,
  guardCompaction,
  type ProgressLedgerPort,
} from '../src/context/progress-ledger.js'

function artifact(overrides: Partial<ProgressArtifact> = {}): ProgressArtifact {
  return {
    runId: 'run_1',
    taskId: 'task_1',
    plan: ['read the notes', 'write the summary'],
    openTodos: ['write the summary'],
    doneTodos: ['read the notes'],
    updatedAt: 1_700_000_000_000,
    version: 2,
    ...overrides,
  }
}

class RecordingProgress implements ProgressLedgerPort {
  readonly writes: ProgressArtifact[] = []
  readonly stored = new Map<RunId, ProgressArtifact>()
  stale = false

  async read(runId: RunId): Promise<ProgressArtifact | null> {
    return this.stored.get(runId) ?? null
  }

  async write(next: ProgressArtifact): Promise<unknown> {
    this.writes.push(next)
    if (this.stale) return { ok: false, reason: 'stale' }
    this.stored.set(next.runId, next)
    return { ok: true }
  }
}

describe('compactionDigest (HX9)', () => {
  test('is present verbatim in the compacted prompt and keeps the plan/todo order', () => {
    const digest = compactionDigest(artifact({ summary: 'halfway through the task' }))
    const compacted = `Earlier turns were compacted into this summary.\n\n${digest}\n\nContinue the task.`

    expect(compacted).toContain(digest)
    expect(digest.split('\n')[0]).toBe(PROGRESS_DIGEST_MARKER)
    expect(digest).toContain('  - read the notes')
    expect(digest).toContain('  - write the summary')
    expect(digest).toContain('halfway through the task')

    const positions = ['PLAN:', 'OPEN TODOS:', 'DONE TODOS:', 'SUMMARY:'].map((label) => digest.indexOf(label))
    expect(positions.every((index) => index >= 0)).toBe(true)
    // oxlint-disable-next-line unicorn/no-array-sort
    expect(positions).toEqual([...positions].sort((left, right) => left - right))
  })

  test('renders empty lists deterministically', () => {
    const digest = compactionDigest(artifact({ plan: [], openTodos: [], doneTodos: [] }))
    expect(digest).toContain('PLAN:\n  (none)')
    expect(digest).toContain('OPEN TODOS:\n  (none)')
    expect(digest).toContain('DONE TODOS:\n  (none)')
    expect(digest).toContain('SUMMARY:\n(none)')
  })
})

describe('guardCompaction (HX9)', () => {
  test('accepts a replacement that keeps every open and done todo', () => {
    const original = artifact()
    const replacement = 'Compacted: write the summary (still open), read the notes (done).'
    const result = guardCompaction(original, replacement)

    expect(result.ok).toBe(true)
    expect(result.compacted).toBe(replacement)
    expect(result.artifact).toBe(original)
    expect(result.missing).toEqual([])
  })

  test('keeps the original when a todo is dropped and reports the reason', () => {
    const original = artifact()
    const replacement = 'Compacted: read the notes (done).'
    const result = guardCompaction(original, replacement)

    expect(result.ok).toBe(false)
    expect(result.artifact).toBe(original)
    expect(result.compacted).toBe(compactionDigest(original))
    expect(result.compacted).toContain('write the summary')
    expect(result.missing).toEqual(['write the summary'])
    expect(result.reason).toContain('dropped')
    expect(result.reason).toContain('write the summary')
  })
})

describe('ProgressLedger', () => {
  test('a merged turn reads, merges, bumps the version once and writes once', async () => {
    const port = new RecordingProgress()
    port.stored.set('run_1', artifact({ version: 2, summary: 'older' }))
    const ledger = new ProgressLedger(port, { now: () => 1_234 })

    const result = await ledger.turn({
      runId: 'run_1',
      taskId: 'task_1',
      update: {
        plan: ['write the summary'],
        openTodos: ['send the report'],
        doneTodos: ['read the notes'],
        summary: 'halfway',
      },
    })

    expect(port.writes).toHaveLength(1)
    expect(result.written).toBe(true)
    expect(result.previous?.version).toBe(2)
    expect(result.artifact).toEqual({
      runId: 'run_1',
      taskId: 'task_1',
      plan: ['read the notes', 'write the summary'],
      openTodos: ['write the summary', 'send the report'],
      doneTodos: ['read the notes'],
      summary: 'halfway',
      updatedAt: 1_234,
      version: 3,
    })
  })

  test('the first turn starts at version 1 and a stale write never replaces newer progress', async () => {
    const port = new RecordingProgress()
    const ledger = new ProgressLedger(port, { now: () => 1 })

    const first = await ledger.turn({
      runId: 'run_1',
      taskId: 'task_1',
      update: { plan: ['step one'], openTodos: ['do it'] },
    })
    expect(first.previous).toBeNull()
    expect(first.artifact.version).toBe(1)
    expect(first.written).toBe(true)

    port.stale = true
    const stale = await ledger.turn({
      runId: 'run_1',
      taskId: 'task_1',
      update: { doneTodos: ['do it'] },
    })
    expect(stale.written).toBe(false)
    expect(stale.reason).toBe('stale')
    expect(stale.artifact.version).toBe(1)
    expect(stale.artifact.doneTodos).toEqual([])
    expect(port.stored.get('run_1')?.version).toBe(1)
  })

  test('a ProgressPort that throws on a stale write is handled, not propagated', async () => {
    const racing: ProgressPort = {
      async read() {
        return artifact({ version: 5 })
      },
      async write() {
        throw new Error('progress_version_stale')
      },
    }
    const ledger = new ProgressLedger(racing)
    const result = await ledger.turn({ runId: 'run_1', taskId: 'task_1', update: { openTodos: ['more'] } })

    expect(result.written).toBe(false)
    expect(result.reason).toBe('progress_version_stale')
    expect(result.artifact.version).toBe(5)
  })
})
