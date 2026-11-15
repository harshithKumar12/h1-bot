import {
  InMemoryRuntime,
  InMemorySecrets,
  SECRET_KEYS,
  type ApprovalRequestRecord,
  type Entitlement,
  type ModelRef,
  type NotificationMessage,
  type PolicyDecisionRecord,
  type SecretsPort,
  type StandingApprovalRef,
  type Task,
} from '@h1bot/contracts'
import {
  type AccountRecord,
  type BotRecord,
  type Connectivity,
  type DesktopBackend,
  type DesktopDeps,
  type LiveStep,
  type ModelSettingsView,
  type PluginRecord,
  type RoutineRecord,
  type SettingsClient,
  type ThreadItem,
} from './types'
import { createMockPairingClient, type PairingClient } from './pairing-client'
import {
  memoryValuePreview,
  type MemoryClient,
  type MemoryEntryView,
  type MemoryUsageView,
} from './memory'
import type { VoiceInput } from './transcription'
import type {
  HarnessApprovalDecisionInput,
  HarnessAuditRecord,
  HarnessClientPort,
  HarnessPreviewVariant,
  HarnessTakeOverLease,
} from './harness'

/**
 * MOCK workspace data.
 *
 * Bots, threads, routines and the account have no frozen contract yet (S4/S7 own
 * them). Everything in this file is a local mock so `?preview=` screenshots and
 * tests can run before those sessions merge. It is never used for a normal
 * launch: `main.tsx` only imports it behind the explicit dev `?preview=` flag,
 * and every value here is deliberately neutral — no real person, brand, or
 * sample account. Runtime tasks, approvals and secrets still go through the
 * real `RuntimePort` / `SecretsPort` implementations.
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
  /** Replace the in-memory settings client (tests for the unconfigured state). */
  readonly settings?: SettingsClient
  /** Push-to-talk seam (D15); tests pass a fake, production passes the HTTP port. */
  readonly voice?: VoiceInput
  /**
   * Dev-only: attach a fixture `DesktopBackend` that answers the work-panel
   * routes, so `?preview=panel` screenshots show the wired views with rows.
   */
  readonly panelData?: boolean
  /**
   * Dev-only: fixture harness routes and an open harness panel, so the
   * `?preview=harness*` screenshots show the panel with real rows.
   */
  readonly harnessPreview?: HarnessPreviewVariant
}

const ACCOUNT: AccountRecord = {
  email: 'preview@local',
  name: 'Preview user',
  initials: 'PU',
  computers: 2,
}

/** The preview behaves like a configured install so screenshots show real rows. */
const PREVIEW_MODEL: ModelRef = {
  provider: 'openai-compatible',
  model: 'example-model',
}

const PREVIEW_MODEL_ENDPOINT = 'https://model.example.test/v1'

const BUILD_DIR = 'C:\\Users\\preview\\Projects\\build'
const RESEARCH_DIR = 'C:\\Users\\preview\\Projects\\research'
const REPORT_DIR = 'C:\\Users\\preview\\Projects\\report'
const NOTES_DIR = 'C:\\Users\\preview\\Projects\\notes'

function seedBots(now: number): BotRecord[] {
  return [
    {
      id: 'bot_build',
      name: 'Build bot',
      initials: 'BB',
      tint: 'pink',
      status: 'needs_you',
      lastActivity: 'Wants to run npm install',
      lastActivityAt: now - 4 * MINUTE,
      createdAt: now - 120 * DAY,
      unread: 1,
      workspaceDir: BUILD_DIR,
      permissionLevel: 'workspace_write',
      model: PREVIEW_MODEL,
      standingInstructions: 'Keep the dependency tree inside package.json. Never edit lockfiles by hand.',
    },
    {
      id: 'bot_research',
      name: 'Research bot',
      initials: 'RB',
      tint: 'sky',
      status: 'running',
      lastActivity: 'Checking the pricing page',
      lastActivityAt: now - 2 * MINUTE,
      createdAt: now - 90 * DAY,
      unread: 0,
      workspaceDir: RESEARCH_DIR,
      permissionLevel: 'read_only',
      model: PREVIEW_MODEL,
      standingInstructions: 'Report only real changes. Never guess a value you did not read.',
    },
    {
      id: 'bot_report',
      name: 'Report bot',
      initials: 'RB',
      tint: 'amber',
      status: 'paused',
      lastActivity: 'Paused after 12 steps',
      lastActivityAt: now - 1 * HOUR,
      createdAt: now - 60 * DAY,
      unread: 0,
      workspaceDir: REPORT_DIR,
      permissionLevel: 'workspace_write',
      model: PREVIEW_MODEL,
      standingInstructions: 'Keep the report under one page and cite the run ids.',
    },
    {
      id: 'bot_notes',
      name: 'Notes bot',
      initials: 'NB',
      tint: 'mint',
      status: 'idle',
      lastActivity: 'Finished the weekly report',
      lastActivityAt: now - 1 * DAY,
      createdAt: now - 30 * DAY,
      unread: 0,
      workspaceDir: NOTES_DIR,
      permissionLevel: 'read_only',
      model: PREVIEW_MODEL,
      standingInstructions: '',
    },
  ]
}

