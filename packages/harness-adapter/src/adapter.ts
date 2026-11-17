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
import { ProviderRegistry, type ProviderSpec, type ResolvedProvider } from './provider/registry.js'
import { PermissionGate } from './permission-gate.js'
import { buildRunPrompt, buildRunTitle } from './prompt.js'
import { redact, safeMessage } from './redact.js'
import { redactModelExchange } from './context/model-audit.js'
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

/** Host a credential lease may be presented to; undefined for a malformed URL. */
function hostOf(baseUrl: string): string | undefined {
  try {
    return new URL(baseUrl).host
  } catch {
    return undefined
  }
}

/** First positive integer among the vendor's token-count aliases. */
function tokenCount(tokens: Readonly<Record<string, unknown>>, keys: readonly string[]): number {
  for (const key of keys) {
    const value = tokens[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value)
  }
  return 0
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
  private readonly credentials: HarnessAdapterOptions['credentials']
  private readonly permission: HarnessAdapterOptions['permission']
  private readonly core: NonNullable<HarnessAdapterOptions['core']>
  private readonly toolExecutor: HarnessAdapterOptions['toolExecutor']
  private readonly providerOverrides: Readonly<Record<string, ProviderRuntimeOverrides>>
  private readonly redactOption: HarnessAdapterOptions['redact']
  private readonly eventId: HarnessAdapterOptions['eventId']

  constructor(options: HarnessAdapterOptions) {
    this.secrets = options.secrets
    this.credentials = options.credentials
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
    let leaseId: string | undefined
    let leaseDiagnostic: Record<string, unknown> | undefined
    try {
      const credential = await this.leaseApiKey(options, resolved)
      apiKey = credential.apiKey
      leaseId = credential.leaseId
      leaseDiagnostic = credential.diagnostic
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
    const prompt = buildRunPrompt(options.goal, options.instructions)
    const run: ActiveRun = {
      runId,
      options,
      gate,
      context,
      mapper: new RunEventMapper({ taskId: options.taskId, botId: options.botId }, [apiKey]),
      events: [],
      idempotent: new Map(),
      leaseId,
      audit: {
        prompt,
        model: resolved.modelRef.model,
        response: '',
        tokensIn: 0,
        tokensOut: 0,
        startedAt: Date.now(),
        secrets: [apiKey],
      },
      seq: 0,
      status: 'starting',
      finished: false,
      wakeups: new Set(),
    }
    this.runs.set(runId, run)
    if (leaseDiagnostic !== undefined) {
      run.seq += 1
      run.events.push(
        makeEvent(
          {
            taskId: options.taskId,
            botId: options.botId,
            type: 'diagnostic',
            payload: leaseDiagnostic,
          },
          run.seq,
          this.eventId?.(),
        ),
      )
    }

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
        prompt,
        title: buildRunTitle(options.goal),
      })
      run.sessionId = started.sessionId
      if (!run.finished) run.status = 'running'
      return { runId }
    } catch (error) {
      this.runs.delete(runId)
      this.revokeLease(run)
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
      if (run.finished) {
        if (run.failure) throw run.failure
        return
      }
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

  /**
   * HX16: the provider key is presented through a short-lived lease scoped to
   * this bot, task and run. A broker that cannot issue one is not a hard stop —
   * the key is read through `SecretsPort` and the downgrade is reported on the
   * run's event stream.
   */
  private async leaseApiKey(
    options: HarnessStartOptions,
    resolved: ResolvedProvider,
  ): Promise<{
    readonly apiKey: string
    readonly leaseId?: string
    readonly diagnostic?: Record<string, unknown>
  }> {
    const broker = this.credentials
    if (broker === undefined) return { apiKey: await resolveApiKey(this.secrets, resolved) }
    const host = hostOf(resolved.baseUrl)
    try {
      const lease = await broker.lease(resolved.secretKey, {
        botId: options.botId,
        taskId: options.taskId,
        tool: 'model',
        purpose: 'model_call',
        hosts: host === undefined ? [] : [host],
      })
      const apiKey = await broker.secret(lease.leaseId)
      if (apiKey.trim() === '') throw new Error('lease_secret_empty')
      return { apiKey: apiKey.trim(), leaseId: lease.leaseId }
    } catch (error) {
      const apiKey = await resolveApiKey(this.secrets, resolved)
      return {
        apiKey,
        diagnostic: {
          reason: 'credential.lease_failed',
          provider: resolved.spec.id,
          message: safeMessage(error),
        },
      }
    }
  }

  /** Revoke the run's credential lease; idempotent and never throws. */
  private revokeLease(run: ActiveRun): void {
    const leaseId = run.leaseId
    run.leaseId = undefined
    const broker = this.credentials
    if (leaseId === undefined || broker === undefined) return
    void broker.revoke(leaseId).catch(() => undefined)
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
    this.accumulate(run, event)
    const mapped = run.mapper.map(event)
    if (mapped.draft) {
      run.seq += 1
      const envelope = makeEvent(mapped.draft, run.seq, this.eventId?.())
      run.events.push(envelope)
      this.wake(run)
    }
    if (mapped.failure) run.failure = mapped.failure
    if (mapped.terminal) this.finish(run, mapped.terminal)
  }

  /** HX11: keep the completed text and token counts the audit row needs. */
  private accumulate(run: ActiveRun, event: VendorEvent): void {
    const data = event.data ?? {}
    if (event.type === 'session.text.ended' && typeof data.text === 'string' && data.text !== '') {
      run.audit.response =
        run.audit.response === '' ? data.text : `${run.audit.response}\n\n${data.text}`
    }
    if (event.type === 'session.step.ended') {
      const tokens = data.tokens
      if (tokens !== null && typeof tokens === 'object') {
        run.audit.tokensIn += tokenCount(tokens as Record<string, unknown>, [
          'input',
          'inputTokens',
          'prompt',
          'promptTokens',
        ])
        run.audit.tokensOut += tokenCount(tokens as Record<string, unknown>, [
          'output',
          'outputTokens',
          'completion',
          'completionTokens',
        ])
      }
    }
  }

  /**
   * Emit the redacted `model_call` event at finish. The runtime turns it into a
   * durable audit row; a run that produced neither text nor tokens emits none.
   */
  private recordModelCall(run: ActiveRun): void {
    const audit = run.audit
    if (audit.response === '' && audit.tokensIn === 0 && audit.tokensOut === 0) return
    const exchange = redactModelExchange({
      model: audit.model,
      prompt: audit.prompt,
      response: audit.response,
      tokensIn: audit.tokensIn,
      tokensOut: audit.tokensOut,
      durationMs: Date.now() - audit.startedAt,
      secrets: audit.secrets,
    })
    run.seq += 1
    run.events.push(
      makeEvent(
        {
          taskId: run.options.taskId,
          botId: run.options.botId,
          type: 'model_call',
          payload: exchange.payload,
        },
        run.seq,
        this.eventId?.(),
      ),
    )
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
    this.recordModelCall(run)
    if (outcome === 'interrupted') {
      run.failure = new FatalError('The model run was interrupted before completion', { code: 'harness_interrupted' })
    }
    run.status = outcome === 'succeeded' ? 'finished' : outcome === 'interrupted' ? 'stopped' : 'failed'
    run.finished = true
    this.revokeLease(run)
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
