import { describe, expect, test } from 'bun:test'
import { mkdir, rm } from 'node:fs/promises'
import {
  InMemorySecrets,
  type ApprovalResult,
  type EventEnvelope,
  type PermissionContext,
  type PermissionDecision,
  type PermissionPort,
  type ToolCall,
} from '@h1bot/contracts'
import { createHarnessAdapter } from '../src/adapter.js'
import { TEST_MODEL_ID, TEST_PROVIDER_ID, TEST_SECRET_KEY, testProviders } from './fixtures.js'

/**
 * Real-core end-to-end test. It boots the vendored OpenCode core, points the
 * generic OpenAI-compatible provider at a local SSE server, and proves the
 * whole path: reasoning settings, host-forced sequential tool calls, tool
 * results fed back into the loop, permission enforcement and streaming.
 *
 * Gated because it needs the vendored tree installed:
 *   H1BOT_HARNESS_E2E=1 bun test test/e2e.openai-compatible.test.ts
 */
const ENABLED = process.env.H1BOT_HARNESS_E2E === '1'
const e2e = ENABLED ? test : test.skip
const WORKSPACE = 'D:/Temp/opencode/s5-e2e-ws'

interface ChatRequest {
  readonly model: string
  readonly stream?: boolean
  readonly messages: ReadonlyArray<{ readonly role: string; readonly content?: unknown }>
  readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: string } }>
  readonly reasoning_effort?: unknown
  readonly parallel_tool_calls?: unknown
}

interface FakeModelServer {
  readonly baseUrl: string
  readonly requests: ChatRequest[]
  stop(): void
}

function chunk(delta: Record<string, unknown>, finish: string | null = null, extra: Record<string, unknown> = {}): unknown {
  return {
    id: 'chatcmpl-e2e',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: TEST_MODEL_ID,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...extra,
  }
}

function toolCall(id: string, name: string, args: Record<string, unknown>): unknown {
  return chunk({
    role: 'assistant',
    tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  })
}

