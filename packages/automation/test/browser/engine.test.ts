import { afterEach, describe, expect, test } from 'bun:test'
import { InMemoryPermission, type BrowserElement } from '@h1bot/contracts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserBackend, BrowserBackendOpenOptions, BrowserBackendSession } from '../../src/browser/backend.js'
import { BrowserAutomationEngine } from '../../src/browser/engine.js'
import { BrowserError } from '../../src/browser/errors.js'
import type { BrowserFrame } from '../../src/browser/live.js'

const roots: string[] = []

function profileRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'h1bot-browser-engine-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

class FakePage {
  url = 'about:blank'
  title = 'Fake page'
  elements: BrowserElement[] = [
    { ref: 'e1', role: 'button', name: 'Continue' },
    { ref: 'e2', role: 'button', name: 'Sign in' },
    { ref: 'e3', role: 'textbox', name: 'Your name' },
  ]
  readonly clicked: string[] = []
  readonly typed: Array<{ readonly ref: string; readonly text: string }> = []
  readonly pressed: string[] = []
  readonly scrolled: number[] = []
  closed = 0

  async navigate(url: string): Promise<void> {
    this.url = url
    this.title = `Page at ${url}`
  }

  async snapshot(sessionId: string, at: number) {
    return { sessionId, url: this.url, title: this.title, text: 'Hello from the fake page', elements: this.elements, at }
  }

  async click(ref: string): Promise<void> {
    if (!this.elements.some((element) => element.ref === ref)) {
      throw new BrowserError('browser_element_missing', 'That element is not on the page')
    }
    this.clicked.push(ref)
  }

  async type(ref: string, text: string): Promise<void> {
    this.typed.push({ ref, text })
  }

  async press(key: string): Promise<void> {
    this.pressed.push(key)
  }

  async scroll(dy: number): Promise<void> {
    this.scrolled.push(dy)
  }

  async screenshot(sessionId: string, at: number) {
    return { sessionId, mimeType: 'image/png' as const, data: 'iVBORw0KGgo=', byteLength: 12, at }
  }

  async close(): Promise<void> {
    this.closed += 1
  }
}

class FakeBackend implements BrowserBackend {
  readonly page = new FakePage()
  readonly opened: BrowserBackendOpenOptions[] = []

  async open(options: BrowserBackendOpenOptions): Promise<BrowserBackendSession> {
    this.opened.push(options)
    return { processId: 4242, page: this.page }
  }
}

function engineWith(
  backend: FakeBackend,
  options: { readonly botId?: string; readonly permission?: InMemoryPermission; readonly allowedHosts?: readonly string[] } = {},
): BrowserAutomationEngine {
  return new BrowserAutomationEngine({
    botId: options.botId ?? 'bot_1',
    taskId: 'task_1',
    workspaceDir: 'D:/workspace/bot_1',
    permissionLevel: 'workspace_write',
    profileRoot: profileRoot(),
    backend,
    permission: options.permission ?? new InMemoryPermission(),
    ...(options.allowedHosts === undefined ? {} : { allowedHosts: options.allowedHosts }),
    headless: true,
    settleMs: 0,
    frameIntervalMs: 60_000,
  })
}

function idOf(engine: BrowserAutomationEngine): string {
  const view = engine.view()
  if (view === null) throw new Error('no session')
  return view.sessionId
}