interface SeededTasks {
  readonly build: Task
  readonly research: Task
  readonly report: Task
  readonly notes: Task
}

async function seedTasks(runtime: InMemoryRuntime): Promise<SeededTasks> {
  const base = {
    workspaceDir: BUILD_DIR,
    permissionLevel: 'workspace_write' as const,
    model: PREVIEW_MODEL,
  }

  const build = await runtime.createTask({
    ...base,
    botId: 'bot_build',
    goal: 'Install the updated dependencies and fix whatever breaks.',
    idempotencyKey: 'mock-build-1',
  })
  await runtime.transition(build.id, 'running')
  await runtime.transition(build.id, 'waiting_approval')

  const research = await runtime.createTask({
    ...base,
    workspaceDir: RESEARCH_DIR,
    permissionLevel: 'read_only',
    botId: 'bot_research',
    goal: 'Watch the pricing page and report real changes.',
    idempotencyKey: 'mock-research-1',
  })
  await runtime.transition(research.id, 'running')
  await runtime.checkpoint(research.id, { stepId: 'step-4', label: 'Compared snapshots', state: { step: 4 } })

  const report = await runtime.createTask({
    ...base,
    workspaceDir: REPORT_DIR,
    botId: 'bot_report',
    goal: 'Audit the weekly report and cite the run ids.',
    idempotencyKey: 'mock-report-1',
  })
  await runtime.transition(report.id, 'running')
  await runtime.transition(report.id, 'paused')

  const notes = await runtime.createTask({
    ...base,
    workspaceDir: NOTES_DIR,
    permissionLevel: 'read_only',
    botId: 'bot_notes',
    goal: "Summarise last week's builds.",
    idempotencyKey: 'mock-notes-1',
  })
  await runtime.transition(notes.id, 'running')
  await runtime.transition(notes.id, 'done')

  return { build, research, report, notes }
}

