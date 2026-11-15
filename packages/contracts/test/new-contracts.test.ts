import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { YAML } from 'bun'
import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_NAMES,
  FEATURE_FLAGS,
  FatalError,
  InMemoryApprovalLinkRelay,
  InMemoryBrowserDriver,
  InMemoryComputerDriver,
  InMemoryConnectors,
  InMemoryMemory,
  InMemoryRunbookCatalog,
  InMemoryTranscription,
  isFeatureEnabled,
  RetryableError,
  type ApprovalDecisionEnvelope,
  type ApprovalLinkCreateInput,
} from '../src/index.js'

describe('feature flags', () => {
  test('every new feature has a named flag, all off by default', () => {
    const expected = [
      'feedback',
      'waitlist',
      'approval-link-relay',
      'runbook-catalog',
      'connectors',
      'memory',
      'browser-driver',
      'computer-driver',
      'transcription',
    ]
    expect([...FEATURE_FLAG_NAMES]).toEqual(expected)
    expect(new Set(FEATURE_FLAG_NAMES).size).toBe(expected.length)
    for (const flag of FEATURE_FLAG_NAMES) {
      expect(DEFAULT_FEATURE_FLAGS[flag]).toBe(false)
      expect(isFeatureEnabled(flag)).toBe(false)
      expect(isFeatureEnabled(flag, { [flag]: true })).toBe(true)
    }
    expect(Object.keys(FEATURE_FLAGS)).toHaveLength(expected.length)
  })

  test('an explicit override is the only way to enable one', () => {
    expect(isFeatureEnabled(FEATURE_FLAGS.memory, { memory: true })).toBe(true)
    expect(isFeatureEnabled(FEATURE_FLAGS.memory, { memory: false })).toBe(false)
    expect(isFeatureEnabled(FEATURE_FLAGS.memory, {})).toBe(false)
  })
})

describe('InMemoryRunbookCatalog', () => {
  test('save inserts at version 1 and bumps on revise', async () => {
    let now = 100
    const catalog = new InMemoryRunbookCatalog({ now: () => now })
    const first = await catalog.save({
      slug: 'triage-inbox',
      title: 'Triage the inbox',
      description: 'Sort new mail',
      steps: [{ id: 'read', title: 'Read mail', instructions: 'Read the unread mail' }],
      tags: ['mail'],
    })
    expect(first.version).toBe(1)
    expect(first.source).toBe('user')
    expect(first.createdAt).toBe(100)

    now = 200
    const second = await catalog.save({
      id: first.id,
      slug: 'triage-inbox',
      title: 'Triage the inbox',
      description: 'Sort new mail, then archive',
      steps: [
        { id: 'read', title: 'Read mail', instructions: 'Read the unread mail' },
        { id: 'archive', title: 'Archive', instructions: 'Archive the read mail', dependsOn: ['read'] },
      ],
      tags: ['mail', 'inbox'],
      source: 'learned',
    })
    expect(second.id).toBe(first.id)
    expect(second.version).toBe(2)
    expect(second.createdAt).toBe(100)
    expect(second.updatedAt).toBe(200)
    expect(second.source).toBe('learned')
    expect(second.steps).toHaveLength(2)
  })

  test('a save without an id upserts by slug', async () => {
    const catalog = new InMemoryRunbookCatalog()
    const first = await catalog.save({
      slug: 'weekly-report',
      title: 'Weekly report',
      description: 'Build the report',
      steps: [],
    })
    const second = await catalog.save({
      slug: 'weekly-report',
      title: 'Weekly report v2',
      description: 'Build the report',
      steps: [],
    })
    expect(second.id).toBe(first.id)
    expect(second.version).toBe(2)
    expect(await catalog.get('weekly-report')).toMatchObject({ title: 'Weekly report v2' })
  })

  test('list filters, retire and duplicate step ids', async () => {
    const catalog = new InMemoryRunbookCatalog()
    const mail = await catalog.save({
      slug: 'triage-inbox',
      title: 'Triage the inbox',
      description: 'Sort new mail',
      steps: [],
      tags: ['mail'],
      source: 'user',
    })
    await catalog.save({
      slug: 'cost-report',
      title: 'Cost report',
      description: 'Sum the spend',
      steps: [],
      tags: ['money'],
      source: 'builtin',
    })

    expect(await catalog.list({ text: 'inbox' })).toHaveLength(1)
    expect(await catalog.list({ tags: ['mail'] })).toHaveLength(1)
    expect(await catalog.list({ source: 'builtin' })).toHaveLength(1)
    expect(await catalog.list({ limit: 1 })).toHaveLength(1)

    expect(await catalog.retire(mail.id)).toBe(true)
    expect(await catalog.retire(mail.id)).toBe(false)
    expect(await catalog.list()).toHaveLength(1)
    expect(await catalog.list({ includeRetired: true })).toHaveLength(2)
    expect((await catalog.get(mail.id))?.retiredAt).toBeDefined()

    await expect(
      catalog.save({
        slug: 'bad',
        title: 'Bad',
        description: 'Bad',
        steps: [
          { id: 'same', title: 'One', instructions: 'one' },
          { id: 'same', title: 'Two', instructions: 'two' },
        ],
      }),
    ).rejects.toThrow('runbook_step_duplicate')
  })
})

