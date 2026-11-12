import { describe, expect, test } from 'bun:test'
import type { StepContext, StepRunner } from '../src/index.js'
import { SqliteProgressStore } from '../src/index.js'
import { PROGRESS_MARKER, guardProgress, progressDigest } from '../src/progress.js'
import {
  PROGRESS_DIGEST_MARKER,
  compactionDigest,
} from '../../harness-adapter/src/context/progress-ledger.js'
import {
  cleanupDir,
  fixture,
  makeTempDir,
  makeWorkspace,
  openRuntime,
  seedTask,
  todos,
} from './helpers.js'

function recordingRunner(): { runner: StepRunner; seen: StepContext[] } {
  const seen: StepContext[] = []
  return {
    runner: {
      async run(context) {
        seen.push(context)
        return {}
      },
    },
    seen,
  }
}

describe('durable progress every turn (HX9)', () => {
  test('reads and rewrites the artifact per turn and prepends the digest', async () => {
    const { runner, seen } = recordingRunner()
    const f = await fixture({ stepRunner: runner })
    try {
      const { taskId } = await seedTask(f.runtime, f.workspace, {
        todos: todos('draft the reply', 'send the reply'),
        botInstructions: 'Always be kind.',
      })

      const result = await f.runtime.runTask(taskId)
      expect(result.status).toBe('done')
      expect(seen).toHaveLength(2)

      const first = seen[0]!.progress
      const second = seen[1]!.progress
      expect(first).toBeDefined()
      expect(first!.plan).toEqual(['draft the reply', 'send the reply'])
      expect(first!.openTodos).toEqual(['draft the reply', 'send the reply'])
      expect(first!.doneTodos).toEqual([])
      expect(second!.version).toBeGreaterThan(first!.version)
      expect(second!.doneTodos).toContain('draft the reply')
      expect(second!.openTodos).not.toContain('draft the reply')

      expect(seen[0]!.instructions).toContain(PROGRESS_MARKER)
      expect(seen[0]!.instructions).toContain('draft the reply')
      expect(seen[0]!.instructions).toContain('send the reply')
      expect(seen[0]!.instructions).toContain('Always be kind.')

      const stored = await new SqliteProgressStore(f.runtime.database).read(second!.runId)
      expect(stored?.version).toBe(second!.version)
    } finally {
      await f.close()
    }
  })

  test('reads the stored artifact again after a restart', async () => {
    const dir = makeTempDir()
    const workspace = makeWorkspace(dir)
    const firstSeen: StepContext[] = []
    const first = await openRuntime(dir, {
      stepRunner: {
        async run(context) {
          firstSeen.push(context)
          // Leave the second todo unfinished so a restart has real work to do.
          if (context.todo.title === 'send the reply') throw new Error('provider unavailable')
          return {}
        },
      },
    })
    let taskId: string
    try {
      const seeded = await seedTask(first, workspace, {
        todos: todos('draft the reply', 'send the reply'),
      })
      taskId = seeded.taskId
      const interrupted = await first.runTask(taskId)
      expect(interrupted.status).toBe('failed')
    } finally {
      await first.close()
    }
    const before = firstSeen.at(-1)!.progress!
    expect(before.doneTodos).toContain('draft the reply')

    // A new process on the same database: the artifact is read, not rebuilt.
    const reopenedSeen: StepContext[] = []
    const second = await openRuntime(dir, {
      stepRunner: {
        async run(context) {
          reopenedSeen.push(context)
          return {}
        },
      },
    })
    try {
      await second.runTask(taskId! as never)
      const after = reopenedSeen[0]?.progress
      expect(after).toBeDefined()
      expect(after!.plan).toEqual(before.plan)
      expect(after!.doneTodos).toContain('draft the reply')
      expect(after!.version).toBeGreaterThan(before.version)
    } finally {
      await second.close()
      cleanupDir(dir)
    }
  })

  test('matches the harness digest and guard rule exactly', () => {
    const artifact = {
      runId: 'task_1:0' as never,
      taskId: 'task_1' as never,
      plan: ['draft the reply', 'send the reply'],
      openTodos: ['draft the reply', 'send the reply'],
      doneTodos: [],
      summary: 'Goal',
      updatedAt: 1,
      version: 1,
    }

    expect(PROGRESS_MARKER).toBe(PROGRESS_DIGEST_MARKER)
    expect(progressDigest(artifact)).toBe(compactionDigest(artifact))

    const guarded = guardProgress(artifact, 'a summary that kept one item only')
    expect(guarded.ok).toBe(false)
    expect(guarded.missing).toEqual(['draft the reply', 'send the reply'])
    expect(guarded.compacted).toBe(progressDigest(artifact))
    expect(guardProgress(artifact, 'draft the reply and send the reply survive').ok).toBe(true)
  })
})
