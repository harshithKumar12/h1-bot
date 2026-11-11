import { describe, expect, test } from 'bun:test'
import { buildApprovalNotification, safeKeyArgs } from '../src/index.js'
import { requestRecord } from './helpers.js'

const decisionUrl = (requestId: string, action: 'approve' | 'reject'): string =>
  `http://127.0.0.1:9999/approvals/decision?requestId=${requestId}&action=${action}&expiresAt=61000&signature=abc`

describe('buildApprovalNotification', () => {
  test('a request names the tool, risk and both authenticated actions', () => {
    const message = buildApprovalNotification(requestRecord(), { kind: 'request', decisionUrl, now: () => 5_000 })

    expect(message.kind).toBe('approval.request')
    expect(message.taskId).toBe('task_1')
    expect(message.botId).toBe('bot_1')
    expect(message.tool).toBe('email.send')
    expect(message.requestId).toBe('apr_1')
    expect(message.title).toContain('email.send')
    expect(message.riskSummary).toContain('tier2')
    expect(message.riskSummary).toContain('customer message')
    expect(message.createdAt).toBe(5_000)
    expect(message.dedupeKey).toBe('approval:apr_1:request')

    expect(message.actions.map((action) => action.id)).toEqual(['approve', 'reject'])
    expect(message.actions[0]?.url).toContain('action=approve')
    expect(message.actions[1]?.url).toContain('action=reject')
    expect(message.actions.every((action) => action.url?.includes('requestId=apr_1'))).toBe(true)
    expect(message.body).toContain('Send the draft reply to Ada')
    expect(message.body).toContain('tier2')
  })

  test('reminder, escalation and resolved map to their notification kinds', () => {
    const reminder = buildApprovalNotification(requestRecord(), { kind: 'reminder', decisionUrl })
    const escalation = buildApprovalNotification(requestRecord(), { kind: 'escalation', decisionUrl })
    expect(reminder.kind).toBe('approval.reminder')
    expect(reminder.title).toContain('Still waiting')
    expect(escalation.kind).toBe('approval.escalation')
    expect(escalation.title).toContain('Escalated')
    expect(escalation.dedupeKey).toBe('approval:apr_1:escalation')

    const resolved = buildApprovalNotification(
      requestRecord({ status: 'approved', decidedBy: 'ada', decidedAt: 70_000 }),
      { kind: 'resolved', decisionUrl },
    )
    expect(resolved.kind).toBe('approval.resolved')
    expect(resolved.title).toContain('Approved')
    expect(resolved.body).toContain('ada')
    expect(resolved.actions).toEqual([])
  })

  test('key arguments never include a body, headers or a secret', () => {
    const message = buildApprovalNotification(
      requestRecord({
        args: {
          host: 'mail.example.test',
          path: '/v1/messages',
          recipient: 'ada@example.test',
          amount: 250,
          body: 'Dear Ada, your refund is on the way. CUSTOMER SECRET TEXT',
          headers: { authorization: 'Bearer sk-live-1234567890' },
          secret: 'sk-live-1234567890',
          url: 'https://api.example.test/send?token=super-secret-token',
        },
      }),
      { kind: 'request', decisionUrl },
    )

    expect(message.keyArgs).toEqual({
      host: 'mail.example.test',
      path: '/v1/messages',
      recipient: 'ada@example.test',
      amount: '250',
    })
    const serialized = JSON.stringify(message)
    expect(serialized).not.toContain('CUSTOMER SECRET TEXT')
    expect(serialized).not.toContain('sk-live-1234567890')
    expect(serialized).not.toContain('super-secret-token')
    expect(serialized).not.toContain('authorization')
  })

  test('a url argument contributes only host and path', () => {
    const args = safeKeyArgs({ url: 'https://api.example.test/v1/send?token=abc#frag' })
    expect(args).toEqual({ host: 'api.example.test', path: '/v1/send' })
  })

  test('long values are collapsed to one bounded line', () => {
    const args = safeKeyArgs({ recipient: `ada@example.test\nBcc: eve@example.test ${'x'.repeat(400)}` })
    expect(args.recipient).not.toContain('\n')
    expect((args.recipient ?? '').length).toBeLessThanOrEqual(200)
  })

  test('a bundle id is shown, and args that are not a record yield no keys', () => {
    const message = buildApprovalNotification(
      requestRecord({ bundleId: 'bundle_1', args: ['not', 'a', 'record'] }),
      { kind: 'request', decisionUrl },
    )
    expect(message.keyArgs).toBeUndefined()
    expect(message.body).toContain('bundle_1')
  })
})