describe('InMemoryMemory', () => {
  test('remember upserts per scope and key', async () => {
    let now = 10
    const memory = new InMemoryMemory({ now: () => now })
    const first = await memory.remember({
      scope: 'bot',
      scopeId: 'bot_1',
      key: 'tone',
      value: 'brief',
    })
    now = 20
    const second = await memory.remember({
      scope: 'bot',
      scopeId: 'bot_1',
      key: 'tone',
      value: 'warm',
      tags: ['style'],
    })
    expect(second.id).toBe(first.id)
    expect(second.value).toBe('warm')
    expect(second.createdAt).toBe(10)
    expect(second.updatedAt).toBe(20)

    const other = await memory.remember({
      scope: 'bot',
      scopeId: 'bot_2',
      key: 'tone',
      value: 'formal',
    })
    expect(other.id).not.toBe(first.id)
    expect(await memory.recall({ scope: 'bot', scopeId: 'bot_1' })).toHaveLength(1)
  })

  test('expiry hides entries unless asked, and recall filters', async () => {
    let now = 100
    const memory = new InMemoryMemory({ now: () => now })
    await memory.remember({
      scope: 'account',
      scopeId: 'acct_1',
      key: 'timezone',
      value: 'Europe/Berlin',
      tags: ['prefs'],
      ttlMs: 50,
    })
    await memory.remember({
      scope: 'account',
      scopeId: 'acct_1',
      key: 'language',
      value: 'de',
      tags: ['prefs', 'locale'],
    })

    now = 200
    const live = await memory.recall({ scope: 'account', scopeId: 'acct_1' })
    expect(live.map((entry) => entry.key)).toEqual(['language'])
    expect(await memory.recall({ scope: 'account', scopeId: 'acct_1', includeExpired: true })).toHaveLength(2)
    expect(await memory.recall({ text: 'berlin', includeExpired: true })).toHaveLength(1)
    expect(await memory.recall({ tags: ['prefs', 'locale'] })).toHaveLength(1)

    const [language] = await memory.recall({ text: 'language' })
    expect(await memory.forget(language?.id ?? '')).toBe(true)
    expect(await memory.forget(language?.id ?? '')).toBe(false)
    expect(await memory.forgetScope('account', 'acct_1')).toBe(1)
  })

  test('a blank key is refused', async () => {
    const memory = new InMemoryMemory()
    await expect(
      memory.remember({ scope: 'task', scopeId: 't', key: ' ', value: 1 }),
    ).rejects.toThrow('memory_key_required')
  })
})

