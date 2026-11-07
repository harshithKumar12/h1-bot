import {
  InMemoryRuntime,
  InMemorySecrets,
  SECRET_KEYS,
  type Entitlement,
  type Task,
} from '@h1bot/contracts'
import {
  DEFAULT_MODEL,
  type AccountRecord,
  type BotRecord,
  type Connectivity,
  type DesktopDeps,
  type LiveStep,
  type PluginRecord,
  type RoutineRecord,
  type ThreadItem,
} from './types'
import { createMockPairingClient, type PairingClient } from './pairing-client'

/**
 * MOCK workspace data.
 *
 * Bots, threads, routines and the account have no frozen contract yet (S4/S7 own
 * them). Everything in this file is a local mock so the renderer can be built and
 * tested before those sessions merge. Runtime tasks, approvals and secrets still
 * go through the real `RuntimePort` / `SecretsPort` implementations so swapping
 * the mock for S7 is a one-file change. No demo value is a real credential.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export interface DesktopDepsOptions {
  readonly now?: number
  readonly entitlement?: Partial<Entitlement>
  readonly connectivity?: Connectivity
  readonly includeBots?: boolean
  readonly plugins?: readonly PluginRecord[]
  readonly openExternal?: (url: string) => void
  readonly pairing?: PairingClient
}

const ACCOUNT: AccountRecord = {
  email: 'ada@studio.dev',
  name: 'Ada Rao',
  initials: 'AR',
  computers: 2,
}

function seedBots(now: number): BotRecord[] {
  return [
    {
      id: 'bot_ledger',
      name: 'Ledger',
      initials: 'LE',
      tint: 'pink',
      status: 'needs_you',
      lastActivity: 'Wants to run npm install',
      lastActivityAt: now - 4 * MINUTE,
      createdAt: now - 120 * DAY,
      unread: 1,
      workspaceDir: 'C:\\Users\\ada\\Projects\\acme-site',
      permissionLevel: 'workspace_write',
      model: DEFAULT_MODEL,
      standingInstructions: 'Keep the dependency tree inside package.json. Never edit lockfiles by hand.',
    },
    {
      id: 'bot_scout',
      name: 'Scout',
      initials: 'SC',
      tint: 'sky',
      status: 'running',
      lastActivity: 'Checking the pricing page',
      lastActivityAt: now - 2 * MINUTE,
      createdAt: now - 90 * DAY,
      unread: 0,
      workspaceDir: 'C:\\Users\\ada\\Projects\\pricing-watch',
      permissionLevel: 'read_only',
      model: DEFAULT_MODEL,
      standingInstructions: 'Report only real changes. Never guess a value you did not read.',
    },
    {
      id: 'bot_atlas',
      name: 'Atlas',
      initials: 'AT',
      tint: 'amber',
      status: 'paused',
      lastActivity: 'Paused after 12 steps',
      lastActivityAt: now - 1 * HOUR,
      createdAt: now - 60 * DAY,
      unread: 0,
      workspaceDir: 'C:\\Users\\ada\\Projects\\weekly-report',
      permissionLevel: 'workspace_write',
      model: DEFAULT_MODEL,
      standingInstructions: 'Keep the report under one page and cite the run ids.',
    },
    {
      id: 'bot_iris',
      name: 'Iris',
      initials: 'IR',
      tint: 'mint',
      status: 'idle',
      lastActivity: 'Finished the weekly report',
      lastActivityAt: now - 1 * DAY,
      createdAt: now - 30 * DAY,
      unread: 0,
      workspaceDir: 'C:\\Users\\ada\\Projects\\build-notes',
      permissionLevel: 'read_only',
      model: DEFAULT_MODEL,
      standingInstructions: '',
    },
  ]
}

interface SeededTasks {
  readonly ledger: Task
  readonly scout: Task
  readonly atlas: Task
  readonly iris: Task
}

async function seedTasks(runtime: InMemoryRuntime): Promise<SeededTasks> {
  const base = {
    workspaceDir: 'C:\\Users\\ada\\Projects\\acme-site',
    permissionLevel: 'workspace_write' as const,
    model: DEFAULT_MODEL,
  }

  const ledger = await runtime.createTask({
    ...base,
    botId: 'bot_ledger',
    goal: 'Install the updated dependencies and fix whatever breaks.',
    idempotencyKey: 'mock-ledger-1',
  })
  await runtime.transition(ledger.id, 'running')
  await runtime.transition(ledger.id, 'waiting_approval')

  const scout = await runtime.createTask({
    ...base,
    workspaceDir: 'C:\\Users\\ada\\Projects\\pricing-watch',
    permissionLevel: 'read_only',
    botId: 'bot_scout',
    goal: 'Watch the pricing page and report real changes.',
    idempotencyKey: 'mock-scout-1',
  })
  await runtime.transition(scout.id, 'running')
  await runtime.checkpoint(scout.id, { stepId: 'step-4', label: 'Compared snapshots', state: { step: 4 } })

  const atlas = await runtime.createTask({
    ...base,
    workspaceDir: 'C:\\Users\\ada\\Projects\\weekly-report',
    botId: 'bot_atlas',
    goal: 'Audit the weekly report and cite the run ids.',
    idempotencyKey: 'mock-atlas-1',
  })
  await runtime.transition(atlas.id, 'running')
  await runtime.transition(atlas.id, 'paused')

  const iris = await runtime.createTask({
    ...base,
    workspaceDir: 'C:\\Users\\ada\\Projects\\build-notes',
    permissionLevel: 'read_only',
    botId: 'bot_iris',
    goal: "Summarise last week's builds.",
    idempotencyKey: 'mock-iris-1',
  })
  await runtime.transition(iris.id, 'running')
  await runtime.transition(iris.id, 'done')

  return { ledger, scout, atlas, iris }
}

function seedThreads(now: number, tasks: SeededTasks): Record<string, ThreadItem[]> {
  return {
    bot_ledger: [
      {
        kind: 'message',
        id: 'msg_ledger_1',
        role: 'user',
        text: 'Install the updated dependencies and fix whatever breaks.',
        ts: now - 2 * HOUR,
        attachments: [],
      },
      {
        kind: 'message',
        id: 'msg_ledger_2',
        role: 'agent',
        text: 'I reviewed package.json. The update touches three packages. I will install them, run the test suite, then fix whatever fails.',
        ts: now - 112 * MINUTE,
        attachments: [],
      },
      {
        kind: 'tool',
        id: 'tool_ledger_1',
        name: 'Read',
        summary: 'Read package.json',
        detail: '{\n  "dependencies": { "react": "19.3.1", "vite": "8.3.5" },\n  "devDependencies": { "@types/node": "22.7.5" }\n}',
        durationMs: 380,
        ts: now - 110 * MINUTE,
      },
      {
        kind: 'checkpoint',
        id: 'cp_ledger_1',
        label: 'Progress saved · reviewed the dependency tree',
        ts: now - 108 * MINUTE,
      },
      {
        kind: 'approval',
        id: 'appr_ledger_1',
        requestId: 'req_mock_ledger_1',
        taskId: tasks.ledger.id,
        operation: 'npm install --save-dev @types/node@22.7.5',
        workspaceDir: 'C:\\Users\\ada\\Projects\\acme-site',
        reason: 'Installing packages runs lifecycle scripts that can change files in your workspace.',
        ts: now - 4 * MINUTE,
      },
    ],
    bot_scout: [
      {
        kind: 'message',
        id: 'msg_scout_1',
        role: 'user',
        text: 'Watch the pricing page and tell me if anything changes.',
        ts: now - 40 * MINUTE,
        attachments: [],
      },
      {
        kind: 'message',
        id: 'msg_scout_2',
        role: 'agent',
        text: 'I will check the page every 30 minutes and save each snapshot. I will only message you when something actually changes.',
        ts: now - 39 * MINUTE,
        attachments: [],
      },
      {
        kind: 'tool',
        id: 'tool_scout_1',
        name: 'Read',
        summary: 'Read src/pricing.ts',
        detail: 'export const plans = { pro: 2900, team: 9900 }',
        durationMs: 120,
        ts: now - 20 * MINUTE,
      },
      {
        kind: 'checkpoint',
        id: 'cp_scout_1',
        label: 'Progress saved · step 4 of 6',
        ts: now - 18 * MINUTE,
      },
      {
        kind: 'message',
        id: 'msg_scout_3',
        role: 'agent',
        text: 'Found a price delta on the Pro plan. Running the test suite before I report it.',
        ts: now - 3 * MINUTE,
        attachments: [],
      },
    ],
    bot_atlas: [
      {
        kind: 'message',
        id: 'msg_atlas_1',
        role: 'user',
        text: 'Audit the weekly report and cite the run ids.',
        ts: now - 3 * HOUR,
        attachments: [],
      },
      {
        kind: 'message',
        id: 'msg_atlas_2',
        role: 'agent',
        text: 'Paused at your request after 12 steps. Nothing is running.',
        ts: now - 1 * HOUR,
        attachments: [],
      },
      {
        kind: 'checkpoint',
        id: 'cp_atlas_1',
        label: 'Progress saved · step 12 of 20',
        ts: now - 1 * HOUR,
      },
    ],
    bot_iris: [
      {
        kind: 'message',
        id: 'msg_iris_1',
        role: 'user',
        text: "Summarise last week's builds.",
        ts: now - 1 * DAY,
        attachments: [
          { id: 'att_iris_1', name: 'build-log.txt', kind: 'file', sizeLabel: '18 KB' },
        ],
      },
      {
        kind: 'message',
        id: 'msg_iris_2',
        role: 'agent',
        text: 'Done. Three builds passed, one flaked on the Windows job. I saved the summary to reports/week-44.md.',
        ts: now - 23 * HOUR,
        attachments: [],
      },
    ],
  }
}

function seedRoutines(): RoutineRecord[] {
  return [
    {
      id: 'routine_inbox',
      botId: 'bot_ledger',
      name: 'Morning inbox sweep',
      cadence: 'Every day at 08:00',
      nextRun: 'Tomorrow, 08:00',
      state: 'scheduled',
    },
    {
      id: 'routine_price',
      botId: 'bot_scout',
      name: 'Price watch snapshot',
      cadence: 'Every 30 minutes',
      nextRun: 'In 12 minutes',
      state: 'scheduled',
    },
    {
      id: 'routine_report',
      botId: 'bot_atlas',
      name: 'Weekly report audit',
      cadence: 'Mondays at 09:00',
      nextRun: 'Paused since yesterday',
      state: 'paused',
    },
  ]
}

function seedLiveSteps(): Record<string, LiveStep[]> {
  return {
    bot_ledger: [
      { id: 's1', label: 'Review package.json', done: true },
      { id: 's2', label: 'Install updated dependencies', done: false },
      { id: 's3', label: 'Run the test suite', done: false },
      { id: 's4', label: 'Fix anything that breaks', done: false },
    ],
    bot_scout: [
      { id: 's1', label: 'Read the pricing page', done: true },
      { id: 's2', label: 'Compare with the last snapshot', done: true },
      { id: 's3', label: 'Run the test suite', done: false },
      { id: 's4', label: 'Report if something changed', done: false },
    ],
    bot_atlas: [
      { id: 's1', label: 'Collect last week’s runs', done: true },
      { id: 's2', label: 'Check failures against the log', done: true },
      { id: 's3', label: 'Write the report', done: false },
      { id: 's4', label: 'Cite the run ids', done: false },
    ],
    bot_iris: [
      { id: 's1', label: 'Read the build log', done: true },
      { id: 's2', label: 'Group the failures', done: true },
      { id: 's3', label: 'Write the summary', done: true },
      { id: 's4', label: 'Save the report', done: true },
    ],
  }
}

function defaultEntitlement(now: number): Entitlement {
  return {
    accountId: 'acct_demo',
    plan: 'monthly',
    status: 'active',
    botLimit: 10,
    botsUsed: 4,
    deviceLimit: 3,
    trialEndsAt: now - 40 * DAY,
    periodEndsAt: now + 18 * DAY,
    features: { automation: true, integrations: true },
    updatedAt: now - HOUR,
  }
}

export async function createDesktopDeps(options: DesktopDepsOptions = {}): Promise<DesktopDeps> {
  const now = options.now ?? Date.now()
  const includeBots = options.includeBots !== false
  const runtime = new InMemoryRuntime()
  const secrets = new InMemorySecrets()
  // A saved key is represented by presence only; the UI never receives its value.
  await secrets.set(SECRET_KEYS.modelApiKey(DEFAULT_MODEL.provider), 'credential-stored-in-os-store')

  const tasks = await seedTasks(runtime)
  const bots = includeBots
    ? seedBots(now).map((bot) => {
        const taskId =
          bot.id === 'bot_ledger'
            ? tasks.ledger.id
            : bot.id === 'bot_scout'
              ? tasks.scout.id
              : bot.id === 'bot_atlas'
                ? tasks.atlas.id
                : tasks.iris.id
        return { ...bot, taskId }
      })
    : []

  const entitlement: Entitlement = {
    ...defaultEntitlement(now),
    ...options.entitlement,
    botsUsed: options.entitlement?.botsUsed ?? (includeBots ? 4 : 0),
  }

  return {
    runtime,
    secrets,
    account: ACCOUNT,
    entitlement,
    connectivity: options.connectivity ?? { online: true, leaseExpiresAt: null },
    bots,
    threads: includeBots ? seedThreads(now, tasks) : {},
    routines: includeBots ? seedRoutines() : [],
    liveSteps: includeBots ? seedLiveSteps() : {},
    plugins: [...(options.plugins ?? [])],
    pairing: options.pairing ?? createMockPairingClient(),
    now: options.now === undefined ? () => Date.now() : () => now,
    openExternal: options.openExternal ?? ((url) => globalThis.open(url, '_blank', 'noopener,noreferrer')),
  }
}

/** Trial, expiry and offline variants used by `?preview=` and by component tests. */
export function previewEntitlement(
  variant: 'trial' | 'trial-ended' | 'free' | 'free-over-limit' | 'expired' | 'monthly',
  now: number,
): Partial<Entitlement> {
  switch (variant) {
    case 'trial':
      return {
        plan: 'trial',
        status: 'trial',
        botLimit: 10,
        botsUsed: 4,
        trialEndsAt: now + 5 * DAY,
        periodEndsAt: null,
        features: { automation: false, integrations: false },
      }
    case 'trial-ended':
      return {
        plan: 'trial',
        status: 'expired',
        botLimit: 10,
        botsUsed: 4,
        trialEndsAt: now - DAY,
        periodEndsAt: null,
        features: { automation: false, integrations: false },
      }
    case 'free':
      return {
        plan: 'free',
        status: 'active',
        botLimit: 2,
        botsUsed: 2,
        trialEndsAt: now - DAY,
        periodEndsAt: null,
        features: { automation: false, integrations: false },
      }
    case 'free-over-limit':
      return {
        plan: 'free',
        status: 'active',
        botLimit: 2,
        botsUsed: 4,
        trialEndsAt: now - DAY,
        periodEndsAt: null,
        features: { automation: false, integrations: false },
      }
    case 'expired':
      return {
        plan: 'monthly',
        status: 'expired',
        botLimit: 10,
        botsUsed: 4,
        trialEndsAt: now - 40 * DAY,
        periodEndsAt: now - DAY,
        features: { automation: true, integrations: true },
      }
    case 'monthly':
      return defaultEntitlement(now)
  }
}


