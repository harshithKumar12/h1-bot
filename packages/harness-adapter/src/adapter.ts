import {
  FatalError,
  isH1BotError,
  makeEvent,
  type EventEnvelope,
  type HarnessPort,
  type HarnessRun,
  type HarnessStartOptions,
  type RunId,
  type ToolCallRequest,
  type ToolCallResult,
} from '@h1bot/contracts'
import path from 'node:path'
import { createEmbeddedCoreHost } from './core/embedded-host.js'
import { RunEventMapper, type TerminalOutcome } from './event-mapper.js'
import { buildHarnessConfig, resolveApiKey } from './provider/config.js'
import { ProviderRegistry, type ProviderSpec } from './provider/registry.js'
import { PermissionGate } from './permission-gate.js'
import { buildRunPrompt, buildRunTitle } from './prompt.js'
import { redact, safeMessage } from './redact.js'
import type {
  ActiveRun,
  CoreHost,
  HarnessAdapterOptions,
  ProviderRuntimeOverrides,
  VendorEvent,
} from './types.js'

let runCounter = 0

function nextRunId(): string {
  runCounter += 1
  return `run_${Date.now().toString(36)}_${runCounter}`
}

/**
 * HarnessPort over the vendored OpenCode core (H1).
 *
 * - One embedded core host per run, so runs cannot leak state into each other.
 * - Provider/model/endpoint/key all come from the registry + SecretsPort (H2/H3/H6).
 * - Vendor session events are translated into the shared envelope (H4).
 * - Every core tool call passes the PermissionPort gate first (H5).
 */
export class OpenCodeHarnessAdapter implements HarnessPort {
  readonly providers: ProviderRegistry
  private readonly runs = new Map<string, ActiveRun>()
  private readonly secrets: HarnessAdapterOptions['secrets']
  private readonly permission: HarnessAdapterOptions['permission']
  private readonly core: NonNullable<HarnessAdapterOptions['core']>
  private readonly toolExecutor: HarnessAdapterOptions['toolExecutor']
  private readonly providerOverrides: Readonly<Record<string, ProviderRuntimeOverrides>>
  private readonly redactOption: HarnessAdapterOptions['redact']
  private readonly eventId: HarnessAdapterOptions['eventId']

  constructor(options: HarnessAdapterOptions) {
    this.secrets = options.secrets
    this.permission = options.permission
    this.providers = options.providers ?? new ProviderRegistry()
    this.providerOverrides = options.providerOverrides ?? {}
    this.toolExecutor = options.toolExecutor
    this.core = options.core ?? createEmbeddedCoreHost
    this.redactOption = options.redact
    this.eventId = options.eventId
  }

  /** Add a provider at runtime; the switch point stays open (H6). */
  registerProvider(spec: ProviderSpec): this {
    this.providers.register(spec)
    return this
  }

  async start(options: HarnessStartOptions): Promise<HarnessRun> {
    this.validateStart(options)
    const overrides = this.providerOverrides[options.model.provider]
    const resolved = this.providers.resolve(
      options.model,
      overrides?.baseUrl === undefined ? undefined : { baseUrl: overrides.baseUrl },
    )
    let apiKey: string
    try {
      apiKey = await resolveApiKey(this.secrets, resolved)
    } catch (error) {
      if (isH1BotError(error)) throw error
      throw new FatalError('The model API key could not be read', {
        code: 'secret_read_failed',
        details: { provider: resolved.spec.id },
      })
    }
    const redactText = (text: string): string =>
      this.redactOption ? this.redactOption(text) : redact(text, [apiKey])
    const config = buildHarnessConfig({
      resolved,
      apiKey,
      ...(overrides === undefined ? {} : { overrides }),
    })
    const context = {
      botId: options.botId,
      taskId: options.taskId,
      workspaceDir: options.workspaceDir,
      level: options.permissionLevel,
    }
    const gate = new PermissionGate(this.permission, context, redactText)
    const runId = nextRunId()
    const run: ActiveRun = {
      runId,
      options,
      gate,
      context,
      mapper: new RunEventMapper({ taskId: options.taskId, botId: options.botId }, [apiKey]),
      events: [],
      idempotent: new Map(),
      seq: 0,
      status: 'starting',
      finished: false,
      wakeups: new Set(),
    }
    this.runs.set(runId, run)

    try {
      const host = await this.core({
        config,
        workspaceDir: options.workspaceDir,
        gate,
        onEvent: (event) => this.ingest(run, event),
        redactText,
      })
      run.host = host
      const started = await host.start({
        workspaceDir: options.workspaceDir,
        model: resolved.modelRef,
        prompt: buildRunPrompt(options.goal, options.instructions),
        title: buildRunTitle(options.goal),
      })
      run.sessionId = started.sessionId
      if (!run.finished) run.status = 'running'
      return { runId }
    } catch (error) {
      this.runs.delete(runId)
      await this.closeHost(run)
      if (isH1BotError(error)) throw error
      throw new FatalError('The harness could not accept the run', {
        code: 'harness_start_failed',
        details: { reason: redactText(safeMessage(error)) },
      })
    }
  }