describe('InMemoryConnectors', () => {
  test('save, list and status without ever holding a secret value', async () => {
    const connectors = new InMemoryConnectors({ now: () => 5 })
    const saved = await connectors.save({
      id: 'mail',
      name: 'Mail',
      kind: 'mcp',
      endpoint: 'https://mcp.example.test',
      enabled: true,
      tools: ['send'],
      secretKeys: ['mail/apiKey'],
    })
    expect(saved.secretKeys).toEqual(['mail/apiKey'])
    expect(JSON.stringify(saved)).not.toContain('sk-')
    expect(await connectors.list()).toHaveLength(1)
    expect(await connectors.get('mail')).toMatchObject({ kind: 'mcp', enabled: true })
    expect((await connectors.status('mail')).state).toBe('connected')

    await connectors.save({ id: 'off', name: 'Off', kind: 'http', enabled: false })
    expect((await connectors.status('off')).state).toBe('disconnected')
    expect((await connectors.status('missing')).lastError).toBe('connector_not_found')

    connectors.setStatus({
      connectorId: 'mail',
      state: 'error',
      tools: [],
      checkedAt: 9,
      lastError: 'auth_failed',
    })
    expect((await connectors.status('mail')).lastError).toBe('auth_failed')
    expect(await connectors.remove('mail')).toBe(true)
    expect(await connectors.remove('mail')).toBe(false)
  })

  test('call fails closed and echoes on success', async () => {
    const connectors = new InMemoryConnectors({ now: () => 7 })
    await connectors.save({
      id: 'mail',
      name: 'Mail',
      kind: 'mcp',
      enabled: true,
      tools: ['send'],
    })
    const ok = await connectors.call({ connectorId: 'mail', tool: 'send', input: { to: 'a@b' } })
    expect(ok.ok).toBe(true)
    expect(ok.output).toEqual({ tool: 'send', input: { to: 'a@b' } })

    expect((await connectors.call({ connectorId: 'mail', tool: 'drop', input: {} })).error).toBe(
      'tool_not_found',
    )
    expect((await connectors.call({ connectorId: 'nope', tool: 'send', input: {} })).error).toBe(
      'connector_not_found',
    )
    await connectors.save({ id: 'off', name: 'Off', kind: 'cli', enabled: false })
    expect((await connectors.call({ connectorId: 'off', tool: 'run', input: {} })).error).toBe(
      'connector_disabled',
    )
  })
})

describe('InMemoryBrowserDriver', () => {
  test('navigate respects the host allowlist and returns a snapshot', async () => {
    const browser = new InMemoryBrowserDriver({
      now: () => 1,
      page: (url) => ({ title: `Title of ${url}`, text: 'hello' }),
    })
    const opened = await browser.open({ allowedHosts: ['example.test'] })
    expect(opened.url).toBe('about:blank')

    const navigated = await browser.act(opened.sessionId, {
      kind: 'navigate',
      url: 'https://app.example.test/inbox',
    })
    expect(navigated.title).toContain('/inbox')
    expect(navigated.text).toBe('hello')

    await expect(
      browser.act(opened.sessionId, { kind: 'navigate', url: 'https://evil.test/' }),
    ).rejects.toThrow('browser_host_not_allowed')
    await expect(
      browser.act(opened.sessionId, { kind: 'navigate', url: 'not a url' }),
    ).rejects.toThrow('browser_url_invalid')
  })

  test('actions need a known ref, screenshots are png and close is final', async () => {
    const browser = new InMemoryBrowserDriver({
      now: () => 2,
      page: () => ({ elements: [{ ref: 'e1', role: 'button', name: 'Send' }] }),
    })
    const opened = await browser.open()
    await browser.act(opened.sessionId, { kind: 'navigate', url: 'https://example.test/' })
    await expect(browser.act(opened.sessionId, { kind: 'click', ref: 'e9' })).rejects.toThrow(
      'browser_ref_missing',
    )
    await browser.act(opened.sessionId, { kind: 'click', ref: 'e1' })

    const shot = await browser.screenshot(opened.sessionId)
    expect(shot.mimeType).toBe('image/png')
    expect(shot.byteLength).toBeGreaterThan(0)
    expect(Buffer.from(shot.data, 'base64').toString()).toContain(opened.sessionId)
    expect(browser.history()).toHaveLength(2)

    await browser.close(opened.sessionId)
    expect(await browser.read(opened.sessionId)).toBeNull()
    await expect(browser.screenshot(opened.sessionId)).rejects.toThrow('browser_session_missing')
  })
})

