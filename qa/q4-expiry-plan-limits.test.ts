/**
 * Q4 — expiry and plan-limit paths, end to end through the local API.
 *
 * Expiry must block new bots, new tasks and starting/resuming queued work while
 * leaving every read path (bots, tasks, events, diagnostics) usable. The bot
 * allowance is enforced against the larger of the server's count and the local
 * count, and a deleted bot frees its slot. Offline grace is measured from the
 * last successful fetch: inside the window the cached plan still governs, one
 * millisecond past it new work is refused with an honest code.
 */
import { describe, expect, test } from 'bun:test'
import { cleanupDir, DAY_MS, makeClock, tempDir, waitFor } from './support/env.js'
import { forwardStepRunner, ScriptedHarness } from './support/harnesses.js'
import { startQaServer } from './support/server.js'

interface TaskDetail {
  readonly id: string
  readonly state: string
  readonly attempts: number
}

interface ErrorBody {
  readonly error: { readonly code: string; readonly message: string }
}

interface PlanView {
  readonly online: boolean
  readonly stale: boolean
  readonly error: { readonly code: string; readonly message: string } | null
  readonly entitlement: {
    readonly plan: string
    readonly status: string
    readonly botLimit: number
    readonly periodEndsAt: number | null
  } | null
}

function errorCode(body: unknown): string | null {
  const error = (body as ErrorBody | null)?.error
  return typeof error?.code === 'string' ? error.code : null
}