function seedThreads(now: number, tasks: SeededTasks): Record<string, ThreadItem[]> {
  return {
    bot_build: [
      {
        kind: 'message',
        id: 'msg_build_1',
        role: 'user',
        text: 'Install the updated dependencies and fix whatever breaks.',
        ts: now - 2 * HOUR,
        attachments: [],
      },
      {
        kind: 'message',
        id: 'msg_build_2',
        role: 'agent',
        text: 'I reviewed package.json. The update touches three packages. I will install them, run the test suite, then fix whatever fails.',
        ts: now - 112 * MINUTE,
        attachments: [],
      },
      {
        kind: 'tool',
        id: 'tool_build_1',
        name: 'Read',
        summary: 'Read package.json',
        detail: '{\n  "dependencies": { "react": "19.3.1", "vite": "8.3.5" },\n  "devDependencies": { "@types/node": "22.7.5" }\n}',
        durationMs: 380,
        ts: now - 110 * MINUTE,
      },
      {
        kind: 'checkpoint',
        id: 'cp_build_1',
        label: 'Progress saved · reviewed the dependency tree',
        ts: now - 108 * MINUTE,
      },
      {
        kind: 'approval',
        id: 'appr_build_1',
        requestId: 'req_mock_build_1',
        taskId: tasks.build.id,
        operation: 'npm install --save-dev @types/node@22.7.5',
        workspaceDir: BUILD_DIR,
        reason: 'Installing packages runs lifecycle scripts that can change files in your workspace.',
        ts: now - 4 * MINUTE,
      },
    ],
    bot_research: [
      {
        kind: 'message',
        id: 'msg_research_1',
        role: 'user',
        text: 'Watch the pricing page and tell me if anything changes.',
        ts: now - 40 * MINUTE,
        attachments: [],
      },
      {
        kind: 'message',
        id: 'msg_research_2',
        role: 'agent',
        text: 'I will check the page every 30 minutes and save each snapshot. I will only message you when something actually changes.',
        ts: now - 39 * MINUTE,
        attachments: [],
      },
      {
        kind: 'tool',
        id: 'tool_research_1',
        name: 'Read',
        summary: 'Read src/pricing.ts',
        detail: 'export const plans = { pro: 2900, team: 9900 }',
        durationMs: 120,
        ts: now - 20 * MINUTE,
      },
      {
        kind: 'checkpoint',
        id: 'cp_research_1',
        label: 'Progress saved · step 4 of 6',
        ts: now - 18 * MINUTE,
      },
      {
        kind: 'message',
        id: 'msg_research_3',
        role: 'agent',
        text: 'Found a price delta on the Pro plan. Running the test suite before I report it.',
        ts: now - 3 * MINUTE,
        attachments: [],
      },
    ],
    bot_report: [
      {
        kind: 'message',
        id: 'msg_report_1',
        role: 'user',
        text: 'Audit the weekly report and cite the run ids.',
        ts: now - 3 * HOUR,
        attachments: [],
      },
      {
        kind: 'message',
        id: 'msg_report_2',
        role: 'agent',
        text: 'Paused at your request after 12 steps. Nothing is running.',
        ts: now - 1 * HOUR,
        attachments: [],
      },
      {
        kind: 'checkpoint',
        id: 'cp_report_1',
        label: 'Progress saved · step 12 of 20',
        ts: now - 1 * HOUR,
      },
    ],
    bot_notes: [
      {
        kind: 'message',
        id: 'msg_notes_1',
        role: 'user',
        text: "Summarise last week's builds.",
        ts: now - 1 * DAY,
        attachments: [
          { id: 'att_notes_1', name: 'build-log.txt', kind: 'file', sizeLabel: '18 KB' },
        ],
      },
      {
        kind: 'message',
        id: 'msg_notes_2',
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
      id: 'routine_build',
      botId: 'bot_build',
      name: 'Morning build sweep',
      cadence: 'Every day at 08:00',
      nextRun: 'Tomorrow, 08:00',
      state: 'scheduled',
    },
    {
      id: 'routine_research',
      botId: 'bot_research',
      name: 'Price watch snapshot',
      cadence: 'Every 30 minutes',
      nextRun: 'In 12 minutes',
      state: 'scheduled',
    },
    {
      id: 'routine_report',
      botId: 'bot_report',
      name: 'Weekly report audit',
      cadence: 'Mondays at 09:00',
      nextRun: 'Paused since yesterday',
      state: 'paused',
    },
  ]
}

function seedLiveSteps(): Record<string, LiveStep[]> {
  return {
    bot_build: [
      { id: 's1', label: 'Review package.json', done: true },
      { id: 's2', label: 'Install updated dependencies', done: false },
      { id: 's3', label: 'Run the test suite', done: false },
      { id: 's4', label: 'Fix anything that breaks', done: false },
    ],
    bot_research: [
      { id: 's1', label: 'Read the pricing page', done: true },
      { id: 's2', label: 'Compare with the last snapshot', done: true },
      { id: 's3', label: 'Run the test suite', done: false },
      { id: 's4', label: 'Report if something changed', done: false },
    ],
    bot_report: [
      { id: 's1', label: 'Collect last week’s runs', done: true },
      { id: 's2', label: 'Check failures against the log', done: true },
      { id: 's3', label: 'Write the report', done: false },
      { id: 's4', label: 'Cite the run ids', done: false },
    ],
    bot_notes: [
      { id: 's1', label: 'Read the build log', done: true },
      { id: 's2', label: 'Group the failures', done: true },
      { id: 's3', label: 'Write the summary', done: true },
      { id: 's4', label: 'Save the report', done: true },
    ],
  }
}

function unusedInPreview(name: string): Promise<never> {
  return Promise.reject(new Error(`${name} is not used in preview`))
}

const unused = unusedInPreview

function previewRouteDown(): Promise<never> {
  return Promise.reject(new Error('preview: the local harness routes are offline'))
}

function previewApprovals(taskId: string, now: number): ApprovalRequestRecord[] {
  const base = {
    taskId,
    botId: 'bot_build',
    status: 'pending' as const,
    mandatory: false,
    createdAt: now - 4 * MINUTE,
    expiresAt: now + 50 * MINUTE,
    escalationLevel: 0,
    bundleId: 'bundle_preview',
  }
  return [
    {
      ...base,
      id: 'req_preview_install',
      tool: 'npm install',
      args: { package: '@types/node', version: '22.7.5' },
      argsHash: 'hash-preview-install',
      tier: 'tier2',
      riskSummary:
        'Installing packages runs lifecycle scripts that can change files in your workspace.',
      proposedOutcome: 'npm install --save-dev @types/node@22.7.5',
      reason: 'Package installs run scripts from the package.',
      idempotencyKey: 'preview-install',
    },
    {
      ...base,
      id: 'req_preview_test',
      tool: 'npm test',
      args: { script: 'test' },
      argsHash: 'hash-preview-test',
      tier: 'tier1',
      riskSummary: 'The test script runs code from the project.',
      proposedOutcome: 'npm test',
      reason: 'A local command reports its result.',
      idempotencyKey: 'preview-test',
    },
  ]
}

function previewInboxMessage(now: number): NotificationMessage {
  return {
    id: 'msg_preview_install',
    kind: 'approval.request',
    taskId: 'task_preview',
    botId: 'bot_build',
    title: 'Approval requested: npm install',
    body: 'The bot wants to install a package.',
    requestId: 'req_preview_install',
    actions: [{ id: 'approve', label: 'Approve' }],
    createdAt: now - 4 * MINUTE,
  }
}

function previewStanding(now: number): StandingApprovalRef {
  return {
    id: 'standing_preview_install',
    tool: 'npm install',
    argsHash: 'hash-preview-install',
    tier: 'tier2',
    expiresAt: now + 2 * HOUR,
    uses: 1,
    maxUses: 3,
  }
}

function previewDecisions(taskId: string, now: number): PolicyDecisionRecord[] {
  return [
    {
      at: now - 6 * MINUTE,
      botId: 'bot_build',
      taskId,
      tool: 'workspace.read',
      argsHash: 'hash-preview-read',
      tier: 'tier0',
      decision: 'allow',
      reason: 'Reads inside the workspace never ask.',
      autoApproved: true,
    },
    {
      at: now - 3 * MINUTE,
      botId: 'bot_build',
      taskId,
      tool: 'npm install',
      argsHash: 'hash-preview-install',
      tier: 'tier2',
      decision: 'ask',
      reason: 'Package installs run scripts from the package.',
      autoApproved: false,
    },
  ]
}

function previewAudit(taskId: string, now: number): HarnessAuditRecord[] {
  return [
    {
      id: 'audit_preview_read',
      taskId,
      at: now - 6 * MINUTE,
      kind: 'policy.decision',
      tool: 'workspace.read',
      tier: 'tier0',
      decision: 'allow',
      reason: 'Reads inside the workspace never ask.',
    },
    {
      id: 'audit_preview_install',
      taskId,
      at: now - 3 * MINUTE,
      kind: 'approval.requested',
      tool: 'npm install',
      tier: 'tier2',
      decision: 'ask',
      requestId: 'req_preview_install',
    },
  ]
}

/**
 * Dev-only harness routes for `?preview=harness*`. Every value is read back by
 * the panel exactly like a live route; nothing here is imported by a normal
 * launch, which boots `src/bridge/live.ts` instead.
 */
function harnessPreviewClient(
  preview: HarnessPreviewVariant,
  taskId: string,
  now: number,
  accountName: string,
): HarnessClientPort {
  if (preview === 'error') {
    return {
      listApprovals: previewRouteDown,
      decide: previewRouteDown,
      tick: previewRouteDown,
      listInbox: previewRouteDown,
      autonomy: previewRouteDown,
      setAutonomy: previewRouteDown,
      standingApprovals: previewRouteDown,
      revokeStanding: previewRouteDown,
      budget: previewRouteDown,
      beginTakeOver: previewRouteDown,
      endTakeOver: previewRouteDown,
      takeOver: previewRouteDown,
      whyAutoApproved: previewRouteDown,
    }
  }

  const empty = preview === 'empty'
  const approvals = empty ? [] : previewApprovals(taskId, now)
  let lease: HarnessTakeOverLease | null = null

  return {
    listApprovals: async () => approvals,
    decide: async (input: HarnessApprovalDecisionInput) => {
      const found = approvals.find((row) => row.id === input.requestId)
      if (found === undefined) return previewRouteDown()
      return { ...found, status: input.outcome, decidedBy: input.decidedBy, decidedAt: now }
    },
    tick: async () => ({
      notified: [],
      reminders: empty ? [] : approvals.slice(0, 1),
      escalations: [],
      expired: [],
    }),
    listInbox: async () => (empty ? [] : [previewInboxMessage(now)]),
    autonomy: async (botId) => ({ botId, autonomy: 'act_within_limits' }),
    setAutonomy: async (botId, autonomy) => ({ botId, autonomy }),
    standingApprovals: async () => (empty ? [] : [previewStanding(now)]),
    revokeStanding: async (botId, approvalId) => ({ botId, approvalId, revoked: true }),
    budget: async () => ({
      usage: { tokens: 42_000, costUsd: 0.42, wallClockMs: 15 * MINUTE, toolCalls: 7 },
      limits: { maxTokens: 100_000, maxCostUsd: 2, maxWallClockMs: HOUR, maxToolCalls: 20 },
    }),
    beginTakeOver: async (input) => {
      lease = {
        taskId: input.taskId,
        holder: accountName,
        acquiredAt: now,
        expiresAt: now + HOUR,
      }
      return {
        decision: { granted: true, lease },
        task: { id: input.taskId, state: 'paused' },
      }
    },
    endTakeOver: async (input) => {
      lease = null
      return { taskId: input.taskId, released: true }
    },
    takeOver: async () => lease,
    whyAutoApproved: async () =>
      empty
        ? { decisions: [], audit: [] }
        : { decisions: previewDecisions(taskId, now), audit: previewAudit(taskId, now) },
  }
}

/**
 * Dev-only panel fixture used by `?preview=panel` screenshots: the same shapes
 * the L6 routes return, so the Review, Automation and All-files views render
 * real rows instead of their honest empty states. Nothing here reaches a live
 * launch — `main.tsx` only imports this module behind the dev preview flag.
 */
/**
 * Dev-only fixture for the Memory tab: the same shapes `/api/memory*` returns,
 * kept in memory so `?preview=panel` screenshots show real rows. It never
 * reaches a live launch.
 */
function memoryFixture(now: number): MemoryClient {
  let botEnabled = true
  const rows: MemoryEntryView[] = [
    {
      id: 'mem_tone',
      key: 'tone',
      kind: 'fact',
      value: 'Plain sentences, no exclamation marks.',
      tags: ['style'],
      createdAt: now - 3 * DAY,
      updatedAt: now - 2 * HOUR,
    },
    {
      id: 'mem_summary',
      key: 'task:task_ledger',
      kind: 'summary',
      value: { goal: 'Summarise the weekly notes', todos: ['Read inbox', 'Group by theme'] },
      tags: ['summary', 'task'],
      createdAt: now - 25 * MINUTE,
      updatedAt: now - 25 * MINUTE,
    },
    {
      id: 'mem_reports',
      key: 'reports-folder',
      kind: 'fact',
      value: { path: 'reports/weekly' },
      tags: ['paths'],
      createdAt: now - 4 * DAY,
      updatedAt: now - 4 * DAY,
    },
    {
      id: 'mem_workflow_proposed',
      key: 'workflow:task_ledger',
      kind: 'workflow',
      status: 'proposed',
      value: { name: 'Weekly notes summary', goal: 'Summarise the weekly notes into one page.' },
      tags: ['workflow', 'learned'],
      createdAt: now - 25 * MINUTE,
      updatedAt: now - 25 * MINUTE,
    },
    {
      id: 'mem_workflow_confirmed',
      key: 'workflow:task_triage',
      kind: 'workflow',
      status: 'confirmed',
      value: { name: 'Nightly triage', goal: 'Sort new issues into the triage queue.' },
      tags: ['workflow', 'learned'],
      createdAt: now - 2 * DAY,
      updatedAt: now - 2 * DAY,
    },
  ]

  const usage = (): MemoryUsageView => ({
    entries: rows.length,
    bytes: rows.reduce((sum, row) => sum + memoryValuePreview(row.value, 4_000).length, 0),
    budgetBytes: 262_144,
  })

  return {
    status: (botId) =>
      Promise.resolve({ enabled: true, botId, botEnabled, usage: usage(), entries: [...rows] }),
    optIn: (botId, enabled) => {
      botEnabled = enabled
      return Promise.resolve({ botId, botEnabled })
    },
    search: (_botId, text) =>
      Promise.resolve(
        rows.filter((row) =>
          `${row.key} ${memoryValuePreview(row.value, 4_000)}`
            .toLowerCase()
            .includes(text.trim().toLowerCase()),
        ),
      ),
    update: (id, patch) => {
      const row = rows.find((entry) => entry.id === id)
      if (row === undefined) return Promise.reject(new Error('memory_not_found'))
      const next: MemoryEntryView = {
        ...row,
        ...(patch.key === undefined ? {} : { key: patch.key }),
        ...(patch.value === undefined ? {} : { value: patch.value }),
        ...(patch.tags === undefined ? {} : { tags: [...patch.tags] }),
        updatedAt: now,
      }
      rows.splice(rows.indexOf(row), 1, next)
      return Promise.resolve(next)
    },
    remove: (id) => {
      const index = rows.findIndex((entry) => entry.id === id)
      if (index === -1) return Promise.resolve(false)
      rows.splice(index, 1)
      return Promise.resolve(true)
    },
    forgetAll: () => {
      const deleted = rows.length
      rows.splice(0, rows.length)
      return Promise.resolve(deleted)
    },
    exportBot: (botId) =>
      Promise.resolve({ version: 1, botId, exportedAt: now, usage: usage(), entries: [...rows] }),
    workflows: () => Promise.resolve(rows.filter((row) => row.kind === 'workflow')),
    setWorkflowStatus: (id, _botId, action) => {
      const row = rows.find((entry) => entry.id === id)
      if (row === undefined) return Promise.reject(new Error('memory_not_found'))
      const next: MemoryEntryView = {
        ...row,
        status: action === 'confirm' ? 'confirmed' : 'dismissed',
        updatedAt: now,
      }
      rows.splice(rows.indexOf(row), 1, next)
      return Promise.resolve(next)
    },
  }
}

function panelFixtureBackend(deps: DesktopDeps): DesktopBackend {
  return {
    refresh: () =>
      Promise.resolve({
        account: deps.account,
        entitlement: deps.entitlement,
        connectivity: deps.connectivity,
        bots: deps.bots,
        threads: deps.threads,
        liveSteps: deps.liveSteps,
        routines: deps.routines,
      }),
    createBot: () => unused('createBot'),
    updateBot: () => unused('updateBot'),
    deleteBot: () => unused('deleteBot'),
    canCreateBot: () => Promise.resolve(true),
    canStartTask: () => Promise.resolve(true),
    setRoutineState: () => unused('setRoutineState'),
    exportDiagnostics: () => Promise.resolve({}),
    subscribe: () => () => undefined,
    listCheckpoints: () =>
      Promise.resolve([
        { id: 'cp_after_install', label: 'After install', createdAt: 0, hasSnapshot: true, files: 2 },
        { id: 'cp_before_tests', label: 'Before tests', createdAt: 0, hasSnapshot: true, files: 1 },
      ]),
    checkpointDiff: (_taskId, checkpointId) =>
      Promise.resolve({
        checkpointId,
        truncated: false,
        files: [
          { path: 'package.json', status: 'modified', beforeBytes: 812, afterBytes: 903 },
          { path: 'bun.lock', status: 'modified', beforeBytes: 24_100, afterBytes: 25_640 },
        ],
      }),
    revertCheckpoint: () => Promise.resolve({ restored: ['package.json', 'bun.lock'], removed: [] }),
    listTriggers: () => Promise.resolve([{ id: 'trigger_morning', kind: 'schedule', enabled: true }]),
    listWorkflows: () =>
      Promise.resolve([{ id: 'workflow_triage', name: 'Nightly triage', enabled: false }]),
    listMcpServers: () =>
      Promise.resolve([
        { id: 'mcp_search', info: { name: 'Web search' }, tools: [{ name: 'search' }, { name: 'extract' }] },
      ]),
    workspaceTree: () =>
      Promise.resolve({
        path: '.',
        truncated: false,
        entries: [
          { path: 'docs', name: 'docs', type: 'directory', size: 0, mtimeMs: 0, depth: 0 },
          { path: 'docs/PROGRESS.md', name: 'PROGRESS.md', type: 'file', size: 76_123, mtimeMs: 0, depth: 1 },
          { path: 'src', name: 'src', type: 'directory', size: 0, mtimeMs: 0, depth: 0 },
          { path: 'src/app.ts', name: 'app.ts', type: 'file', size: 2_048, mtimeMs: 0, depth: 1 },
          { path: 'package.json', name: 'package.json', type: 'file', size: 903, mtimeMs: 0, depth: 0 },
          { path: 'README.md', name: 'README.md', type: 'file', size: 1_536, mtimeMs: 0, depth: 0 },
        ],
      }),
    memory: memoryFixture(deps.now()),
  }
}

function defaultEntitlement(now: number): Entitlement {
  return {
    accountId: 'acct_preview',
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

/**
 * MOCK settings store: the same view the local server returns, kept in memory.
 * `hasKey` is derived from SecretsPort on every read, so saving or deleting a key
 * through the dialog behaves like the real runtime. Nothing here touches browser
 * storage.
 */
function mockSettingsClient(secrets: SecretsPort): SettingsClient {
  let modelEndpoint: string | null = PREVIEW_MODEL_ENDPOINT
  let model: ModelRef | null = PREVIEW_MODEL

  const view = async (): Promise<ModelSettingsView> => ({
    modelEndpoint,
    model,
    hasKey: await secrets.has(SECRET_KEYS.modelApiKey(PREVIEW_MODEL.provider)),
  })

  return {
    read: view,
    save: async (patch) => {
      if (patch.modelEndpoint !== undefined) {
        const trimmed = patch.modelEndpoint === null ? '' : patch.modelEndpoint.trim().replace(/\/+$/, '')
        modelEndpoint = trimmed === '' ? null : trimmed
      }
      if (patch.model !== undefined) {
        model = patch.model === null || patch.model.model.trim() === '' ? null : patch.model
      }
      return view()
    },
    test: async (values) => {
      const endpoint = values?.modelEndpoint ?? modelEndpoint
      const tested = values?.model ?? model
      if (endpoint === null || endpoint.trim() === '') {
        return { ok: false, message: 'Add the endpoint base URL first.' }
      }
      if (tested === null || tested.model.trim() === '') {
        return { ok: false, message: 'Add the model name first.' }
      }
      if (!(await secrets.has(SECRET_KEYS.modelApiKey(tested.provider)))) {
        return { ok: false, message: 'Add an API key first.' }
      }
      return { ok: true, message: 'Connected. The endpoint answered for this model.' }
    },
  }
}

export async function createDesktopDeps(options: DesktopDepsOptions = {}): Promise<DesktopDeps> {
  const now = options.now ?? Date.now()
  const includeBots = options.includeBots !== false
  const runtime = new InMemoryRuntime()
  const secrets = new InMemorySecrets()
  // A saved key is represented by presence only; the UI never receives its value.
  await secrets.set(SECRET_KEYS.modelApiKey(PREVIEW_MODEL.provider), 'credential-stored-in-os-store')

  const tasks = await seedTasks(runtime)
  const bots = includeBots
    ? seedBots(now).map((bot) => {
        const taskId =
          bot.id === 'bot_build'
            ? tasks.build.id
            : bot.id === 'bot_research'
              ? tasks.research.id
              : bot.id === 'bot_report'
                ? tasks.report.id
                : tasks.notes.id
        return { ...bot, taskId }
      })
    : []

  const entitlement: Entitlement = {
    ...defaultEntitlement(now),
    ...options.entitlement,
    botsUsed: options.entitlement?.botsUsed ?? (includeBots ? 4 : 0),
  }

  const deps: DesktopDeps = {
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
    settings: options.settings ?? mockSettingsClient(secrets),
    now: options.now === undefined ? () => Date.now() : () => now,
    openExternal: options.openExternal ?? ((url) => globalThis.open(url, '_blank', 'noopener,noreferrer')),
    ...(options.voice === undefined ? {} : { voice: options.voice }),
    ...(options.harnessPreview === undefined
      ? {}
      : {
          harness: harnessPreviewClient(options.harnessPreview, tasks.build.id, now, ACCOUNT.name),
          harnessPreview: options.harnessPreview,
        }),
  }

  // Preview-only: a fixture backend so the wired work panel can be screenshotted.
  return options.panelData === true ? { ...deps, backend: panelFixtureBackend(deps) } : deps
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
