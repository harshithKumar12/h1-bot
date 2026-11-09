/**
 * Q7 — the full journey, from the public website to the first completed task.
 *
 * Every link in the chain is the real thing:
 *
 *   website (built static bundle, real browser) -> apps/api control plane over
 *   HTTP -> signup/trial -> signed download links -> desktop runtime server
 *   (real lock, guard, SQLite, DurableRuntime, PermissionEngine) -> pairing code
 *   shown by the app -> browser approves the computer -> app reads the account
 *   back -> bot + task created through the desktop `LocalApiClient` -> the task
 *   runs through the durable runner -> done, with its tool calls in the log.
 *
 * Only the model-facing harness is a scripted double: no provider key exists in
 * QA, so the "model" performs its tool call through the real `context.callTool`
 * seam (permission check, durable ledger, events) and records it in a journal.
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'bun:test'
import type { EventEnvelope } from '../packages/contracts/src/index.js'
import type { StepRunner } from '../packages/runtime/src/index.js'
import { LocalApiClient } from '../apps/desktop/src/bridge/http.js'
import { createHarness } from '../apps/api/test/support/harness.js'
import { ScriptedHarness } from './support/harnesses.js'
import { makeClock, tempDir, waitFor } from './support/env.js'
import { startQaServer } from './support/server.js'
import { chromium } from './support/playwright.js'

const REPO_ROOT = resolve(import.meta.dir, '..')
const WEB_DIR = join(REPO_ROOT, 'apps', 'web')
const PASSWORD = 'correct horse battery'

interface SessionBody {
  readonly accountId: string
  readonly accessToken: string
  readonly refreshToken: string
}

interface PlanSnapshot {
  readonly accountId: string | null
  readonly entitlement: { readonly plan: string; readonly accountId: string; readonly status: string } | null
  readonly account: { readonly email: string; readonly name: string } | null
  readonly devices: number
  readonly online: boolean
}

interface AccountView {
  readonly email: string
  readonly name: string
  readonly computers: number
}

interface TaskDetail {
  readonly id: string
  readonly state: string
  readonly workspaceDir: string
  readonly todos: readonly { readonly id: string; readonly status: string }[]
  readonly steps: readonly { readonly todoId?: string; readonly state: string }[]
  readonly totalTodos: number
  readonly doneTodos: number
}

interface Bootstrap {
  readonly account: AccountView
  readonly links: { readonly pairing: string; readonly website: string }
  readonly bots: readonly { readonly id: string; readonly status: string; readonly lastActivity: string }[]
  readonly tasks: readonly { readonly id: string; readonly state: string }[]
}

async function buildWebsite(): Promise<string> {
  const override = process.env.QA_WEB_DIST?.trim()
  if (override !== undefined && override !== '') return resolve(override)

  const dist = join(WEB_DIR, 'dist')
  const build = Bun.spawn([process.execPath, 'x', 'vite', 'build'], {
    cwd: WEB_DIR,
    env: { ...process.env, VITE_API_BASE_URL: '/api' },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const code = await build.exited
  if (code !== 0) {
    const stderr = await new Response(build.stderr as ReadableStream).text()
    throw new Error(`the website build failed (${code}):\n${stderr}`)
  }
  return dist
}

/**
 * Serves the built site and proxies `/api/*` to the control plane on the same
 * origin, which is exactly how `VITE_API_BASE_URL=/api` is meant to be hosted
 * (no CORS, no token in a URL).
 */
function startSiteServer(dist: string, apiHandle: (request: Request) => Promise<Response>) {
  const root = resolve(dist)
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        const target = new URL(url.pathname.slice('/api'.length) || '/', 'http://control-plane.local')
        target.search = url.search
        const body =
          request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer()
        const proxied = new Request(target.href, {
          method: request.method,
          headers: request.headers,
          body,
        })
        return apiHandle(proxied)
      }

      const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
      const file = resolve(root, relative)
      if (file !== root && !file.startsWith(`${root}\\`) && !file.startsWith(`${root}/`)) {
        return new Response('forbidden', { status: 403 })
      }
      const candidate = Bun.file(file)
      if (await candidate.exists()) return new Response(candidate)
      return new Response(Bun.file(join(root, 'index.html')))
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  }
}

