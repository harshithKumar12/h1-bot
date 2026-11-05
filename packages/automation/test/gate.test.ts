import { describe, expect, test } from 'bun:test'
import type { EntitlementPort } from '@h1bot/contracts'
import { AutomationError, automationErrorCode } from '../src/errors.js'
import { AutomationGate } from '../src/gate.js'
import { makeEntitlement, ACCOUNT, NOW } from './helpers.js'

function expectCode(error: unknown, code: string): void {
  expect(error).toBeInstanceOf(AutomationError)
  expect((error as AutomationError).code).toBe(code)
  expect(automationErrorCode(error)).toBe(code)
}

function port(entitlement = makeEntitlement(), canStart = true): EntitlementPort {
  return {
    async get() {
      return entitlement
    },
    async refresh() {
      return entitlement
    },
    async canCreateBot() {
      return canStart
    },
    async canStartTask() {
      return canStart
    },
  }
}

describe('AutomationGate', () => {
  test('fails closed without an EntitlementPort', async () => {
    const gate = new AutomationGate(undefined, () => NOW)
    await expect(gate.requireAutomation(ACCOUNT)).rejects.toMatchObject({ code: 'entitlement_missing' })
  })

  test('fails closed when the account has no entitlement', async () => {
    const gate = new AutomationGate(port(), () => NOW)
    const custom: EntitlementPort = {
      ...port(),
      async get() {
        return null
      },
    }
    await expect(new AutomationGate(custom, () => NOW).requireAutomation(ACCOUNT)).rejects.toMatchObject({
      code: 'entitlement_missing',
    })
    // sanity: the seeded port passes
    await expect(gate.requireAutomation(ACCOUNT)).resolves.toMatchObject({ accountId: ACCOUNT })
  })

  test('rejects an entitlement that belongs to another account', async () => {
    const gate = new AutomationGate(port(makeEntitlement({ accountId: 'acct_other' })), () => NOW)
    await expect(gate.requireAutomation(ACCOUNT)).rejects.toMatchObject({ code: 'entitlement_missing' })
  })

  test('gates automation by plan feature', async () => {
    const gate = new AutomationGate(
      port(makeEntitlement({ plan: 'free', features: { automation: false, integrations: false } })),
      () => NOW,
    )
    await expect(gate.requireAutomation(ACCOUNT)).rejects.toMatchObject({ code: 'automation_not_entitled' })
  })

  test('gates integrations by plan feature', async () => {
    const gate = new AutomationGate(
      port(makeEntitlement({ features: { automation: true, integrations: false } })),
      () => NOW,
    )
    await expect(gate.requireIntegrations(ACCOUNT)).rejects.toMatchObject({ code: 'integrations_not_entitled' })
  })

  test('blocks expired and cancelled plans for new work', async () => {
    for (const overrides of [
      { status: 'expired' as const },
      { status: 'cancelled' as const },
      { periodEndsAt: NOW - 1 },
      { trialEndsAt: NOW - 1, periodEndsAt: null },
    ]) {
      const gate = new AutomationGate(port(makeEntitlement(overrides)), () => NOW)
      await expect(gate.requireAutomation(ACCOUNT)).rejects.toMatchObject({ code: 'plan_expired' })
    }
  })

  test('allows an active monthly entitlement', async () => {
    const gate = new AutomationGate(port(), () => NOW)
    await expect(gate.requireIntegrations(ACCOUNT)).resolves.toMatchObject({ plan: 'monthly' })
  })

  test('requireRun also honours the shared task-start rule', async () => {
    const gate = new AutomationGate(port(makeEntitlement(), false), () => NOW)
    await expect(gate.requireRun(ACCOUNT)).rejects.toMatchObject({ code: 'plan_expired' })
  })

  test('a throwing canStartTask fails closed', async () => {
    const custom: EntitlementPort = {
      ...port(),
      async canStartTask() {
        throw new Error('control plane unavailable')
      },
    }
    await expect(new AutomationGate(custom, () => NOW).requireRun(ACCOUNT)).rejects.toMatchObject({
      code: 'plan_expired',
    })
  })

  test('AutomationError carries a stable code and name', () => {
    const error = new AutomationError('invalid_definition', 'bad definition', { field: 'x' })
    expect(error.name).toBe('AutomationError')
    expect(error.kind).toBe('fatal')
    expect(error.message).toBe('bad definition')
    expect(error.details).toEqual({ field: 'x' })
  })

  test('expectCode helper documents the error surface', () => {
    expectCode(new AutomationError('tool_failed', 'boom'), 'tool_failed')
  })
})