describe('InMemoryComputerDriver', () => {
  test('refuses out-of-bounds clicks and stops for good', async () => {
    const computer = new InMemoryComputerDriver({
      now: () => 3,
      screen: { width: 100, height: 50, scale: 2 },
    })
    const screen = await computer.screen()
    expect(screen).toEqual({ width: 100, height: 50, scale: 2, at: 3 })

    await computer.act({ kind: 'click', x: 10, y: 20 })
    await expect(computer.act({ kind: 'click', x: 100, y: 20 })).rejects.toThrow(
      'computer_coordinate_out_of_bounds',
    )
    await computer.act({ kind: 'type', text: 'hello' })
    expect(computer.actions()).toHaveLength(2)

    const shot = await computer.screenshot()
    expect(Buffer.from(shot.data, 'base64').toString()).toContain('100x50')

    await computer.stop()
    await computer.stop()
    await expect(computer.screen()).rejects.toThrow('computer_driver_stopped')
  })
})

describe('InMemoryTranscription', () => {
  test('returns segments for audio and empty text for an empty clip', async () => {
    const transcription = new InMemoryTranscription({
      now: () => 4,
      text: 'book a table',
      segments: [{ startMs: 0, endMs: 900, text: 'book a table' }],
      language: 'en-US',
    })
    const result = await transcription.transcribe({
      audio: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/webm',
    })
    expect(result.text).toBe('book a table')
    expect(result.durationMs).toBe(900)
    expect(result.language).toBe('en-US')

    const empty = await transcription.transcribe({
      audio: new Uint8Array(),
      mimeType: 'audio/wav',
      language: 'de-DE',
    })
    expect(empty.text).toBe('')
    expect(empty.segments).toEqual([])
    expect(empty.language).toBe('de-DE')
  })

  test('an unsupported format is fatal and provider failure is retryable', async () => {
    const transcription = new InMemoryTranscription()
    await expect(
      transcription.transcribe({ audio: new Uint8Array([1]), mimeType: 'audio/flac' }),
    ).rejects.toBeInstanceOf(FatalError)

    const failure = new RetryableError('provider busy', { code: 'provider_busy' })
    const failing = new InMemoryTranscription({ failWith: failure })
    await expect(
      failing.transcribe({ audio: new Uint8Array([1]), mimeType: 'audio/webm' }),
    ).rejects.toBe(failure)
  })
})

const linkInput = (overrides: Partial<ApprovalLinkCreateInput> = {}): ApprovalLinkCreateInput => ({
  installId: 'install_1',
  accountId: 'acct_1',
  requestId: 'apr_1',
  title: 'Approve sending 3 emails',
  body: 'The bot wants to email three customers.',
  tool: 'network',
  keyArgs: { host: 'mail.example.test' },
  riskSummary: 'tier2 customer message',
  capability: 'cap-abc',
  createdAt: 100,
  expiresAt: 1_000,
  ...overrides,
})

const envelope = (overrides: Partial<ApprovalDecisionEnvelope> = {}): ApprovalDecisionEnvelope => ({
  requestId: 'apr_1',
  installId: 'install_1',
  deviceId: 'device_1',
  action: 'approve',
  decidedAt: 150,
  nonce: 'nonce-1',
  expiresAt: 900,
  signature: 'sig',
  ...overrides,
})

