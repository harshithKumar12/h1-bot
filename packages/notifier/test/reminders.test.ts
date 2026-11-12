import { describe, expect, test } from 'bun:test'
import {
  InMemoryDeliveryStore,
  NotificationScheduler,
  NotificationService,
  dueNotifications,
} from '../src/index.js'
import type { ReminderPolicy } from '../src/index.js'
import { RecordingChannel, requestRecord } from './helpers.js'

const POLICY: ReminderPolicy = { reminderAfterMs: 1_000, escalateAfterMs: 5_000 }
const decisionUrl = (requestId: string, action: 'approve' | 'reject'): string =>
  `http://127.0.0.1:9999/approvals/decision?requestId=${requestId}&action=${action}`

function schedulerFor(
  listRequests: () => ReturnType<typeof requestRecord>[],
  channel: RecordingChannel,
  store?: InMemoryDeliveryStore,
): NotificationScheduler {
  return new NotificationScheduler({
    notifications: new NotificationService({
      channels: [channel],
      ...(store === undefined ? {} : { store }),
    }),
    listRequests,
    decisionUrl,
    policy: POLICY,
  })
}

describe('dueNotifications', () => {
  test('returns the current stage only, exactly at the threshold', () => {
    const request = requestRecord({ createdAt: 1_000 })
    expect(dueNotifications([request], 1_999, POLICY)).toEqual([])

    const reminder = dueNotifications([request], 2_000, POLICY)
    expect(reminder).toHaveLength(1)
    expect(reminder[0]?.kind).toBe('reminder')
    expect(reminder[0]?.dueAt).toBe(2_000)

    const escalation = dueNotifications([request], 6_000, POLICY)
    expect(escalation).toHaveLength(1)
    expect(escalation[0]?.kind).toBe('escalation')
    expect(escalation[0]?.dueAt).toBe(6_000)
  })

  test('skips decided and expired requests, and treats an escalated one as past the reminder', () => {
    const requests = [
      requestRecord({ id: 'a', status: 'approved' }),
      requestRecord({ id: 'b', status: 'rejected' }),
      requestRecord({ id: 'c', status: 'expired' }),
    ]
    expect(dueNotifications(requests, 60_000, POLICY)).toEqual([])

    const escalatedEarly = dueNotifications(
      [requestRecord({ id: 'd', status: 'escalated', escalationLevel: 1, createdAt: 1_000 })],
      1_100,
      POLICY,
    )
    expect(escalatedEarly.map((intent) => intent.kind)).toEqual(['escalation'])
  })

  test('rejects a policy where escalation precedes the reminder', () => {
    expect(() => dueNotifications([], 0, { reminderAfterMs: 5_000, escalateAfterMs: 1_000 })).toThrow()
    expect(() => dueNotifications([], 0, { reminderAfterMs: -1, escalateAfterMs: 1_000 })).toThrow()
  })
})

describe('NotificationScheduler', () => {
  test('sends a reminder, then an escalation, with no duplicate sends', async () => {
    const channel = new RecordingChannel('inbox')
    const scheduler = schedulerFor(() => [requestRecord({ createdAt: 1_000 })], channel)

    expect(await scheduler.tick(1_500)).toEqual([])
    expect(channel.messages).toHaveLength(0)

    const reminder = await scheduler.tick(2_000)
    expect(reminder).toHaveLength(1)
    expect(reminder[0]?.ok).toBe(true)
    expect(channel.messages.map((message) => message.kind)).toEqual(['approval.reminder'])
    expect(channel.messages[0]?.dedupeKey).toBe('approval:apr_1:reminder')

    // The same tick again, and a later tick before escalation, send nothing new.
    expect(await scheduler.tick(2_000)).toEqual([])
    expect(await scheduler.tick(3_000)).toEqual([])
    expect(channel.messages).toHaveLength(1)

    const escalation = await scheduler.tick(6_000)
    expect(escalation).toHaveLength(1)
    expect(channel.messages.map((message) => message.kind)).toEqual([
      'approval.reminder',
      'approval.escalation',
    ])
    expect(channel.messages[1]?.dedupeKey).toBe('approval:apr_1:escalation')

    expect(await scheduler.tick(60_000)).toEqual([])
    expect(channel.messages).toHaveLength(2)
  })

  test('a tick that first runs after both thresholds sends only the escalation', async () => {
    const channel = new RecordingChannel('inbox')
    const scheduler = schedulerFor(() => [requestRecord({ createdAt: 1_000 })], channel)

    const deliveries = await scheduler.tick(6_000)
    expect(deliveries).toHaveLength(1)
    expect(channel.messages.map((message) => message.kind)).toEqual(['approval.escalation'])
  })

  test('dedupe survives a new scheduler when the delivery store is shared', async () => {
    const store = new InMemoryDeliveryStore()
    const first = new RecordingChannel('inbox')
    const second = new RecordingChannel('inbox')

    await schedulerFor(() => [requestRecord({ createdAt: 1_000 })], first, store).tick(2_000)
    const deliveries = await schedulerFor(() => [requestRecord({ createdAt: 1_000 })], second, store).tick(2_000)

    expect(deliveries).toEqual([])
    expect(first.messages).toHaveLength(1)
    expect(second.messages).toHaveLength(0)
  })

  test('a nudge that reached no channel is retried on the next tick', async () => {
    const channel = new RecordingChannel('inbox')
    channel.failWith = new Error('queue unavailable')
    const scheduler = schedulerFor(() => [requestRecord({ createdAt: 1_000 })], channel)

    // The service converts the adapter throw into a failed delivery, which also
    // releases the dedupe key.
    const failed = await scheduler.tick(2_000)
    expect(failed.every((item) => !item.ok)).toBe(true)
    expect(channel.messages).toHaveLength(0)

    channel.failWith = undefined
    const retried = await scheduler.tick(2_050)
    expect(retried.every((item) => item.ok)).toBe(true)
    expect(channel.messages).toHaveLength(1)
  })
})