describe('Q7 website to first completed task', () => {
  test(
    'signs up on the site, authorizes the app, and finishes the first task',
    async () => {
      const harness = createHarness()
      // The desktop checks its plan against the same wall clock the browser sees.
      const clock = makeClock()
      harness.clock.set(clock.now())

      const email = `journey-${Date.now()}@example.com`
      const dir = tempDir('h1bot-qa-q7-')
      const journalPath = join(dir, 'tool-journal.log')

      const apiServer = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: (request) => harness.api.handle(request),
      })
      const apiUrl = `http://127.0.0.1:${apiServer.port}`

      const site = startSiteServer(await buildWebsite(), (request) => harness.api.handle(request))
      const browser = await chromium
        .launch()
        .catch((error: unknown) => {
          throw new Error(
            `Q7 needs a Chromium build. Run \`bun x playwright install chromium\`.\n${String(error)}`,
          )
        })
      const page = await browser.newPage()
      const consoleLines: string[] = []
      const pageErrors: string[] = []
      page.on('console', (message) => consoleLines.push(`${message.type()}: ${message.text()}`))
      page.on('pageerror', (error) => pageErrors.push(String(error)))

      let desktop: Awaited<ReturnType<typeof startQaServer>> | undefined
      try {
        await page.goto(`${site.url}/#/signup`)
        await page.locator('#signup-email').fill(email)
        await page.locator('#signup-password').fill(PASSWORD)
        await page.getByRole('button', { name: /Create account and start trial/ }).click()
        await page.waitForURL(/#\/account$/, { timeout: 20_000 })
        await page.getByText(email).first().waitFor()
        await page.getByText('Trial ends').waitFor()

        // The browser really talked to apps/api: the account exists in its store,
        // and the session it holds is the one the control plane minted.
        const rawSession = await page.evaluate(() => sessionStorage.getItem('h1bot.web.session'))
        expect(rawSession).not.toBeNull()
        const session = JSON.parse(rawSession ?? '{}') as Partial<SessionBody>
        expect(typeof session.accountId).toBe('string')
        expect(typeof session.accessToken).toBe('string')
        expect((await harness.store.findAccountByEmail(email))?.id).toBe(session.accountId)

        // The download page links a signed installer from the control plane.
        await page.goto(`${site.url}/#/download`)
        const exeLink = page.getByRole('link', { name: /Download the \.exe/i })
        await exeLink.waitFor({ timeout: 20_000 })
        const exeHref = await exeLink.getAttribute('href')
        expect(exeHref?.startsWith('https://downloads.h1bot.local/files/')).toBe(true)
        expect(exeHref).toContain('.exe')
        expect(exeHref).toContain('signature=')

        // ------------------------------------------------------------- desktop
        const harnessPort = new ScriptedHarness({
          message: 'Working through the first task.',
          onCall: async (request) => {
            const path = String((request.call.input as { path?: unknown }).path ?? '')
            appendJournal(journalPath, `${request.call.name}:${path}`)
            return { ok: true }
          },
        })

        const stepRunner: StepRunner = {
          async run(context) {
            const run = await harnessPort.start({
              taskId: context.task.id,
              botId: context.task.botId,
              goal: context.todo.title,
              workspaceDir: context.task.workspaceDir,
              model: context.task.model,
              permissionLevel: context.task.permissionLevel,
            })
            context.useRun(run.runId)
            // Same seam the production `HarnessStepRunner` uses after `start`.
            await harnessPort.stream(run.runId, (event) => {
              context.forward({ type: event.type, payload: event.payload, ts: event.ts })
            })
            await context.callTool({
              name: 'write_file',
              input: { path: `todo-${context.todo.id}.txt`, content: `done ${context.todo.id}` },
            })
            await harnessPort.stop(run.runId)
            return {}
          },
        }

        desktop = await startQaServer({
          dir,
          harness: harnessPort,
          stepRunner,
          entitlement: null,
          env: {
            H1BOT_CONTROL_PLANE_URL: apiUrl,
            H1BOT_CONTROL_PLANE_TOKEN: session.accessToken,
            H1BOT_ACCOUNT_ID: session.accountId,
            H1BOT_WEBSITE_URL: site.url,
            H1BOT_ENTITLEMENT_TTL_MS: '60000',
          },
        })
        const app = new LocalApiClient({ url: desktop.url, token: desktop.token })

        // The app picks up the trial the website started.
        const plan = await waitFor(
          () => app.get<PlanSnapshot>('/api/entitlement?fresh=1'),
          (snapshot) => snapshot.online && snapshot.entitlement !== null,
          20_000,
        )
        expect(plan.entitlement?.plan).toBe('trial')
        expect(plan.entitlement?.status).toBe('trial')
        expect(plan.entitlement?.accountId).toBe(session.accountId)
        expect(plan.account?.email).toBe(email)

        // The bot and its first task are created through the desktop client.
        const bot = await app.post<{ id: string; name: string }>('/api/bots', {
          name: 'Journey bot',
          instructions: 'Keep the QA journey honest.',
        })
        expect(bot.name).toBe('Journey bot')
        const task = await app.post<TaskDetail>('/api/tasks', {
          botId: bot.id,
          goal: 'Finish the first task',
          todos: [
            { id: 't1', title: 'Write the first note' },
            { id: 't2', title: 'Write the second note' },
          ],
        })
        expect(task.todos.map((todo) => `${todo.id}:${todo.status}`)).toEqual(['t1:pending', 't2:pending'])

        // The app shows a single-use code; the browser approves it.
        const code = await app.post<{ code: string; expiresAt: number }>('/api/pairing-code', {})
        expect(typeof code.code).toBe('string')
        expect(code.code.length).toBeGreaterThanOrEqual(8)
        expect(code.expiresAt).toBeGreaterThan(clock.now())

        await page.goto(`${site.url}/#/device/${encodeURIComponent(code.code)}`)
        await page.locator('#device-name').fill('QA laptop')
        await page.getByRole('button', { name: /Authorize this computer/ }).click()
        await page.getByText('Computer authorized').waitFor({ timeout: 20_000 })
        await page.getByText('QA laptop').waitFor()

        // The app reads the account back: the browser hand-off landed.
        await app.get('/api/entitlement?fresh=1')
        const account = await app.get<AccountView>('/api/account')
        expect(account.email).toBe(email)
        expect(account.computers).toBe(1)

        // ------------------------------------------------------------ run it
        await app.post(`/api/tasks/${task.id}/start`, {})
        const done = await waitFor(
          () => app.get<TaskDetail>(`/api/tasks/${task.id}`),
          (detail) => detail.state === 'done',
          30_000,
        )
        expect(done.doneTodos).toBe(2)
        expect(done.totalTodos).toBe(2)
        expect(done.todos.map((todo) => `${todo.id}:${todo.status}`)).toEqual(['t1:done', 't2:done'])
        expect(done.steps).toHaveLength(2)
        expect(done.steps.every((step) => step.state === 'done')).toBe(true)

        // The tool calls ran once each, through the real permission + ledger path.
        expect(readFileSync(journalPath, 'utf8').trim().split(/\r?\n/)).toEqual([
          'write_file:todo-t1.txt',
          'write_file:todo-t2.txt',
        ])
        const events = await app.get<EventEnvelope[]>(`/api/tasks/${task.id}/events`)
        expect(events.filter((event) => event.type === 'task.done')).toHaveLength(1)
        expect(events.some((event) => event.type === 'agent.message')).toBe(true)
        const results = events.filter((event) => event.type === 'tool.result')
        expect(results).toHaveLength(2)
        expect(results.every((event) => (event.payload as { ok?: boolean }).ok === true)).toBe(true)

        const boot = await app.get<Bootstrap>('/api/bootstrap')
        expect(boot.account.email).toBe(email)
        expect(boot.account.computers).toBe(1)
        expect(boot.links.website).toBe(site.url)
        expect(boot.links.pairing).toBe(`${site.url}/device`)
        expect(boot.bots.find((view) => view.id === bot.id)?.status).toBe('idle')
        expect(boot.bots.find((view) => view.id === bot.id)?.lastActivity).toBe('Finished')
        expect(boot.tasks.find((view) => view.id === task.id)?.state).toBe('done')

        // Back on the website, the computer is listed under the account.
        await page.goto(`${site.url}/#/account`)
        await page.reload()
        await page.getByText('QA laptop').waitFor({ timeout: 20_000 })
        await page.getByText('1 of 2 authorized').waitFor({ timeout: 20_000 })

        // The journey never puts the session token in a URL, a log or the console.
        const token = session.accessToken ?? ''
        expect(page.url()).not.toContain(token)
        expect(consoleLines.some((line) => line.includes(token))).toBe(false)
        expect(desktop.logs.some((line) => line.includes(token))).toBe(false)
        expect(pageErrors).toEqual([])
      } finally {
        await browser.close()
        await desktop?.close()
        site.stop()
        apiServer.stop(true)
      }
    },
    300_000,
  )
})

function appendJournal(path: string, line: string): void {
  appendFileSync(path, `${line}\n`)
}