describe('InMemoryApprovalLinkRelay', () => {
  test('create is idempotent per request and the summary hides the capability', async () => {
    let now = 100
    const relay = new InMemoryApprovalLinkRelay({ now: () => now })
    const link = await relay.createLink(linkInput())
    expect(link.status).toBe('pending')
    expect(link.url).toContain(link.id)
    expect(link.token).toBeTruthy()

    now = 110
    const again = await relay.createLink(linkInput())
    expect(again.id).toBe(link.id)
    expect(again.createdAt).toBe(100)

    const summary = await relay.getSummary(link.id, link.token)
    expect(summary).toMatchObject({
      id: link.id,
      requestId: 'apr_1',
      title: 'Approve sending 3 emails',
      status: 'pending',
      tool: 'network',
    })
    expect(JSON.stringify(summary)).not.toContain('cap-abc')
    expect(await relay.getSummary(link.id, 'wrong')).toBeNull()
    expect(await relay.getSummary('missing', link.token)).toBeNull()
  })

  test('decide refuses an unsigned or out-of-scope envelope', async () => {
    const relay = new InMemoryApprovalLinkRelay({ now: () => 200 })
    const link = await relay.createLink(linkInput())

    await expect(relay.decide(link.id, link.token, envelope({ signature: ' ' }))).rejects.toThrow(
      'approval_decision_unsigned',
    )
    await expect(relay.decide(link.id, link.token, envelope({ nonce: '' }))).rejects.toThrow(
      'approval_decision_nonce_required',
    )
    await expect(
      relay.decide(link.id, link.token, envelope({ requestId: 'other' })),
    ).rejects.toThrow('approval_decision_scope_mismatch')
    await expect(relay.decide(link.id, 'wrong', envelope())).rejects.toThrow(
      'approval_link_not_found',
    )
    expect((await relay.getSummary(link.id, link.token))?.status).toBe('pending')
  })

  test('one decision is queued and delivered exactly once', async () => {
    let now = 100
    const relay = new InMemoryApprovalLinkRelay({ now: () => now })
    const link = await relay.createLink(linkInput())
    now = 150
    const decision = await relay.decide(link.id, link.token, envelope())
    expect(decision.outcome).toBe('approved')
    expect(decision.envelope.signature).toBe('sig')

    now = 160
    expect((await relay.getSummary(link.id, link.token))?.status).toBe('approved')
    await expect(relay.decide(link.id, link.token, envelope())).rejects.toThrow(
      'approval_link_already_decided',
    )

    const first = await relay.poll('install_1', { waitMs: 0 })
    expect(first.map((item) => item.requestId)).toEqual(['apr_1'])
    expect(await relay.poll('install_1')).toEqual([])
    expect(await relay.poll('install_2')).toEqual([])
    await expect(relay.poll('install_1', { waitMs: -1 })).rejects.toThrow(
      'approval_link_wait_invalid',
    )
  })

  test('an expired link fails closed and never approves', async () => {
    let now = 100
    const relay = new InMemoryApprovalLinkRelay({ now: () => now })
    const link = await relay.createLink(linkInput())

    now = 1_000
    expect((await relay.getSummary(link.id, link.token))?.status).toBe('expired')
    await expect(relay.decide(link.id, link.token, envelope({ decidedAt: 1_000 }))).rejects.toThrow(
      'approval_link_expired',
    )
    expect(await relay.poll('install_1')).toEqual([])
  })

  test('a request cannot be created already expired or without a capability', async () => {
    const relay = new InMemoryApprovalLinkRelay({ now: () => 2_000 })
    await expect(relay.createLink(linkInput({ expiresAt: 2_000 }))).rejects.toThrow(
      'approval_link_expired',
    )
    await expect(relay.createLink(linkInput({ capability: ' ' }))).rejects.toThrow(
      'approval_link_capability_required',
    )
  })
})

