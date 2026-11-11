import { describe, expect, test } from 'bun:test'
import { InMemoryApproval } from '@h1bot/contracts'
import { InMemoryInboxStore, InboxChannel, InboxService, NotificationService } from '../src/index.js'
import { sampleMessage } from './helpers.js'

async function harness(): Promise<{
  approvals: InMemoryApproval
  store: InMemoryInboxStore
  service: InboxService
  channel: InboxChannel
  requestId: string
}> {
  const approvals = new InMemoryApproval({ now: () => 10_000 })
  const request = await approvals.create({
    taskId: 'task_1',
    botId: 'bot_1',
    tool: 'email.send',
    args: { host: 'mail.example.test' },
    argsHash: 'hash_1',
    tier: 'tier2',
    riskSummary: 'customer message',
    proposedOutcome: 'send one reply',
    reason: 'not covered by a standing approval',
    mandatory: false,
    createdAt: 1_000,
    expiresAt: 61_000,
    idempotencyKey: 'idem_1',
  })
  const store = new InMemoryInboxStore()
  const service = new InboxService({ store, approvals, now: () => 20_000 })
  const channel = new InboxChannel({ store })
  return { approvals, store, service, channel, requestId: request.id }
}

describe('InboxChannel + InboxService', () => {
  test('the channel queues what the service lists as pending', async () => {
    const testHarness = await harness()
    const message = sampleMessage({ id: 'ntf_inbox_1', requestId: testHarness.requestId })

    const delivery = await testHarness.channel.send(message)
    expect(delivery.ok).toBe(true)

    const pending = await testHarness.service.pending()
    expect(pending).toHaveLength(1)
    expect(pending[0]?.id).toBe('ntf_inbox_1')
    expect((await testHarness.store.list())[0]?.status).toBe('pending')
  })

  test('a reminder for the same request replaces the pending row', async () => {
    const testHarness = await harness()
    await testHarness.channel.send(sampleMessage({ id: 'ntf_a', kind: 'approval.request', requestId: testHarness.requestId }))
    await testHarness.channel.send(
      sampleMessage({ id: 'ntf_b', kind: 'approval.reminder', title: 'Still waiting', requestId: testHarness.requestId }),
    )

    const pending = await testHarness.service.pending()
    expect(pending).toHaveLength(1)
    expect(pending[0]?.id).toBe('ntf_b')
  })

  test('a resolved message clears the pending row and is informational', async () => {
    const testHarness = await harness()
    await testHarness.channel.send(sampleMessage({ id: 'ntf_c', requestId: testHarness.requestId }))
    await testHarness.channel.send(
      sampleMessage({ id: 'ntf_d', kind: 'approval.resolved', requestId: testHarness.requestId }),
    )

    expect(await testHarness.service.pending()).toEqual([])
    const entries = await testHarness.store.list()
    expect(entries.map((entry) => entry.status)).toEqual(['info'])
  })

  test('decide resolves through ApprovalPort and marks the item decided', async () => {
    const testHarness = await harness()
    const message = sampleMessage({ id: 'ntf_e', requestId: testHarness.requestId })
    await testHarness.service.enqueue(message)

    await testHarness.service.decide(testHarness.requestId, 'approved', 'ada')

    const stored = await testHarness.approvals.get(testHarness.requestId)
    expect(stored?.status).toBe('approved')
    expect(stored?.decidedBy).toBe('ada')
    expect(await testHarness.service.pending()).toEqual([])

    const entry = (await testHarness.store.list())[0]
    expect(entry?.status).toBe('decided')
    expect(entry?.outcome).toBe('approved')
    expect(entry?.decidedBy).toBe('ada')
    expect(entry?.decidedAt).toBe(20_000)
  })

  test('decideWithResult returns the scoped token for a resume', async () => {
    const testHarness = await harness()
    await testHarness.service.enqueue(sampleMessage({ id: 'ntf_f', requestId: testHarness.requestId }))

    const decision = await testHarness.service.decideWithResult(testHarness.requestId, 'approved', 'ada')
    expect(decision.outcome).toBe('approved')
    expect(decision.token?.approver).toBe('ada')
  })

  test('rejects an unknown request and a second decision', async () => {
    const testHarness = await harness()
    await expect(testHarness.service.decide('apr_missing', 'approved', 'ada')).rejects.toThrow(
      'inbox_item_not_found:apr_missing',
    )

    await testHarness.service.enqueue(sampleMessage({ id: 'ntf_g', requestId: testHarness.requestId }))
    await testHarness.service.decide(testHarness.requestId, 'rejected', 'ada')
    await expect(testHarness.service.decide(testHarness.requestId, 'approved', 'ada')).rejects.toThrow(
      'inbox_item_already_decided',
    )
  })

  test('a delivery through NotificationService fills the same queue', async () => {
    const testHarness = await harness()
    const service = new NotificationService({ channels: [testHarness.channel] })
    const deliveries = await service.send(
      sampleMessage({ id: 'ntf_h', requestId: testHarness.requestId, dedupeKey: 'approval:apr_1:request' }),
    )
    expect(deliveries.map((item) => item.channel)).toEqual(['inbox'])
    expect(await testHarness.service.pending()).toHaveLength(1)
  })
})
