import { describe, expect, test } from 'bun:test'
import type {
  ApprovalResult,
  BrowserElement,
  PermissionContext,
  PermissionDecision,
  PermissionPort,
  ToolCall,
} from '@h1bot/contracts'
import { BrowserGate, classifyBrowserAction, hostAllowed } from '../../src/browser/gate.js'
import { BrowserError } from '../../src/browser/errors.js'

const context: PermissionContext = {
  botId: 'bot_1',
  taskId: 'task_1',
  workspaceDir: 'D:/workspace',
  level: 'workspace_write',
}

const elements: readonly BrowserElement[] = [
  { ref: 'e1', role: 'button', name: 'Continue' },
  { ref: 'e2', role: 'button', name: 'Sign in' },
  { ref: 'e3', role: 'password', name: 'Password' },
  { ref: 'e4', role: 'textbox', name: 'Your name' },
  { ref: 'e5', role: 'submit', name: 'Go' },
]

function recording(
  decision: PermissionDecision = 'ask',
  outcome: 'approved' | 'rejected' = 'approved',
): {
  readonly port: PermissionPort
  readonly checks: ToolCall[]
  readonly asks: ToolCall[]
} {
  const checks: ToolCall[] = []
  const asks: ToolCall[] = []
  const port: PermissionPort = {
    async check(_context, call) {
      checks.push(call)
      return decision
    },
    async requestApproval(_context, call, _reason): Promise<ApprovalResult> {
      asks.push(call)
      return { requestId: `approval_${asks.length}`, outcome, decidedAt: 1 }
    },
  }
  return { port, checks, asks }
}

function gateWith(decision: PermissionDecision = 'ask', outcome: 'approved' | 'rejected' = 'approved') {
  const recorder = recording(decision, outcome)
  const records: { tier: string; decision: string; action: string }[] = []
  const gate = new BrowserGate({
    context: () => context,
    permission: recorder.port,
    onDecision: (record) => records.push({ tier: record.tier, decision: record.decision, action: record.action }),
    now: () => 1,
  })
  return { gate, records, ...recorder }
}

describe('classifyBrowserAction', () => {
  test('reading and scrolling stay inside autonomy', () => {
    expect(classifyBrowserAction({ kind: 'wait', ms: 10 }).tier).toBe('tier0')
    expect(classifyBrowserAction({ kind: 'scroll', dy: 400 }).tier).toBe('tier1')
  })

  test('an allow-listed navigation is tier1 and anything else asks', () => {
    const allowed = ['example.com']
    expect(classifyBrowserAction({ kind: 'navigate', url: 'https://example.com/a' }, { allowedHosts: allowed }).tier).toBe(
      'tier1',
    )
    expect(
      classifyBrowserAction({ kind: 'navigate', url: 'https://other.test/a' }, { allowedHosts: allowed }).tier,
    ).toBe('tier2')
    expect(classifyBrowserAction({ kind: 'navigate', url: 'https://other.test/a' }).tier).toBe('tier2')
  })

  test('login, checkout and payment pages are tier3', () => {
    for (const url of [
      'https://shop.test/login',
      'https://shop.test/checkout',
      'https://shop.test/account/billing',
      'https://shop.test/pay?x=1',
    ]) {
      expect(classifyBrowserAction({ kind: 'navigate', url }).tier).toBe('tier3')
    }
  })

  test('non-web URLs and embedded credentials are a hard block', () => {
    expect(classifyBrowserAction({ kind: 'navigate', url: 'javascript:alert(1)' }).tier).toBe('tier4')
    expect(classifyBrowserAction({ kind: 'navigate', url: 'file:///etc/passwd' }).tier).toBe('tier4')
    expect(classifyBrowserAction({ kind: 'navigate', url: 'https://user:pass@example.com/' }).tier).toBe('tier4')
    expect(classifyBrowserAction({ kind: 'navigate', url: 'not a url' }).tier).toBe('tier4')
  })

  test('a plain click asks, a login or submit click is ask-always', () => {
    const plain = classifyBrowserAction({ kind: 'click', ref: 'e1' }, { elements })
    const login = classifyBrowserAction({ kind: 'click', ref: 'e2' }, { elements })
    const submit = classifyBrowserAction({ kind: 'click', ref: 'e5' }, { elements })
    const unknown = classifyBrowserAction({ kind: 'click', ref: 'e99' }, { elements })
    expect(plain.tier).toBe('tier2')
    expect(login.tier).toBe('tier3')
    expect(login.mandatory).toBe(true)
    expect(submit.tier).toBe('tier3')
    expect(unknown.tier).toBe('tier3')
  })

  test('typing into a password field is ask-always, elsewhere asks', () => {
    expect(classifyBrowserAction({ kind: 'type', ref: 'e3', text: 'x' }, { elements }).tier).toBe('tier3')
    expect(classifyBrowserAction({ kind: 'type', ref: 'e4', text: 'x' }, { elements }).tier).toBe('tier2')
    expect(classifyBrowserAction({ kind: 'type', ref: 'e99', text: 'x' }, { elements }).tier).toBe('tier3')
  })

  test('Enter submits, other keys are an ordinary ask', () => {
    expect(classifyBrowserAction({ kind: 'press', key: 'Enter' }).tier).toBe('tier3')
    expect(classifyBrowserAction({ kind: 'press', key: 'ArrowDown' }).tier).toBe('tier2')
  })

  test('hostAllowed supports exact hosts and one-level wildcards', () => {
    expect(hostAllowed('example.com', ['example.com'])).toBe(true)
    expect(hostAllowed('www.example.com', ['*.example.com'])).toBe(true)
    expect(hostAllowed('example.com', ['*.example.com'])).toBe(false)
    expect(hostAllowed('evil.test', ['example.com'])).toBe(false)
  })
})

