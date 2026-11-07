/**
 * L1 end-to-end re-verification for W5, W7, D11 (partial), D13, G1 and G2.
 *
 * Nothing is mocked across a process boundary: this script boots the real
 * `apps/api` control plane (MemoryStore + FakePaymentProvider + real config)
 * over a real Bun HTTP socket, points the real `packages/runtime-server`
 * loopback server at it, and drives both with the same clients the website and
 * the desktop renderer use:
 *
 *   website      -> apps/web `createHttpApi` (generated contract operations)
 *   desktop      -> packages/runtime-server loopback API + apps/desktop plan rules
 *
 * Evidence is written to `docs/qa/verification.md`. Run from the repo root:
 *
 *   bun docs/qa/verify-l1.ts
 */
import { createHmac } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  makeEvent,
  type Entitlement,
  type EventEnvelope,
  type HarnessPort,
  type HarnessRun,
  type HarnessStartOptions,
  type PermissionContext,
  type PermissionPort,
  type ToolCall,
} from '../../packages/contracts/src/index.js'
import { createApi, FakePaymentProvider, loadConfig, MemoryStore } from '../../apps/api/src/index.js'
import { DurableRuntime } from '../../packages/runtime/src/index.js'
import { InMemorySecretStore } from '../../packages/safety/src/index.js'
import { loadServerConfig, startLocalServer } from '../../packages/runtime-server/src/index.js'
import { createHttpApi } from '../../apps/web/src/api/client.js'
import {
  buildBanners,
  effectiveBotLimit,
  isLocked,
  readOnlyBotIds,
  usableBotIds,
} from '../../apps/desktop/src/renderer/lib/plan.js'

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const OUT = join(ROOT, 'docs', 'qa', 'verification.md')

const WEBHOOK_SECRET = 'qa-webhook-secret'
const DAY = 24 * 60 * 60 * 1000

interface Check {
  readonly id: string
  readonly text: string
  readonly ok: boolean
  readonly detail: string
}

const checks: Check[] = []
const notes: Record<string, string> = {}