describe('Q4 expiry and plan limits', () => {
  test(
    'an expired trial blocks new bots and work but keeps history readable',
    async () => {
      const dir = tempDir('h1bot-qa-q4-expiry-')
      const clock = makeClock(Date.UTC(2026, 0, 10, 12))
      let botId = ''
      let doneTaskId = ''
      let queuedTaskId = ''

      // Seed real, finished history while the plan is still active.
      const active = await startQaServer({
        dir,
        clock,
        harness: new ScriptedHarness(),
        stepRunner: forwardStepRunner({
          type: 'agent.message',
          payload: { text: 'work recorded' },
        }),
        keepDir: true,
      })
      try {
        botId = (await active.json<{ id: string }>('POST', '/api/bots', { name: 'Existing' })).id
        const done = await active.json<TaskDetail>('POST', '/api/tasks', {
          botId,
          goal: 'finished earlier',
          todos: [{ id: 't1', title: 'work' }],
        })
        doneTaskId = done.id
        await active.json('POST', `/api/tasks/${done.id}/start`)
        await waitFor(
          () => active.json<TaskDetail>('GET', `/api/tasks/${done.id}`),
          (current) => current.state === 'done',
        )
        queuedTaskId = (
          await active.json<TaskDetail>('POST', '/api/tasks', {
            botId,
            goal: 'queued before expiry',
          })
        ).id
      } finally {
        await active.close()
      }

      // Reopen the same database with an expired trial.
      const expired = await startQaServer({
        dir,
        clock,
        harness: new ScriptedHarness(),
        entitlement: {
          plan: 'trial',
          status: 'expired',
          trialEndsAt: clock.now() - DAY_MS,
          periodEndsAt: null,
          botLimit: 2,
        },
        keepDir: true,
      })
      try {
        // History and inspection stay readable.
        const detail = await expired.json<TaskDetail>('GET', `/api/tasks/${doneTaskId}`)
        expect(detail.state).toBe('done')
        const events = await expired.json<readonly { type: string }[]>(
          'GET',
          `/api/tasks/${doneTaskId}/events`,
        )
        expect(events.map((event) => event.type)).toContain('task.done')
        expect(await expired.json<readonly unknown[]>('GET', '/api/tasks')).toHaveLength(2)
        expect(await expired.json<readonly unknown[]>('GET', '/api/bots')).toHaveLength(1)
        const diagnostics = await expired.json<{ runtime: { verify: { ok: boolean } } }>(
          'GET',
          '/api/diagnostics',
        )
        expect(diagnostics.runtime.verify.ok).toBe(true)

        // Every way to create or begin work is refused with plan_expired.
        const blocked: readonly (readonly [string, unknown])[] = [
          ['/api/bots', { name: 'Another bot' }],
          ['/api/tasks', { botId, goal: 'new work' }],
          [`/api/tasks/${queuedTaskId}/start`, undefined],
          [`/api/tasks/${queuedTaskId}/resume`, undefined],
          [`/api/tasks/${queuedTaskId}/transition`, { to: 'running' }],
        ]
        for (const [path, body] of blocked) {
          const response = await expired.jsonResult('POST', path, body)
          expect(response.status, `POST ${path}`).toBe(403)
          expect(errorCode(response.body), `POST ${path}`).toBe('plan_expired')
        }

        // Cancelling queued work is not new work and still succeeds.
        const cancelled = await expired.jsonResult<TaskDetail>(
          'POST',
          `/api/tasks/${queuedTaskId}/cancel`,
        )
        expect(cancelled.status).toBe(200)
        expect(cancelled.body.state).toBe('cancelled')

        // The plan surfaces answer 200 with the expired plan, not an error.
        // This machine is unpaired, so the boot refresh honestly reports it.
        const plan = await expired.json<PlanView>('GET', '/api/entitlement')
        expect(plan.online).toBe(false)
        expect(plan.error?.code).toBe('control_plane_unconfigured')
        expect(plan.stale).toBe(false)
        expect(plan.entitlement?.plan).toBe('trial')
        expect(plan.entitlement?.status).toBe('expired')
        const bootstrap = await expired.json<{ entitlement: { status: string } | null }>(
          'GET',
          '/api/bootstrap',
        )
        expect(bootstrap.entitlement?.status).toBe('expired')
      } finally {
        await expired.close()
        cleanupDir(dir)
      }
    },
    90_000,
  )

  test('the bot allowance uses the larger of the server count and the local count', async () => {
    // The server already reports the allowance used.
    const serverCounted = await startQaServer({
      entitlement: { plan: 'free', status: 'active', botLimit: 2, botsUsed: 2 },
    })
    try {
      const blocked = await serverCounted.jsonResult('POST', '/api/bots', { name: 'third' })
      expect(blocked.status).toBe(403)
      expect(errorCode(blocked.body)).toBe('bot_limit_reached')
      expect(await serverCounted.json<readonly unknown[]>('GET', '/api/bots')).toHaveLength(0)
    } finally {
      await serverCounted.close()
    }

    // Local bots are counted even when the server reports zero usage.
    const localCounted = await startQaServer({
      entitlement: { plan: 'free', status: 'active', botLimit: 2, botsUsed: 0 },
    })
    try {
      const first = await localCounted.json<{ id: string }>('POST', '/api/bots', { name: 'one' })
      await localCounted.json('POST', '/api/bots', { name: 'two' })
      const third = await localCounted.jsonResult('POST', '/api/bots', { name: 'three' })
      expect(third.status).toBe(403)
      expect(errorCode(third.body)).toBe('bot_limit_reached')
      expect((third.body as ErrorBody).error.message).toContain('2 bots')

      // A deleted bot no longer occupies a slot.
      await localCounted.json('DELETE', `/api/bots/${first.id}`)
      const replacement = await localCounted.jsonResult('POST', '/api/bots', {
        name: 'replacement',
      })
      expect(replacement.status).toBe(201)
      expect(await localCounted.json<readonly unknown[]>('GET', '/api/bots')).toHaveLength(2)
    } finally {
      await localCounted.close()
    }
  }, 60_000)

  test('offline grace keeps the cached plan until the lease ends, then refuses new work', async () => {
    const clock = makeClock(Date.UTC(2026, 1, 10, 9))
    const fetchedAt = clock.now() - 2 * 60_000
    const qa = await startQaServer({
      clock,
      fetchedAt,
      entitlement: {
        plan: 'monthly',
        status: 'active',
        periodEndsAt: clock.now() + 10 * DAY_MS,
      },
      env: {
        H1BOT_CONTROL_PLANE_URL: 'http://127.0.0.1:9',
        H1BOT_CONTROL_PLANE_TOKEN: 'qa-control-plane-token-0001',
        H1BOT_CONTROL_PLANE_TIMEOUT_MS: '3000',
        H1BOT_ENTITLEMENT_TTL_MS: '60000',
        H1BOT_OFFLINE_GRACE_MS: String(DAY_MS),
      },
    })
    try {
      // A refresh is attempted and fails; inside the window the cached plan rules.
      const plan = await qa.json<PlanView>('GET', '/api/entitlement?fresh=1')
      expect(plan.online).toBe(false)
      expect(plan.stale).toBe(true)
      expect(plan.error?.code).toBe('control_plane_unreachable')
      expect(plan.entitlement?.plan).toBe('monthly')

      const connectivity = await qa.json<{ online: boolean; leaseExpiresAt: number | null }>(
        'GET',
        '/api/connectivity',
      )
      expect(connectivity).toEqual({ online: false, leaseExpiresAt: fetchedAt + DAY_MS })

      const allowed = await qa.jsonResult('POST', '/api/bots', { name: 'grace bot' })
      expect(allowed.status).toBe(201)

      // One millisecond past the lease new work stops, history does not.
      clock.set(fetchedAt + DAY_MS + 1)
      const blocked = await qa.jsonResult('POST', '/api/bots', { name: 'too late' })
      expect(blocked.status).toBe(403)
      expect(errorCode(blocked.body)).toBe('control_plane_unreachable')
      expect(await qa.json<readonly unknown[]>('GET', '/api/bots')).toHaveLength(1)
      expect(await qa.json<readonly unknown[]>('GET', '/api/tasks')).toEqual([])
      expect((await qa.json<PlanView>('GET', '/api/entitlement')).online).toBe(false)
    } finally {
      await qa.close()
    }
  }, 60_000)
})