describe('OpenAPI additions', () => {
  const spec = YAML.parse(readFileSync(join(import.meta.dir, '../openapi/api.yaml'), 'utf8')) as {
    paths: Record<string, Record<string, Record<string, unknown>>>
    components: {
      responses: Record<string, Record<string, unknown>>
      schemas: Record<string, Record<string, unknown>>
    }
  }

  function successSchema(path: string, method: string, status: string): string | undefined {
    const response = (spec.paths[path]?.[method]?.responses ?? {}) as Record<
      string,
      Record<string, unknown>
    >
    const content = (response[status]?.content ?? {}) as Record<string, Record<string, unknown>>
    return (content['application/json']?.schema as { $ref?: string } | undefined)?.$ref
  }

  test('POST /feedback is public and returns a receipt', () => {
    const operation = spec.paths['/feedback']?.post
    expect(operation).toBeDefined()
    expect(operation?.security).toEqual([])
    expect(successSchema('/feedback', 'post', '201')).toBe(
      '#/components/schemas/FeedbackReceipt',
    )
    const responses = operation?.responses as Record<string, { $ref?: string }>
    expect(responses['429']?.$ref).toBe('#/components/responses/TooManyRequests')

    const schema = spec.components.schemas.FeedbackRequest
    expect(schema?.required).toEqual(['kind', 'message'])
    const properties = (schema?.properties ?? {}) as Record<string, { enum?: string[] }>
    expect(properties.kind?.enum).toEqual(['bug', 'idea', 'other'])
  })

  test('POST /waitlist is public, unique by email and rate-limited', () => {
    const operation = spec.paths['/waitlist']?.post
    expect(operation).toBeDefined()
    expect(operation?.security).toEqual([])
    expect(successSchema('/waitlist', 'post', '201')).toBe('#/components/schemas/WaitlistEntry')
    const responses = operation?.responses as Record<string, { $ref?: string }>
    expect(responses['409']?.$ref).toBe('#/components/responses/Conflict')
    expect(responses['429']?.$ref).toBe('#/components/responses/TooManyRequests')

    const schema = spec.components.schemas.WaitlistRequest
    expect(schema?.required).toEqual(['email'])
  })

  test('the approval link surface has create, summary, decide and long-poll', () => {
    const create = spec.paths['/approval-links']?.post
    expect(create).toBeDefined()
    // No `security: []`, so the document-wide bearerAuth applies to the desktop.
    expect(create?.security).toBeUndefined()
    expect(successSchema('/approval-links', 'post', '201')).toBe(
      '#/components/schemas/ApprovalLink',
    )
    expect(successSchema('/approval-links', 'post', '200')).toBe(
      '#/components/schemas/ApprovalLink',
    )

    const summary = spec.paths['/approval-links/{linkId}']?.get
    expect(summary).toBeDefined()
    expect(summary?.security).toEqual([])
    expect(successSchema('/approval-links/{linkId}', 'get', '200')).toBe(
      '#/components/schemas/ApprovalLinkSummary',
    )
    const summaryParameters = (spec.paths['/approval-links/{linkId}']?.parameters ?? []) as Array<{
      name: string
      in: string
      required?: boolean
    }>
    expect(summaryParameters).toContainEqual(
      expect.objectContaining({ name: 'token', in: 'query', required: true }),
    )

    const decide = spec.paths['/approval-links/{linkId}/decisions']?.post
    expect(decide).toBeDefined()
    expect(decide?.security).toEqual([])
    expect(successSchema('/approval-links/{linkId}/decisions', 'post', '201')).toBe(
      '#/components/schemas/ApprovalLinkDecision',
    )
    const decideResponses = decide?.responses as Record<string, { $ref?: string }>
    expect(decideResponses['409']?.$ref).toBe('#/components/responses/Conflict')
    expect(decideResponses['410']?.$ref).toBe('#/components/responses/Gone')

    const poll = spec.paths['/approval-decisions']?.get
    expect(poll).toBeDefined()
    expect(poll?.security).toBeUndefined()
    const pollResponses = poll?.responses as Record<string, Record<string, unknown>>
    const pollContent = (pollResponses['200']?.content ?? {}) as Record<
      string,
      { schema?: { type?: string; items?: { $ref?: string } } }
    >
    expect(pollContent['application/json']?.schema?.type).toBe('array')
    expect(pollContent['application/json']?.schema?.items?.$ref).toBe(
      '#/components/schemas/ApprovalLinkDecision',
    )
    const pollParameters = (poll?.parameters ?? []) as Array<{ name: string; required?: boolean }>
    expect(pollParameters).toContainEqual(
      expect.objectContaining({ name: 'installId', required: true }),
    )
  })

  test('the relay schemas keep the capability off the phone', () => {
    expect(spec.components.schemas.ApprovalLinkSummary?.properties).not.toHaveProperty(
      'capability',
    )
    expect(spec.components.schemas.ApprovalLink?.properties).toHaveProperty('token')
    expect(spec.components.schemas.ApprovalDecisionEnvelope?.required).toEqual([
      'requestId',
      'installId',
      'deviceId',
      'action',
      'decidedAt',
      'nonce',
      'expiresAt',
      'signature',
    ])
    expect(spec.components.schemas.ApprovalLinkDecision?.required).toEqual([
      'linkId',
      'requestId',
      'installId',
      'outcome',
      'deviceId',
      'decidedAt',
    ])
  })

  test('every new schema reference resolves', () => {
    for (const name of [
      'FeedbackRequest',
      'FeedbackReceipt',
      'WaitlistRequest',
      'WaitlistEntry',
      'ApprovalLinkCreate',
      'ApprovalLink',
      'ApprovalLinkSummary',
      'ApprovalLinkStatus',
      'ApprovalDecisionEnvelope',
      'ApprovalLinkDecision',
    ]) {
      expect(spec.components.schemas[name]).toBeDefined()
    }
    expect(spec.components.responses.Gone).toBeDefined()
  })
})
