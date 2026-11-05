import {
  InMemoryEntitlement,
  InMemoryPermission,
  InMemoryRuntime,
  InMemorySecrets,
  type Entitlement,
  type EventEnvelope,
  type PermissionPort,
  type RuntimePort,
} from '@h1bot/contracts'
import { InMemoryEventBus, RecordingNotifier } from '../src/registry.js'
import { AutomationManager, type AutomationManagerOptions, type RunnerSpec } from '../src/index.js'
import { hmacSha256Hex } from '../src/util.js'
import type { AutomationEvent, AutomationEventSink, TriggerLedger, WebhookRequest } from '../src/types.js'

export const ACCOUNT = 'acct_1'
export const OTHER_ACCOUNT = 'acct_2'
export const BOT = 'bot_1'

/** A fixed, far-future clock so period checks are deterministic. */
export const NOW = Date.UTC(2026, 0, 15, 12, 0, 0)

export const RUNNER: RunnerSpec = {
  botId: BOT,
  workspaceDir: 'D:/workspace',
  permissionLevel: 'workspace_write',
  model: { provider: 'test', model: 'test-model' },
}

export function makeEntitlement(overrides: Partial<Entitlement> = {}): Entitlement {
  return {
    accountId: ACCOUNT,
    plan: 'monthly',
    status: 'active',
    botLimit: 10,
    botsUsed: 0,
    deviceLimit: 3,
    trialEndsAt: null,
    periodEndsAt: Date.UTC(2030, 0, 1),
    features: { automation: true, integrations: true },
    updatedAt: 0,
    ...overrides,
  }
}

export interface Harness {
  readonly manager: AutomationManager
  readonly runtime: RuntimePort
  readonly permission: PermissionPort
  readonly entitlement: InMemoryEntitlement
  readonly secrets: InMemorySecrets
  readonly events: InMemoryEventBus
  readonly notifier: RecordingNotifier
}

/**
 * Build a manager wired to the contract doubles. Callers can override any port
 * (including disabling one) and add flags or drivers.
 */
export function harness(overrides: Partial<AutomationManagerOptions> = {}): Harness {
  const runtime = (overrides.runtime as RuntimePort | undefined) ?? new InMemoryRuntime()
  const permission = overrides.permission ?? new InMemoryPermission()
  const entitlement = new InMemoryEntitlement()
  entitlement.seed(makeEntitlement())
  const secrets = (overrides.secrets as InMemorySecrets | undefined) ?? new InMemorySecrets()
  const events = (overrides.eventSink as InMemoryEventBus | undefined) ?? new InMemoryEventBus()
  const notifier = (overrides.notifier as RecordingNotifier | undefined) ?? new RecordingNotifier()

  const manager = new AutomationManager({
    runtime,
    permission,
    entitlement,
    secrets,
    clock: () => NOW,
    ...overrides,
    // Keep a single sink/notifier instance shared with the returned harness.
    eventSink: events,
    notifier,
  })

  return { manager, runtime, permission, entitlement, secrets, events, notifier }
}

export function countingSink(): { sink: AutomationEventSink; events: AutomationEvent[] } {
  const events: AutomationEvent[] = []
  return { sink: { emit: (event) => void events.push(event) }, events }
}

export function fixedLedger(claims = true): TriggerLedger {
  const seen = new Set<string>()
  return {
    async claim(key: string): Promise<boolean> {
      if (!claims) return false
      if (seen.has(key)) return false
      seen.add(key)
      return true
    },
    async has(key: string): Promise<boolean> {
      return seen.has(key)
    },
  }
}

export function eventEnvelope(type: string, payload: unknown = {}, botId = BOT): EventEnvelope {
  return {
    id: `evt_${type}`,
    taskId: 'task_event',
    botId,
    seq: 1,
    type,
    ts: NOW,
    payload,
  }
}

export async function signedWebhook(
  secret: string,
  body: string,
  timestamp = NOW,
  deliveryId?: string,
): Promise<WebhookRequest> {
  const raw = String(timestamp)
  const signature = await hmacSha256Hex(secret, `${raw}.${body}`)
  return {
    body,
    headers: {
      'x-h1bot-signature': `sha256=${signature}`,
      'x-h1bot-timestamp': raw,
    },
    ...(deliveryId === undefined ? {} : { deliveryId }),
  }
}
