import type {
  ApprovalFilter,
  ApprovalRequestRecord,
  NotificationMessage,
  PolicyDecisionRecord,
  StandingApprovalRef,
} from '@h1bot/contracts'
import type { BotRecord } from '../src/renderer/data/types'
import type {
  HarnessAuditRecord,
  HarnessBudgetView,
  HarnessClientPort,
  HarnessWhyView,
} from '../src/renderer/data/harness'
import { NOW } from './helpers'

export const HOUR = 3_600_000

export const BOT_ID = 'bot_build'
export const TASK_ID = 'task_harness_preview'
export const ACCOUNT_NAME = 'Preview user'

export const BOT: BotRecord = {
  id: BOT_ID,
  name: 'Build bot',
  initials: 'BB',
  tint: 'pink',
  status: 'needs_you',
  lastActivity: 'Wants to run npm install',
  lastActivityAt: NOW - 4 * 60_000,
  unread: 1,
  workspaceDir: 'C:\\Users\\preview\\Projects\\build',
  permissionLevel: 'workspace_write',
  model: { provider: 'openai-compatible', model: '' },
  standingInstructions: '',
  taskId: TASK_ID,
}

export function approval(overrides: Partial<ApprovalRequestRecord> = {}): ApprovalRequestRecord {
  return {
    id: 'req_install',
    taskId: TASK_ID,
    botId: BOT_ID,
    tool: 'npm install',
    args: { package: '@types/node', version: '22.7.5' },
    argsHash: 'hash-install-1',
    tier: 'tier2',
    riskSummary: 'Installing packages runs lifecycle scripts that can change files in your workspace.',
    proposedOutcome: 'npm install --save-dev @types/node@22.7.5',
    reason: 'Package installs run scripts from the package.',
    status: 'pending',
    mandatory: false,
    createdAt: NOW - 4 * 60_000,
    expiresAt: NOW + HOUR,
    escalationLevel: 0,
    idempotencyKey: 'install-1',
    ...overrides,
  }
}

export function standing(overrides: Partial<StandingApprovalRef> = {}): StandingApprovalRef {
  return {
    id: 'standing_install',
    tool: 'npm install',
    argsHash: 'hash-install-1',
    tier: 'tier2',
    expiresAt: NOW + 2 * HOUR,
    uses: 1,
    maxUses: 3,
    ...overrides,
  }
}

export function inboxMessage(overrides: Partial<NotificationMessage> = {}): NotificationMessage {
  return {
    id: 'msg_install',
    kind: 'approval.request',
    taskId: TASK_ID,
    botId: BOT_ID,
    title: 'Approval requested: npm install',
    body: 'The bot wants to install a package.',
    requestId: 'req_install',
    actions: [{ id: 'approve', label: 'Approve' }],
    createdAt: NOW - 4 * 60_000,
    ...overrides,
  }
}

export function decision(overrides: Partial<PolicyDecisionRecord> = {}): PolicyDecisionRecord {
  return {
    at: NOW - 6 * 60_000,
    botId: BOT_ID,
    taskId: TASK_ID,
    tool: 'workspace.read',
    argsHash: 'hash-read-1',
    tier: 'tier0',
    decision: 'allow',
    reason: 'Reads inside the workspace never ask.',
    autoApproved: true,
    ...overrides,
  }
}

export function auditRow(overrides: Partial<HarnessAuditRecord> = {}): HarnessAuditRecord {
  return {
    id: 'audit_1',
    taskId: TASK_ID,
    at: NOW - 6 * 60_000,
    kind: 'policy.decision',
    tool: 'workspace.read',
    tier: 'tier0',
    decision: 'allow',
    reason: 'Reads inside the workspace never ask.',
    ...overrides,
  }
}

export function whyView(overrides: Partial<HarnessWhyView> = {}): HarnessWhyView {
  return { decisions: [decision()], audit: [auditRow()], ...overrides }
}

export function budgetView(overrides: Partial<HarnessBudgetView> = {}): HarnessBudgetView {
  return {
    usage: { tokens: 42_000, costUsd: 0.42, wallClockMs: 15 * 60_000, toolCalls: 7 },
    limits: { maxTokens: 100_000, maxCostUsd: 2, maxWallClockMs: HOUR, maxToolCalls: 20 },
    ...overrides,
  }
}

export const EMPTY_TICK = {
  notified: [],
  reminders: [],
  escalations: [],
  expired: [],
} as const

/**
 * A `HarnessClientPort` stub: every route resolves to an honest empty value
 * unless a test overrides it. Tests stub only this boundary; the components
 * themselves always run for real.
 */
export function stubHarness(overrides: Partial<HarnessClientPort> = {}): HarnessClientPort {
  return {
    listApprovals: () => Promise.resolve([]),
    decide: () => Promise.reject(new Error('decide was not expected in this test')),
    tick: () => Promise.resolve(EMPTY_TICK),
    listInbox: () => Promise.resolve([]),
    autonomy: (botId) => Promise.resolve({ botId, autonomy: 'act_within_limits' }),
    setAutonomy: (botId, autonomy) => Promise.resolve({ botId, autonomy }),
    standingApprovals: () => Promise.resolve([]),
    revokeStanding: (botId, approvalId) =>
      Promise.resolve({ botId, approvalId, revoked: true }),
    budget: () => Promise.resolve(budgetView()),
    beginTakeOver: (input) =>
      Promise.resolve({
        decision: {
          granted: true,
          lease: {
            taskId: input.taskId,
            holder: input.by,
            acquiredAt: NOW,
            expiresAt: NOW + HOUR,
          },
        },
        task: { id: input.taskId, state: 'paused' },
      }),
    endTakeOver: (input) => Promise.resolve({ taskId: input.taskId, released: true }),
    takeOver: () => Promise.resolve(null),
    whyAutoApproved: () => Promise.resolve({ decisions: [], audit: [] }),
    ...overrides,
  }
}

/** Every route rejects, so each surface exercises its error state. */
export function failingHarness(): HarnessClientPort {
  return {
    listApprovals: rejectRoute,
    decide: rejectRoute,
    tick: rejectRoute,
    listInbox: rejectRoute,
    autonomy: rejectRoute,
    setAutonomy: rejectRoute,
    standingApprovals: rejectRoute,
    revokeStanding: rejectRoute,
    budget: rejectRoute,
    beginTakeOver: rejectRoute,
    endTakeOver: rejectRoute,
    takeOver: rejectRoute,
    whyAutoApproved: rejectRoute,
  }
}

/**
 * The panel reads approvals twice: once scoped to the bot (the inbox) and once
 * to the task (the pre-flight bundle). This fake answers only the named scope,
 * so a test can prove the two lists are not the same rows.
 */
export function onlyIn(
  scope: 'bot' | 'task',
  rows: readonly ApprovalRequestRecord[],
): (filter?: ApprovalFilter) => Promise<readonly ApprovalRequestRecord[]> {
  return (filter) => {
    const matches =
      scope === 'bot' ? filter?.botId !== undefined : filter?.taskId !== undefined
    return Promise.resolve(matches ? rows : [])
  }
}

/** Copy the panel shows when some routes reject; the rest still render. */
export const PARTIAL_ERROR = 'Some harness details could not be loaded. The rest are shown.'

/** Copy the panel shows when every route rejects. */
export const ALL_ROUTES_DOWN = 'Could not load the harness from the local runtime.'

function rejectRoute(): Promise<never> {
  return Promise.reject(new Error('route down'))
}
