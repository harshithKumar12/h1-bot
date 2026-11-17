import type { EventDraft, H1BotError } from '@h1bot/contracts'
import { toContractError, type VendorSessionErrorLike } from './error-mapping.js'
import { redact } from './redact.js'
import type { VendorEvent } from './types.js'

export type TerminalOutcome = 'succeeded' | 'failed' | 'interrupted'

export interface MappedVendorEvent {
  readonly draft: EventDraft | null
  readonly terminal?: TerminalOutcome
  readonly failure?: H1BotError
}

export interface MapperIdentity {
  readonly taskId: string
  readonly botId: string
}

type Data = Readonly<Record<string, unknown>>

const text = (data: Data, key: string): string | undefined =>
  typeof data[key] === 'string' ? (data[key] as string) : undefined
const num = (data: Data, key: string): number | undefined =>
  typeof data[key] === 'number' && Number.isFinite(data[key] as number) ? (data[key] as number) : undefined

/** Keep payloads JSON-safe: the event log is persisted by the runtime. */
function jsonSafe(value: unknown): unknown {
  if (value === undefined) return undefined
  try {
    return JSON.parse(JSON.stringify(value)) as unknown
  } catch {
    return undefined
  }
}

/**
 * Translates vendored OpenCode session events into the H1BOT event envelope
 * draft (H4). The runtime assigns `id`/`seq`, this only decides `type` and a
 * stable payload. Unknown vendor events are ignored, never guessed at.
 */
export class RunEventMapper {
  private readonly toolNames = new Map<string, string>()
  private readonly completedTexts = new Set<string>()
  private lastStep?: { id: string | undefined; finish: string | undefined }

  constructor(
    private readonly identity: MapperIdentity,
    private readonly secrets: readonly string[] = [],
  ) {}

  /** Tool name learned from `tool.input.started`, keyed by vendor call id. */
  toolName(callId: string): string | undefined {
    return this.toolNames.get(callId)
  }

  map(event: VendorEvent): MappedVendorEvent {
    const data: Data = event.data ?? {}
    const ts = typeof event.created === 'number' ? event.created : undefined
    const draft = (type: string, payload: unknown): MappedVendorEvent => ({
      draft: {
        taskId: this.identity.taskId,
        botId: this.identity.botId,
        type,
        payload: jsonSafe(payload),
        ...(ts === undefined ? {} : { ts }),
      },
    })

    switch (event.type) {
      case 'session.step.started':
        this.lastStep = undefined
        return draft('step.start', {
          stepId: text(data, 'assistantMessageID'),
          agent: text(data, 'agent'),
          model: jsonSafe(data.model),
          startedAt: num(data, 'started'),
        })

      case 'session.step.ended':
        this.lastStep = { id: text(data, 'assistantMessageID'), finish: text(data, 'finish') }
        return draft('step.end', {
          stepId: text(data, 'assistantMessageID'),
          finish: text(data, 'finish'),
          rawFinish: text(data, 'rawFinish'),
          tokens: jsonSafe(data.tokens),
          cost: jsonSafe(data.cost),
          files: jsonSafe(data.files),
        })

      case 'session.step.failed': {
        const failure = toContractError(this.errorLike(data.error), this.secrets)
        return {
          ...draft('error', { ...this.errorPayload(failure), stepId: text(data, 'assistantMessageID') }),
          terminal: 'failed',
          failure,
        }
      }

      case 'session.text.delta':
        return draft('agent.message', {
          kind: 'text',
          messageId: text(data, 'assistantMessageID'),
          ordinal: num(data, 'ordinal'),
          delta: redact(text(data, 'delta') ?? '', this.secrets),
        })

      case 'session.text.ended': {
        const messageId = text(data, 'assistantMessageID')
        if (messageId && (text(data, 'text') ?? '').trim() !== '') this.completedTexts.add(messageId)
        return draft('agent.message', {
          kind: 'text.completed',
          messageId: text(data, 'assistantMessageID'),
          ordinal: num(data, 'ordinal'),
          text: redact(text(data, 'text') ?? '', this.secrets),
          final: true,
        })
      }

      case 'session.reasoning.delta':
        return draft('agent.message', {
          kind: 'reasoning',
          messageId: text(data, 'assistantMessageID'),
          ordinal: num(data, 'ordinal'),
          delta: redact(text(data, 'delta') ?? '', this.secrets),
        })

      case 'session.reasoning.ended':
        return draft('agent.message', {
          kind: 'reasoning.completed',
          messageId: text(data, 'assistantMessageID'),
          ordinal: num(data, 'ordinal'),
          text: redact(text(data, 'text') ?? '', this.secrets),
          final: true,
        })

      case 'session.tool.input.started': {
        const id = text(data, 'id')
        const name = text(data, 'name')
        if (id && name) this.toolNames.set(id, name)
        return { draft: null }
      }

      case 'session.tool.called': {
        const id = text(data, 'id') ?? 'unknown'
        return draft('tool.call', {
          callId: id,
          name: this.toolNames.get(id) ?? 'unknown',
          input: jsonSafe(data.input),
          executed: data.executed === true,
        })
      }

      case 'session.tool.success': {
        const id = text(data, 'id') ?? 'unknown'
        return draft('tool.result', {
          callId: id,
          name: this.toolNames.get(id) ?? 'unknown',
          ok: true,
          content: jsonSafe(data.content),
          metadata: jsonSafe(data.metadata),
        })
      }

      case 'session.tool.failed': {
        const id = text(data, 'id') ?? 'unknown'
        return draft('tool.result', {
          callId: id,
          name: this.toolNames.get(id) ?? 'unknown',
          ok: false,
          error: this.errorPayload(toContractError(this.errorLike(data.error), this.secrets)),
          content: jsonSafe(data.content),
        })
      }

      case 'session.execution.failed': {
        const failure = toContractError(this.errorLike(data.error), this.secrets)
        return {
          ...draft('error', this.errorPayload(failure)),
          terminal: 'failed',
          failure,
        }
      }

      case 'session.execution.interrupted':
        return {
          ...draft('diagnostic', { kind: 'execution.interrupted', reason: text(data, 'reason') }),
          terminal: 'interrupted',
        }

      case 'session.execution.succeeded': {
        if (this.lastStep?.id && this.lastStep.finish === 'stop' && this.completedTexts.has(this.lastStep.id)) {
          return { ...draft('diagnostic', { kind: 'execution.succeeded' }), terminal: 'succeeded' }
        }
        const failure = toContractError({ type: 'provider.invalid-output' })
        return { ...draft('error', this.errorPayload(failure)), terminal: 'failed', failure }
      }

      case 'session.retry.scheduled': {
        const at = num(data, 'at')
        return draft('retry.scheduled', {
          attempt: num(data, 'attempt'),
          delay: at === undefined ? num(data, 'delay') : Math.max(0, at - (ts ?? Date.now())),
          error: this.errorPayload(toContractError(this.errorLike(data.error), this.secrets)),
        })
      }

      default:
        return { draft: null }
    }
  }

  private errorLike(value: unknown): VendorSessionErrorLike | undefined {
    return value && typeof value === 'object' ? (value as VendorSessionErrorLike) : undefined
  }

  private errorPayload(error: H1BotError): Record<string, unknown> {
    return {
      class: error.kind,
      code: error.code,
      message: error.message,
      ...error.details as Record<string, unknown> | undefined,
    }
  }
}