describe('BrowserAutomationEngine', () => {
  test('open launches once and returns the first snapshot', async () => {
    const backend = new FakeBackend()
    const engine = engineWith(backend)
    const snapshot = await engine.open()
    expect(snapshot.url).toBe('about:blank')
    expect(snapshot.text).toContain('fake page')
    expect(snapshot.elements.map((element) => element.ref)).toEqual(['e1', 'e2', 'e3'])
    const view = engine.view()
    expect(view?.processId).toBe(4242)
    expect(backend.opened).toHaveLength(1)
    expect(backend.opened[0]?.profileDir).toContain('bot_1')
    expect(backend.opened[0]?.headless).toBe(true)

    // Idempotent: no second process.
    await engine.open()
    expect(backend.opened).toHaveLength(1)
    await engine.closeAll()
  })

  test('two bots get separate profile directories', async () => {
    const first = new FakeBackend()
    const second = new FakeBackend()
    const one = engineWith(first, { botId: 'bot_one' })
    const two = engineWith(second, { botId: 'bot_two' })
    await one.open()
    await two.open()
    expect(first.opened[0]?.profileDir).not.toBe(second.opened[0]?.profileDir)
    await one.closeAll()
    await two.closeAll()
  })

  test('an allow-listed navigation runs without an approval', async () => {
    const backend = new FakeBackend()
    const permission = new InMemoryPermission()
    const approvals: string[] = []
    const port = {
      check: (ctx: Parameters<typeof permission.check>[0], call: Parameters<typeof permission.check>[1]) =>
        permission.check(ctx, call),
      requestApproval: (
        ctx: Parameters<typeof permission.requestApproval>[0],
        call: Parameters<typeof permission.requestApproval>[1],
        reason: string,
      ) => {
        approvals.push(call.name)
        return permission.requestApproval(ctx, call, reason)
      },
    }
    const engine = new BrowserAutomationEngine({
      botId: 'bot_1',
      workspaceDir: 'D:/workspace/bot_1',
      permissionLevel: 'workspace_write',
      profileRoot: profileRoot(),
      backend,
      permission: port,
      allowedHosts: ['example.com'],
      headless: true,
      settleMs: 0,
    })
    await engine.open()
    const snapshot = await engine.act(idOf(engine), { kind: 'navigate', url: 'https://example.com/docs' })
    expect(snapshot.url).toBe('https://example.com/docs')
    expect(approvals).toHaveLength(0)
    await engine.closeAll()
  })

  test('a click asks, then runs only after approval', async () => {
    const backend = new FakeBackend()
    const engine = engineWith(backend, {
      permission: new InMemoryPermission({ autoDecide: () => 'rejected' }),
    })
    await engine.open()
    await expect(engine.act(idOf(engine), { kind: 'click', ref: 'e1' })).rejects.toMatchObject({
      code: 'browser_action_denied',
    })
    expect(backend.page.clicked).toEqual([])
    await engine.closeAll()
  })

  test('a deny from the permission engine stops even a read', async () => {
    const backend = new FakeBackend()
    const engine = engineWith(backend, {
      permission: new InMemoryPermission({ policy: () => 'deny' }),
    })
    await engine.open()
    await expect(engine.act(idOf(engine), { kind: 'wait', ms: 1 })).rejects.toMatchObject({
      code: 'browser_action_blocked',
    })
    await engine.closeAll()
  })

  test('typing reaches the page only with approval and is never echoed back', async () => {
    const backend = new FakeBackend()
    const engine = engineWith(backend, { permission: new InMemoryPermission({ autoDecide: () => 'approved' }) })
    await engine.open()
    await engine.act(idOf(engine), { kind: 'type', ref: 'e3', text: 'Ada' })
    expect(backend.page.typed).toEqual([{ ref: 'e3', text: 'Ada' }])
    await engine.closeAll()
  })

  test('take-over refuses agent actions, keeps screenshots and allows the holder to act', async () => {
    const backend = new FakeBackend()
    const engine = engineWith(backend, { permission: new InMemoryPermission({ autoDecide: () => 'approved' }) })
    await engine.open()
    const id = idOf(engine)
    const state = engine.beginTakeover({ id: 'user_1', kind: 'user' })
    expect(state.sessionId).toBe(id)

    await expect(engine.act(id, { kind: 'scroll', dy: 100 })).rejects.toMatchObject({
      code: 'browser_takeover_active',
    })
    await expect(engine.screenshot(id)).resolves.toMatchObject({ mimeType: 'image/png' })

    const snapshot = await engine.actAsUser(id, { kind: 'click', ref: 'e2' })
    expect(snapshot.sessionId).toBe(id)
    expect(backend.page.clicked).toEqual(['e2'])

    expect(() => engine.endTakeover({ id: 'someone_else', kind: 'agent' })).toThrow()
    engine.endTakeover({ id: 'user_1', kind: 'user' })
    await engine.act(id, { kind: 'scroll', dy: 100 })
    expect(backend.page.scrolled).toEqual([100])
    await engine.closeAll()
  })

  test('a second take-over is refused until the first hands back', async () => {
    const backend = new FakeBackend()
    const engine = engineWith(backend)
    await engine.open()
    engine.beginTakeover({ id: 'user_1', kind: 'user' })
    expect(() => engine.beginTakeover({ id: 'user_2', kind: 'user' })).toThrow()
    await engine.closeAll()
    expect(engine.takeoverState()).toBeNull()
  })

  test('a subscriber receives a frame after an action', async () => {
    const backend = new FakeBackend()
    const engine = engineWith(backend)
    await engine.open()
    const frames: BrowserFrame[] = []
    const off = engine.onFrame((frame) => frames.push(frame))
    await engine.act(idOf(engine), { kind: 'scroll', dy: 50 })
    expect(frames).toHaveLength(1)
    expect(frames[0]?.data).toBe('iVBORw0KGgo=')
    expect(frames[0]?.mimeType).toBe('image/png')
    off()
    await engine.closeAll()
  })

  test('close is idempotent and unknown sessions read as absent', async () => {
    const backend = new FakeBackend()
    const engine = engineWith(backend)
    await engine.open()
    const id = idOf(engine)
    await engine.close(id)
    await engine.close(id)
    expect(backend.page.closed).toBe(1)
    expect(await engine.read(id)).toBeNull()
    await expect(engine.act(id, { kind: 'scroll', dy: 1 })).rejects.toMatchObject({ code: 'browser_not_running' })
    await engine.closeAll()
  })
})