function startFakeModelServer(script: (round: number) => unknown[]): FakeModelServer {
  const requests: ChatRequest[] = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url)
      if (!url.pathname.endsWith('/chat/completions')) return new Response('not found', { status: 404 })
      const body = (await request.json()) as ChatRequest
      requests.push(body)
      const chunks = script(requests.length)
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(part)}\n\n`))
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
          controller.close()
        },
      })
      return new Response(stream, {
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' },
      })
    },
  })
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, requests, stop: () => server.stop(true) }
}

function twoSequentialReadsThenAnswer(round: number): unknown[] {
  if (round === 1) {
    return [
      chunk({ role: 'assistant', reasoning_content: 'I should read the first file.' }),
      toolCall('call_1', 'read', { path: 'notes.txt' }),
      chunk({}, 'tool_calls'),
    ]
  }
  if (round === 2) {
    return [toolCall('call_2', 'read', { path: 'second.txt' }), chunk({}, 'tool_calls')]
  }
  return [
    chunk({ role: 'assistant', content: 'Done: read both files.' }),
    chunk({}, 'stop', { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
  ]
}

function oneReadThenAnswer(round: number): unknown[] {
  if (round === 1) return [toolCall('call_denied', 'read', { path: 'notes.txt' }), chunk({}, 'tool_calls')]
  return [chunk({ role: 'assistant', content: 'I could not read the file.' }), chunk({}, 'stop')]
}

class RecordingPermission implements PermissionPort {
  readonly checks: ToolCall[] = []
  constructor(private readonly decision: PermissionDecision) {}
  async check(_context: PermissionContext, call: ToolCall): Promise<PermissionDecision> {
    this.checks.push(call)
    return this.decision
  }
  async requestApproval(): Promise<ApprovalResult> {
    return { requestId: 'approval_e2e', outcome: 'approved', decidedAt: Date.now() }
  }
}

async function prepareWorkspace(): Promise<void> {
  await rm(WORKSPACE, { recursive: true, force: true })
  await mkdir(WORKSPACE, { recursive: true })
  await Bun.write(`${WORKSPACE}/notes.txt`, 'hello notes\n')
  await Bun.write(`${WORKSPACE}/second.txt`, 'hello second\n')
}

async function runScenario(options: {
  baseUrl: string
  permission: PermissionPort
}): Promise<{ events: EventEnvelope[]; runId: string; adapter: ReturnType<typeof createHarnessAdapter> }> {
  const secrets = new InMemorySecrets()
  await secrets.set(TEST_SECRET_KEY, 'test-key-not-a-real-secret')
  const adapter = createHarnessAdapter({
    secrets,
    permission: options.permission,
    providers: testProviders(),
    providerOverrides: {
      [TEST_PROVIDER_ID]: { baseUrl: options.baseUrl, reasoningEffort: 'medium', parallelToolCalls: false },
    },
  })

  const { runId } = await adapter.start({
    taskId: 'task_e2e',
    botId: 'bot_e2e',
    goal: 'Read notes.txt and second.txt, then summarise both.',
    workspaceDir: WORKSPACE,
    model: { provider: TEST_PROVIDER_ID, model: TEST_MODEL_ID },
    permissionLevel: 'workspace_write',
  })

  const events: EventEnvelope[] = []
  try {
    await adapter.stream(runId, (event) => events.push(event))
  } finally {
    if (adapter.isRunning(runId)) await adapter.stop(runId)
  }
  return { events, runId, adapter }
}

describe('an OpenAI-compatible endpoint over the real vendored core (H3/H4/H5)', () => {
  e2e(
    'streams reasoning, forces sequential tool calls and feeds results back',
    async () => {
      await prepareWorkspace()
      const server = startFakeModelServer(twoSequentialReadsThenAnswer)
      const permission = new RecordingPermission('allow')
      try {
        const { events, runId, adapter } = await runScenario({ baseUrl: server.baseUrl, permission })

        // Nothing went wrong on the way to the provider.
        expect(server.requests).toHaveLength(3)
        for (const request of server.requests) {
          expect(request.model).toBe(TEST_MODEL_ID)
          expect(request.stream).toBe(true)
          expect(request.reasoning_effort).toBe('medium')
          expect(request.parallel_tool_calls).toBe(false)
          expect(request.tools?.some((tool) => tool.function?.name === 'read')).toBe(true)
        }
        // Tool results were fed back before the next model turn.
        expect(server.requests[1]?.messages.map((message) => message.role)).toContain('tool')
        expect(server.requests[2]?.messages.map((message) => message.role)).toContain('tool')

        const toolCalls = events.filter((event) => event.type === 'tool.call').map((event) => event.payload as Record<string, unknown>)
        expect(toolCalls.map((call) => call.name)).toEqual(['read', 'read'])
        expect(toolCalls.map((call) => call.input)).toEqual([{ path: 'notes.txt' }, { path: 'second.txt' }])

        const toolResults = events
          .filter((event) => event.type === 'tool.result')
          .map((event) => event.payload as Record<string, unknown>)
        expect(toolResults).toHaveLength(2)
        expect(toolResults.every((result) => result.ok === true)).toBe(true)

        const reasoning = events.filter(
          (event) => event.type === 'agent.message' && (event.payload as { kind?: string }).kind === 'reasoning',
        )
        expect(reasoning.length).toBeGreaterThan(0)

        const completed = events.filter(
          (event) => event.type === 'agent.message' && (event.payload as { kind?: string }).kind === 'text.completed',
        )
        const lastCompleted = completed.at(-1)
        if (!lastCompleted) throw new Error('the model never completed a text message')
        expect((lastCompleted.payload as { text?: string }).text).toContain('Done')

        expect(events.filter((event) => event.type === 'diagnostic').at(-1)?.payload).toEqual({ kind: 'execution.succeeded' })
        expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1))
        expect(adapter.isRunning(runId)).toBe(false)
        expect(adapter.status(runId)).toBe('finished')

        // Every core tool call passed through the H1BOT permission engine first.
        expect(permission.checks.map((call) => call.name)).toEqual(['read', 'read'])
        expect(permission.checks.map((call) => call.input)).toEqual([{ path: 'notes.txt' }, { path: 'second.txt' }])
      } finally {
        server.stop()
      }
    },
    120_000,
  )

  e2e(
    'a denied tool call is blocked before it runs and reported to the model',
    async () => {
      await prepareWorkspace()
      const server = startFakeModelServer(oneReadThenAnswer)
      const permission = new RecordingPermission('deny')
      try {
        const { events } = await runScenario({ baseUrl: server.baseUrl, permission })

        expect(permission.checks.map((call) => call.name)).toEqual(['read'])
        const toolResults = events
          .filter((event) => event.type === 'tool.result')
          .map((event) => event.payload as Record<string, unknown>)
        expect(toolResults).toHaveLength(1)
        expect(toolResults[0]?.ok).toBe(false)
        expect(toolResults[0]?.name).toBe('read')

        // The model saw the denial as a tool result, not as a silent success.
        const report = JSON.stringify(server.requests[1]?.messages ?? []).toLowerCase()
        expect(report).toContain('denied')

        expect(events.filter((event) => event.type === 'diagnostic').at(-1)?.payload).toEqual({ kind: 'execution.succeeded' })
      } finally {
        server.stop()
      }
    },
    120_000,
  )
})