describe('BrowserGate', () => {
  test('a tier1 action runs without asking and is recorded as allowed', async () => {
    const { gate, records, asks } = gateWith('ask')
    await gate.authorize({ kind: 'scroll', dy: 100 }, {}, 'agent')
    expect(asks.length).toBe(0)
    expect(records).toEqual([{ tier: 'tier1', decision: 'allow', action: 'scroll' }])
  })

  test('an allow-listed navigation does not ask', async () => {
    const { gate, asks } = gateWith('ask')
    await gate.authorize(
      { kind: 'navigate', url: 'https://example.com/docs' },
      { allowedHosts: ['example.com'] },
      'agent',
    )
    expect(asks.length).toBe(0)
  })

  test('a click asks once and proceeds when approved', async () => {
    const { gate, asks, records } = gateWith('ask', 'approved')
    await gate.authorize({ kind: 'click', ref: 'e1' }, { elements }, 'agent')
    expect(asks.length).toBe(1)
    expect(records.at(-1)).toEqual({ tier: 'tier2', decision: 'ask', action: 'click' })
  })

  test('a rejected approval stops the action before it runs', async () => {
    const { gate } = gateWith('ask', 'rejected')
    await expect(gate.authorize({ kind: 'click', ref: 'e1' }, { elements }, 'agent')).rejects.toMatchObject({
      code: 'browser_action_denied',
    })
  })

  test('a deny from the permission engine wins over the classifier', async () => {
    const { gate, asks } = gateWith('deny')
    await expect(gate.authorize({ kind: 'scroll', dy: 100 }, {}, 'agent')).rejects.toMatchObject({
      code: 'browser_action_blocked',
    })
    expect(asks.length).toBe(0)
  })

  test('a hard host boundary is refused before any approval', async () => {
    const { gate, asks } = gateWith('ask')
    await expect(
      gate.authorize({ kind: 'navigate', url: 'https://evil.test/' }, { allowedHosts: ['example.com'] }, 'agent'),
    ).rejects.toMatchObject({ code: 'browser_host_not_allowed' })
    expect(asks.length).toBe(0)
  })

  test('tier4 is refused even when the permission engine would allow it', async () => {
    const { gate, asks } = gateWith('allow')
    await expect(
      gate.authorize({ kind: 'navigate', url: 'javascript:alert(1)' }, {}, 'agent'),
    ).rejects.toMatchObject({ code: 'browser_action_blocked' })
    expect(asks.length).toBe(0)
  })

  test('a human taking over is consent in person but cannot cross a hard block', async () => {
    const user = gateWith('ask')
    await user.gate.authorize({ kind: 'click', ref: 'e2' }, { elements }, 'user')
    expect(user.asks.length).toBe(0)
    expect(user.records.at(-1)?.decision).toBe('allow')

    const blocked = gateWith('allow')
    await expect(
      blocked.gate.authorize({ kind: 'navigate', url: 'javascript:alert(1)' }, {}, 'user'),
    ).rejects.toMatchObject({ code: 'browser_action_blocked' })
  })

  test('no approval channel means no ask-tier agent action', async () => {
    const gate = new BrowserGate({ context: () => context, now: () => 1 })
    await expect(
      gate.authorize({ kind: 'click', ref: 'e1' }, { elements }, 'agent'),
    ).rejects.toBeInstanceOf(BrowserError)
    // Reading is still fine without a permission port.
    await gate.authorize({ kind: 'wait', ms: 1 }, {}, 'agent')
  })

  test('the audit call never carries typed text or a query string', async () => {
    const { gate, asks } = gateWith('ask')
    await gate.authorize({ kind: 'type', ref: 'e4', text: 'secret value' }, { elements }, 'agent')
    await gate.authorize(
      { kind: 'navigate', url: 'https://example.com/path?token=abc' },
      {},
      'agent',
    )
    const serialised = JSON.stringify(asks)
    expect(serialised).not.toContain('secret value')
    expect(serialised).not.toContain('token=abc')
    expect(serialised).toContain('https://example.com/path')
  })
})