function record(id: string, text: string, ok: boolean, detail = ''): void {
  checks.push({ id, text, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${text}${detail === '' ? '' : `  (${detail})`}`)
}

function expect(id: string, text: string, condition: boolean, detail = ''): void {
  record(id, text, condition, detail)
}

async function section<T>(id: string, text: string, run: () => Promise<T>): Promise<T | null> {
  console.log(`\n# ${id} ${text}`)
  try {
    return await run()
  } catch (error) {
    record(id, `${text} — threw`, false, error instanceof Error ? error.message : String(error))
    return null
  }
}

// ---------------------------------------------------------------- fakes

class FakeHarness implements HarnessPort {
  private counter = 0
  private readonly runs = new Map<string, { options: HarnessStartOptions; seq: number }>()
  readonly started: HarnessStartOptions[] = []

  async start(options: HarnessStartOptions): Promise<HarnessRun> {
    this.counter += 1
    const runId = `run_qa_${this.counter}`
    this.runs.set(runId, { options, seq: 0 })
    this.started.push(options)
    return { runId }
  }

  async stream(runId: string, handler: (event: EventEnvelope) => void, signal?: AbortSignal): Promise<void> {
    const run = this.runs.get(runId)
    if (run === undefined) return
    run.seq += 1
    handler(
      makeEvent(
        {
          taskId: run.options.taskId,
          botId: run.options.botId,
          type: 'agent.message',
          payload: { text: `Working on: ${run.options.goal}` },
        },
        run.seq,
      ),
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
    if (signal?.aborted) return
    run.seq += 1
    handler(
      makeEvent(
        {
          taskId: run.options.taskId,
          botId: run.options.botId,
          type: 'agent.message',
          payload: { text: 'Done with this step.' },
        },
        run.seq,
      ),
    )
  }

  async callTool(_request: { runId: string; call: ToolCall }): Promise<{ ok: boolean }> {
    return { ok: true }
  }

  async stop(_runId: string): Promise<void> {
    return undefined
  }

  isRunning(_runId: string): boolean {
    return false
  }
}

class AllowAll implements PermissionPort {
  async check(_context: PermissionContext, _call: ToolCall): Promise<'allow'> {
    return 'allow'
  }

  async requestApproval(
    context: PermissionContext,
    _call: ToolCall,
    _reason: string,
  ): Promise<{ requestId: never; outcome: 'approved'; decidedAt: number }> {
    return { requestId: `apr_${context.taskId}` as never, outcome: 'approved', decidedAt: Date.now() }
  }
}

// ---------------------------------------------------------------- helpers

interface JsonResponse {
  readonly status: number
  readonly body: unknown
}

async function apiCall(
  base: string,
  method: string,
  path: string,
  options: { token?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {},
): Promise<JsonResponse> {
  const headers: Record<string, string> = { accept: 'application/json', ...(options.headers ?? {}) }
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`
  let body: string | undefined
  if (options.rawBody !== undefined) body = options.rawBody
  else if (options.body !== undefined) {
    body = JSON.stringify(options.body)
    headers['content-type'] = 'application/json'
  }
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  })
  const text = await response.text()
  return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) }
}

function signed(body: unknown): { rawBody: string; signature: string } {
  const rawBody = JSON.stringify(body)
  const digest = createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex')
  return { rawBody, signature: `sha256=${digest}` }
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

function codeOf(body: unknown): string {
  if (typeof body !== 'object' || body === null) return ''
  const direct = (body as { code?: unknown }).code
  if (typeof direct === 'string') return direct
  const nested = (body as { error?: { code?: unknown } }).error?.code
  return typeof nested === 'string' ? nested : ''
}

// ---------------------------------------------------------------- scenario

const workDir = mkdtempSync(join(tmpdir(), 'h1bot-l1-qa-'))
const harness = new FakeHarness()
const permission = new AllowAll()
const secrets = new InMemorySecretStore()
const memoryStore = new MemoryStore()

const apiConfig = loadConfig({
  NODE_ENV: 'test',
  H1BOT_TOKEN_SECRET: 'qa-token-secret',
  H1BOT_PAIRING_SECRET: 'qa-pairing-secret',
  H1BOT_WEBHOOK_SECRET: WEBHOOK_SECRET,
  H1BOT_DOWNLOAD_SECRET: 'qa-download-secret',
  H1BOT_PAYMENT_PROVIDER: 'fake',
  H1BOT_CHECKOUT_BASE_URL: 'https://billing.qa.invalid',
})
const payment = new FakePaymentProvider({
  secret: WEBHOOK_SECRET,
  checkoutBaseUrl: apiConfig.payment.checkoutBaseUrl,
  checkoutTtlMs: apiConfig.payment.checkoutTtlSeconds * 1000,
})
const api = createApi({
  store: memoryStore,
  payment,
  config: apiConfig,
  onError: (error) => {
    record('api-error', 'the control plane reported an unexpected error', false, String(error))
  },
})
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => api.handle(request) })
const apiBase = `http://127.0.0.1:${server.port}`

let runtimeHandle: Awaited<ReturnType<typeof startLocalServer>> | null = null
let runtime: DurableRuntime | null = null

async function main(): Promise<void> {
  await section('setup', 'control plane answers on a real socket', async () => {
    const health = await apiCall(apiBase, 'POST', '/account/login', {
      body: { email: 'nobody@example.com', password: 'wrong password' },
    })
    expect('W5', 'the real control plane is reachable over HTTP and rejects bad credentials', health.status === 401, `HTTP ${health.status}`)
  })

  // ---------------------------------------------------------------- W5
  await section('W5', 'website client: sign-up, trial, plan, billing and portal', async () => {
    let token: string | null = null
    const web = createHttpApi({ baseUrl: apiBase, getToken: () => token })
    const email = `qa-web-${Date.now()}@example.com`

    const session = await web.signup({ email, password: 'correct horse battery' })
    token = session.accessToken
    expect('W5', 'sign-up returns a session for the new account', session.accountId !== '' && session.accessToken !== '')

    const entitlement = await web.getEntitlement()
    expect(
      'W5',
      'a new account starts on the 10-day trial with the trial bot limit',
      entitlement.plan === 'trial' && entitlement.status === 'trial' && entitlement.trialEndsAt !== null,
      `plan=${entitlement.plan} status=${entitlement.status} bots=${entitlement.botLimit}`,
    )
    expect(
      'W5',
      'the trial end is 10 days out (within a minute of clock skew)',
      entitlement.trialEndsAt !== null && Math.abs(entitlement.trialEndsAt - (Date.now() + 10 * DAY)) < 60_000,
    )

    const monthly = await web.createCheckoutSession({ plan: 'monthly' })
    expect(
      'W5',
      'checkout for Monthly returns a provider-hosted URL',
      monthly.url.startsWith('https://billing.qa.invalid/checkout/monthly') && monthly.expiresAt > Date.now(),
      monthly.url,
    )
    const yearly = await web.createCheckoutSession({ plan: 'yearly' })
    expect('W5', 'checkout for Yearly returns its own hosted URL', yearly.url.includes('/checkout/yearly'))

    const portal = await web.createPortalSession()
    expect(
      'W5',
      'cancel/change plan opens the provider portal (POST /billing/portal-sessions)',
      portal.url.startsWith('https://billing.qa.invalid/portal/') && portal.expiresAt > Date.now(),
      portal.url,
    )

    const profile = await web.updateProfile({ name: 'QA Website' })
    expect('W5', 'the account page can save a display name', profile.name === 'QA Website')

    // A real checkout is completed by the provider webhook, not by the browser.
    const activate = signed({
      id: `evt_qa_${Date.now()}`,
      type: 'subscription.activated',
      provider: 'fake',
      data: {
        accountId: session.accountId,
        plan: 'monthly',
        providerSubscriptionId: `sub_qa_${Date.now()}`,
        periodEndsAt: Date.now() + 30 * DAY,
      },
    })
    const webhook = await apiCall(apiBase, 'POST', '/billing-webhook', {
      rawBody: activate.rawBody,
      headers: { 'content-type': 'application/json', 'x-signature': activate.signature },
    })
    expect('W5', 'a signed provider webhook activates the plan', webhook.status === 200, `HTTP ${webhook.status}`)

    const activated = await web.getEntitlement()
    expect(
      'W5',
      'after activation the billing page shows the Monthly plan and its allowance',
      activated.plan === 'monthly' && activated.status === 'active' && activated.botLimit === 10,
      `plan=${activated.plan} status=${activated.status} bots=${activated.botLimit}`,
    )

    await web.logout()
    const afterLogout = await web.getEntitlement().catch((error: unknown) => error)
    expect('W5', 'sign-out revokes the session', afterLogout instanceof Error, String(afterLogout))
  })

  // ---------------------------------------------------------------- W7
  const pairedEmail = `qa-device-${Date.now()}@example.com`
  const pairedSession = await section('W7', 'website client: device authorization page', async () => {
    const signup = await apiCall(apiBase, 'POST', '/account/signup', {
      body: { email: pairedEmail, password: 'correct horse battery' },
    })
    const session = signup.body as { accountId: string; accessToken: string }
    let token = session.accessToken
    const web = createHttpApi({ baseUrl: apiBase, getToken: () => token })

    const code = await web.createPairingCode()
    expect(
      'W7',
      'the device page mints a single-use code with an expiry',
      code.code.length >= 8 && code.expiresAt > Date.now(),
      code.code.slice(0, 2) + '…',
    )

    const device = await web.pairDevice({ code: code.code, deviceName: 'QA workstation', platform: 'windows' })
    expect(
      'W7',
      'entering the code authorises the computer',
      device.name === 'QA workstation' && device.platform === 'windows',
      device.id,
    )
    const reuse = await apiCall(apiBase, 'POST', '/device/pair', {
      token,
      body: { code: code.code, deviceName: 'QA second', platform: 'windows' },
    })
    expect('W7', 'the same code cannot authorise a second computer', reuse.status === 400, `HTTP ${reuse.status}`)

    const devices = await web.listDevices()
    expect('W7', 'the computer list shows exactly the authorised device', devices.length === 1, `${devices.length} device(s)`)

    const bad = await apiCall(apiBase, 'POST', '/devices/pairing-codes')
    expect('W7', 'minting a code requires a signed-in account', bad.status === 401, `HTTP ${bad.status}`)

    await web.revokeDevice(device.id)
    expect('W7', 'the computer can be removed again', (await web.listDevices()).length === 0)
    token = ''
    return session
  })

  if (pairedSession === null) throw new Error('W7 failed; the desktop scenario needs a paired account')

  // ---------------------------------------------------------------- D11 + D13 + G1 + G2
  await section('D13', 'desktop local server against the real control plane', async () => {
    const dataDir = join(workDir, 'desktop')
    mkdirSync(dataDir, { recursive: true })

    // The desktop caches the plan; shorten the TTL so a webhook change is seen.
    const config = loadServerConfig({
      H1BOT_DATA_DIR: dataDir,
      H1BOT_DB_PATH: ':memory:',
      H1BOT_SNAPSHOT_DIR: join(dataDir, 'snapshots'),
      H1BOT_WORKSPACE_ROOT: join(dataDir, 'workspaces'),
      H1BOT_LOCK_PATH: join(dataDir, 'local-server.lock'),
      H1BOT_DESCRIPTOR_PATH: join(dataDir, 'local-server.json'),
      H1BOT_ENTITLEMENT_CACHE: join(dataDir, 'entitlement-cache.json'),
      H1BOT_LOCAL_PORT: '0',
      H1BOT_LOCAL_HOST: '127.0.0.1',
      H1BOT_AUTO_RESUME: 'false',
      H1BOT_CONTROL_PLANE_URL: apiBase,
      H1BOT_CONTROL_PLANE_TOKEN: pairedSession.accessToken,
      H1BOT_ACCOUNT_ID: pairedSession.accountId,
      H1BOT_ENTITLEMENT_TTL_MS: '1000',
    })

    runtime = await DurableRuntime.open({
      dbPath: ':memory:',
      harness,
      permission,
      secrets,
      snapshotDir: config.snapshotDir,
      workspaceRoot: config.workspaceRoot,
      ownerId: 'qa-l1',
    })
    runtimeHandle = await startLocalServer({
      config,
      runtime,
      harness,
      permission,
      secrets,
      autoResume: false,
      writeDescriptor: false,
      logger: () => undefined,
    })

    const base = runtimeHandle.url
    const token = runtimeHandle.token
    const local = async (method: string, path: string, body?: unknown): Promise<JsonResponse> => {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` }
      const payload = body === undefined && method !== 'GET' ? {} : body
      if (payload !== undefined) headers['content-type'] = 'application/json'
      const response = await fetch(`${base}${path}`, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      })
      const text = await response.text()
      return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) }
    }

    // D13: the desktop reads the account and plan from the real control plane.
    const bootstrap = await local('GET', '/api/bootstrap?fresh=1')
    const view = bootstrap.body as {
      account: { email: string; computers: number } | null
      entitlement: Entitlement | null
      plan: { online: boolean; error: { code: string } | null }
      links: { pricing: string }
      bots: unknown[]
    }
    expect('D13', 'the desktop bootstrap is served by the loopback server', bootstrap.status === 200)
    expect('D13', 'the desktop shows the signed-in account', view.account?.email === pairedEmail, view.account?.email ?? 'none')
    expect(
      'D13',
      'the desktop caches the real entitlement (trial, 2-bot allowance)',
      view.entitlement?.plan === 'trial' && view.entitlement.status === 'trial' && view.entitlement.botLimit === 2,
      `${view.entitlement?.plan}/${view.entitlement?.status}`,
    )
    expect('D13', 'the plan was fetched online, not from an offline fallback', view.plan.online === true)

    // D11: the desktop mints the code; the website authorises the computer.
    const minted = await local('POST', '/api/pairing-code')
    const mintedCode = (minted.body as { code?: string }).code ?? ''
    expect('D11', 'the desktop gets a real pairing code through the local server', minted.status === 200 && mintedCode !== '')
    const pairResult = await apiCall(apiBase, 'POST', '/device/pair', {
      token: pairedSession.accessToken,
      body: { code: mintedCode, deviceName: 'QA desktop', platform: 'windows' },
    })
    expect('D11', 'the website authorises the desktop with that exact code', pairResult.status === 200, `HTTP ${pairResult.status}`)
    const afterPair = await local('GET', '/api/bootstrap?fresh=1')
    const paired = (afterPair.body as { account: { computers: number } | null }).account
    expect('D11', 'the desktop then reports the paired computer', paired?.computers === 1, `${paired?.computers ?? 0} computer(s)`)

    // D13: a paid plan may hold more bots than the trial. Activate it through
    // the same signed webhook a provider would send, then let the desktop see it.
    const upgrade = signed({
      id: `evt_qa_upgrade_${Date.now()}`,
      type: 'subscription.activated',
      provider: 'fake',
      data: {
        accountId: pairedSession.accountId,
        plan: 'monthly',
        providerSubscriptionId: `sub_qa_desktop_${Date.now()}`,
        periodEndsAt: Date.now() + 30 * DAY,
      },
    })
    const upgradedWebhook = await apiCall(apiBase, 'POST', '/billing-webhook', {
      rawBody: upgrade.rawBody,
      headers: { 'content-type': 'application/json', 'x-signature': upgrade.signature },
    })
    expect('D13', 'the provider can upgrade the desktop account through a signed webhook', upgradedWebhook.status === 200, `HTTP ${upgradedWebhook.status}`)
    const upgraded = await local('GET', '/api/entitlement?fresh=1')
    const upgradedEntitlement = (upgraded.body as { entitlement: Entitlement | null }).entitlement
    expect(
      'D13',
      'the desktop follows the upgrade to the paid allowance',
      upgradedEntitlement?.plan === 'monthly' && upgradedEntitlement.status === 'active' && upgradedEntitlement.botLimit === 10,
      `${upgradedEntitlement?.plan}/${upgradedEntitlement?.status} bots=${upgradedEntitlement?.botLimit}`,
    )

    // G1: create, edit and delete bots through the local server -> durable runtime.
    const created: Array<{ id: string; name: string }> = []
    for (const name of ['Research Bot', 'Inbox Bot', 'Archive Bot']) {
      const response = await local('POST', '/api/bots', {
        name,
        instructions: name === 'Research Bot' ? 'Always cite sources.' : '',
      })
      if (response.status !== 201) {
        record('G1', `create bot ${name}`, false, `HTTP ${response.status} ${JSON.stringify(response.body)}`)
        continue
      }
      created.push(response.body as { id: string; name: string })
    }
    expect('G1', 'three bots are created through the loopback API', created.length === 3)

    const first = created[0]
    if (first !== undefined) {
      const edited = await local('PATCH', `/api/bots/${first.id}`, {
        name: 'Research Bot (edited)',
        instructions: 'Always cite sources.',
      })
      const editedBody = edited.body as { name: string; standingInstructions: string }
      expect(
        'G1',
        'editing a bot persists its name and standing instructions',
        edited.status === 200 &&
          editedBody.name === 'Research Bot (edited)' &&
          editedBody.standingInstructions === 'Always cite sources.',
      )
      const fetched = await local('GET', `/api/bots/${first.id}`)
      expect('G1', 'the edit survives a re-read', (fetched.body as { name: string }).name === 'Research Bot (edited)')
    }

    const listed = await local('GET', '/api/bootstrap?fresh=1')
    const listedIds = ((listed.body as { bots: Array<{ id: string }> }).bots ?? []).map((bot) => bot.id)
    expect(
      'G1',
      'the bot list is in creation order (oldest first), so the Free allowance is deterministic',
      listedIds.join(',') === created.map((bot) => bot.id).join(','),
    )

    // G2: standing instructions travel with the task; todos drive the run.
    if (first !== undefined) {
      const taskResponse = await local('POST', '/api/tasks', {
        botId: first.id,
        goal: 'Summarise the research notes',
        todos: [{ title: 'Collect the notes' }, { title: 'Write the summary', detail: 'One paragraph' }],
      })
      const task = taskResponse.body as { id: string; state: string; totalTodos: number; instructions?: string }
      expect(
        'G2',
        'a task is created with the bot and its todo list',
        taskResponse.status === 201 && task.totalTodos === 2,
        `state=${task.state} todos=${task.totalTodos}`,
      )
      const started = await local('POST', `/api/tasks/${task.id}/start`)
      expect('G2', 'the task starts', started.status === 200)
      const finished = await waitFor(
        async () => (await local('GET', `/api/tasks/${task.id}`)).body as {
          state: string
          doneTodos: number
          totalTodos: number
        },
        (detail) => detail.state === 'done' || detail.state === 'failed',
      )
      expect('G2', 'the task runs to done with every todo finished', finished.state === 'done' && finished.doneTodos === 2, `${finished.state} ${finished.doneTodos}/${finished.totalTodos}`)

      const runOptions = harness.started.find((options) => options.taskId === task.id)
      const runInstructions = runOptions?.instructions ?? ''
      expect(
        'G2',
        "the bot's standing instructions are passed to the agent run",
        runInstructions.includes('Always cite sources.'),
        runInstructions.replaceAll('\n', ' / ') || 'missing',
      )
      const thread = await local('GET', `/api/bots/${first.id}/thread`)
      const events = Object.values(thread.body as Record<string, unknown[]>).flat()
      expect('G2', 'the run history is readable afterwards', events.length > 0, `${events.length} event(s)`)
    }

    // D13: the plan gates new bots and tasks after the provider says it ended.
    const expire = signed({
      id: `evt_qa_expire_${Date.now()}`,
      type: 'subscription.expired',
      provider: 'fake',
      data: { accountId: pairedSession.accountId, providerSubscriptionId: null },
    })
    const expiredWebhook = await apiCall(apiBase, 'POST', '/billing-webhook', {
      rawBody: expire.rawBody,
      headers: { 'content-type': 'application/json', 'x-signature': expire.signature },
    })
    expect('D13', 'the provider can end the plan through a signed webhook', expiredWebhook.status === 200)

    const afterExpiry = await local('GET', '/api/entitlement?fresh=1')
    const expiredEntitlement = (afterExpiry.body as { entitlement: Entitlement | null }).entitlement
    expect(
      'D13',
      'the desktop sees the ended plan',
      expiredEntitlement !== null && isLocked(expiredEntitlement, Date.now()),
      `${expiredEntitlement?.status ?? 'none'}`,
    )

    const blockedBot = await local('POST', '/api/bots', { name: 'Too Late' })
    expect(
      'D13',
      'a new bot is refused once the plan has ended',
      blockedBot.status === 403 && codeOf(blockedBot.body) === 'plan_expired',
      `HTTP ${blockedBot.status} ${codeOf(blockedBot.body)}`,
    )

    if (first !== undefined) {
      const blockedTask = await local('POST', '/api/tasks', { botId: first.id, goal: 'One more thing' })
      expect(
        'D13',
        'a new task is refused once the plan has ended',
        blockedTask.status === 403 && codeOf(blockedTask.body) === 'plan_expired',
        `HTTP ${blockedTask.status} ${codeOf(blockedTask.body)}`,
      )
      const history = await local('GET', `/api/bots/${first.id}`)
      expect(
        'D13',
        'the locked bot and its history stay readable',
        history.status === 200 && (history.body as { name: string }).name === 'Research Bot (edited)',
      )
    }

    // DECISIONS (1): the desktop applies the Free allowance to the real payload.
    if (expiredEntitlement !== null && created.length === 3) {
      const now = Date.now()
      const bots = created.map((bot) => ({
        id: bot.id,
        name: bot.name,
        initials: 'QB',
        tint: 'sky' as const,
        status: 'idle' as const,
        lastActivity: 'No task yet',
        lastActivityAt: now,
        unread: 0,
        workspaceDir: config.workspaceRoot,
        permissionLevel: 'workspace_write' as const,
        model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
        standingInstructions: '',
      }))
      const usable = usableBotIds(bots, expiredEntitlement, now)
      const readOnly = readOnlyBotIds(bots, expiredEntitlement, now)
      expect(
        'D13',
        'after the plan ends the Free allowance is 2 bots, not 0',
        effectiveBotLimit(expiredEntitlement, now) === 2,
        String(effectiveBotLimit(expiredEntitlement, now)),
      )
      expect(
        'D13',
        'the two earliest bots stay usable and the third is read-only',
        usable.size === 2 && readOnly.size === 1 && !usable.has(created[2]!.id) && usable.has(created[0]!.id) && usable.has(created[1]!.id),
      )
      const ended = buildBanners(expiredEntitlement, { online: true, leaseExpiresAt: null }, now, bots)
      expect(
        'D13',
        'the workspace explains the fallback instead of locking everything at once',
        ended.some((banner) => banner.id === 'trial-ended' && (banner.body ?? '').includes('earliest 2 bots')),
      )

      // A paid plan that lapses converts to a real Free plan: still usable at 2.
      const free: Entitlement = {
        ...expiredEntitlement,
        plan: 'free',
        status: 'active',
        botLimit: 2,
        periodEndsAt: null,
        trialEndsAt: now - DAY,
      }
      const freeUsable = usableBotIds(bots, free, now)
      const freeBanners = buildBanners(free, { online: true, leaseExpiresAt: null }, now, bots)
      expect(
        'D13',
        'an active Free plan with a past trial end is not falsely locked',
        !isLocked(free, now) && freeUsable.size === 2,
        `locked=${isLocked(free, now)} usable=${freeUsable.size}`,
      )
      expect(
        'D13',
        'the Free plan shows the allowance banner for the read-only bot',
        freeBanners.some((banner) => banner.id === 'free-limit' && banner.title.includes('2 of 3')),
        freeBanners.map((banner) => banner.id).join(',') || 'none',
      )
    }

    // G1: deletion goes through the same durable store.
    const third = created[2]
    if (third !== undefined) {
      const deleted = await local('DELETE', `/api/bots/${third.id}`)
      expect('G1', 'a bot can be deleted', deleted.status === 200)
      const missing = await local('GET', `/api/bots/${third.id}`)
      expect('G1', 'the deleted bot is no longer served', missing.status === 404)
      const remaining = await local('GET', '/api/bots')
      expect('G1', 'the remaining bots are unaffected by the delete', (remaining.body as unknown[]).length === 2)
    }

    notes.desktop = `loopback ${base}; account ${pairedSession.accountId}; workdir ${dataDir}`
  })

  // ---------------------------------------------------------------- report
  const failed = checks.filter((check) => !check.ok)
  const lines: string[] = [
    '# L1 end-to-end verification',
    '',
    'Generated by `bun docs/qa/verify-l1.ts` (docs-owned QA script). The control plane is the real `apps/api` `createApi` over a real HTTP socket with `MemoryStore` + `FakePaymentProvider`; the desktop side is the real `packages/runtime-server` loopback server with the durable runtime, driven by the same clients the website and renderer use.',
    '',
    `Result: **${checks.length - failed.length}/${checks.length} checks passed**${failed.length === 0 ? '' : ` — ${failed.length} FAILED`}.`,
    '',
    '| Area | Check | Result | Detail |',
    '|---|---|---|---|',
    ...checks.map(
      (check) =>
        `| ${check.id} | ${check.text.replaceAll('|', '\\|')} | ${check.ok ? 'pass' : '**FAIL**'} | ${check.detail.replaceAll('|', '\\|') || '—'} |`,
    ),
    '',
    '## Scope notes',
    '',
    '- **W5** — sign-up, trial start, checkout for both paid plans, provider portal (cancel/change plan) and webhook activation were driven through `apps/web` `createHttpApi`, i.e. the generated contract operations, against the real API.',
    '- **W7** — the device page flow was driven through the same client: mint a single-use code, authorise a computer, reject the replay, list and remove the computer.',
    '- **D11** — the desktop minted a real code through `POST /api/pairing-code` on its loopback server and the website authorised the desktop with that exact code; the desktop then reported the paired computer. The packaged `h1bot://pair?code=…` hand-off from a real browser into a signed installer is still out of scope here (needs signed installers, checklist S9), so D11 stays a partial verification.',
    '- **D13** — plan/trial data came from the real entitlement (trial → paid upgrade → ended plan, each via a signed provider webhook), the ended plan blocked new bots and tasks with `plan_expired` while history stayed readable, and the desktop plan rules applied the Free (2-bot) allowance to the real payload: earliest two usable, third read-only, with the trial-ended and free-limit banners and an active Free plan that is not falsely locked. The server-side gates in `packages/runtime-server` still use the frozen contract expiry (which blocks all new work once the plan ends); the Free allowance is the desktop rule from DECISIONS (1) and is enforced there.',
    '- **G1** — create, edit, re-read and delete of bots through the loopback API into the durable runtime, with the list in creation order.',
    '- **G2** — standing instructions were persisted on the bot and supplied to the agent run; a task with a todo list ran to done with every todo finished and a readable history. The run currently receives the bot instructions twice, because `packages/runtime-server` copies them onto the task and `packages/runtime` joins bot + task instructions. That duplication lives in S4/S7 code outside this session\'s ownership; the L1 check verifies that the bot\'s standing instructions reach the run.',
    '- Not covered: a real payment provider (none selected), a real model run (the harness is the deterministic fake), and the packaged shell.',
  ]
  if (notes.desktop !== undefined) lines.push('', `Desktop harness: \`${notes.desktop}\`.`)
  lines.push('')
  writeFileSync(OUT, lines.join('\n'), 'utf8')
  console.log(`\nReport written to ${OUT}`)

  if (failed.length > 0) {
    process.exitCode = 1
  }
}

try {
  await main()
} finally {
  await runtimeHandle?.close().catch(() => undefined)
  await runtime?.close().catch(() => undefined)
  server.stop(true)
  rmSync(workDir, { recursive: true, force: true })
}