  async stream(
    runId: RunId,
    handler: (event: EventEnvelope) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const run = this.requireRun(runId)
    let index = 0
    while (true) {
      if (signal?.aborted) return
      while (index < run.events.length) {
        if (signal?.aborted) return
        handler(run.events[index] as EventEnvelope)
        index += 1
      }
      if (run.finished) return
      await this.waitForWork(run, signal)
    }
  }

  async callTool(request: ToolCallRequest): Promise<ToolCallResult> {
    const run = this.requireRun(request.runId)
    const key = request.idempotencyKey
    if (key !== undefined) {
      const cached = run.idempotent.get(key)
      if (cached) return cached
    }
    const result = await this.executeTool(run, request)
    if (key !== undefined) run.idempotent.set(key, result)
    return result
  }

  async stop(runId: RunId): Promise<void> {
    const run = this.runs.get(runId)
    if (!run || run.finished) return
    this.finish(run, 'interrupted', { kind: 'run.stopped' })
  }

  isRunning(runId: RunId): boolean {
    const run = this.runs.get(runId)
    return run !== undefined && !run.finished
  }

  /** Current run status; useful for diagnostics without widening HarnessPort. */
  status(runId: RunId): ActiveRun['status'] | undefined {
    return this.runs.get(runId)?.status
  }

  private async executeTool(run: ActiveRun, request: ToolCallRequest): Promise<ToolCallResult> {
    const decision = await run.gate.authorize(request.call)
    if (!decision.allowed) return { ok: false, error: decision.error }
    if (!this.toolExecutor) {
      return {
        ok: false,
        error: `Tool ${request.call.name} runs inside the agent loop; no out-of-band executor is configured`,
      }
    }
    try {
      return await this.toolExecutor.execute(
        { runId: run.runId, taskId: run.options.taskId, botId: run.options.botId },
        request.call,
      )
    } catch (error) {
      return { ok: false, error: safeMessage(error) }
    }
  }

  private ingest(run: ActiveRun, event: VendorEvent): void {
    if (run.finished) return
    const mapped = run.mapper.map(event)
    if (mapped.draft) {
      run.seq += 1
      const envelope = makeEvent(mapped.draft, run.seq, this.eventId?.())
      run.events.push(envelope)
      this.wake(run)
    }
    if (mapped.terminal) this.finish(run, mapped.terminal)
  }

  private finish(run: ActiveRun, outcome: TerminalOutcome, diagnostic?: Record<string, unknown>): void {
    if (run.finished) return
    if (diagnostic) {
      run.seq += 1
      run.events.push(
        makeEvent(
          { taskId: run.options.taskId, botId: run.options.botId, type: 'diagnostic', payload: diagnostic },
          run.seq,
          this.eventId?.(),
        ),
      )
    }
    run.status = outcome === 'succeeded' ? 'finished' : outcome === 'interrupted' ? 'stopped' : 'failed'
    run.finished = true
    this.wake(run)
    void this.closeHost(run)
  }

  private async closeHost(run: ActiveRun): Promise<void> {
    const host: CoreHost | undefined = run.host
    run.host = undefined
    if (!host) return
    await host.interrupt().catch(() => undefined)
    await host.close().catch(() => undefined)
  }

  private waitForWork(run: ActiveRun, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false
      const settle = (): void => {
        if (settled) return
        settled = true
        run.wakeups.delete(onWake)
        signal?.removeEventListener('abort', settle)
        resolve()
      }
      const onWake = (): void => settle()
      run.wakeups.add(onWake)
      signal?.addEventListener('abort', settle, { once: true })
    })
  }

  private wake(run: ActiveRun): void {
    const wakeups = run.wakeups
    run.wakeups = new Set()
    for (const wake of wakeups) wake()
  }

  private requireRun(runId: RunId): ActiveRun {
    const run = this.runs.get(runId)
    if (!run) throw new FatalError(`Unknown run: ${runId}`, { code: 'unknown_run' })
    return run
  }

  private validateStart(options: HarnessStartOptions): void {
    if (!options.taskId) throw new FatalError('taskId is required', { code: 'invalid_start_options' })
    if (!options.botId) throw new FatalError('botId is required', { code: 'invalid_start_options' })
    if (!options.goal.trim()) throw new FatalError('goal is required', { code: 'invalid_start_options' })
    if (!options.workspaceDir || !path.isAbsolute(options.workspaceDir)) {
      throw new FatalError('workspaceDir must be absolute', { code: 'invalid_workspace' })
    }
  }
}

export function createHarnessAdapter(options: HarnessAdapterOptions): OpenCodeHarnessAdapter {
  return new OpenCodeHarnessAdapter(options)
}
