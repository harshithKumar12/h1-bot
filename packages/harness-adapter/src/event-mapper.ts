import type { EventDraft } from '@h1bot/contracts'
import { classifyVendorError, vendorErrorMessage, type VendorSessionErrorLike } from './error-mapping.js'
import { redact } from './redact.js'
import type { VendorEvent } from './types.js'

export type TerminalOutcome = 'succeeded' | 'failed' | 'interrupted'

export interface MappedVendorEvent {
  readonly draft: EventDraft | null
  readonly terminal?: TerminalOutcome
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
        return draft('step.start', {
          stepId: text(data, 'assistantMessageID'),
          agent: text(data, 'agent'),
          model: jsonSafe(data.model),
          startedAt: num(data, 'started'),
        })

      case 'session.step.ended':
        return draft('step.end', {
          stepId: text(data, 'assistantMessageID'),
          finish: text(data, 'finish'),
          rawFinish: text(data, 'rawFinish'),
          tokens: jsonSafe(data.tokens),
          cost: jsonSafe(data.cost),
          files: jsonSafe(data.files),
        })

      case 'session.step.failed': {
        const error = this.vendorError(data.error)
        return draft('error', {
          class: classifyVendorError(this.errorLike(data.error)),
          code: error.code,
          message: error.message,
          stepId: text(data, 'assistantMessageID'),
        })
      }

      case 'session.text.delta':
        return draft('agent.message', {
          kind: 'text',
          messageId: text(data, 'assistantMessageID'),
          ordinal: num(data, 'ordinal'),
          delta: redact(text(data, 'delta') ?? '', this.secrets),
        })

      case 'session.text.ended':
        return draft('agent.message', {
          kind: 'text.completed',
          messageId: text(data, 'assistantMessageID'),
          ordinal: num(data, 'ordinal'),
          text: redact(text(data, 'text') ?? '', this.secrets),
          final: true,
        })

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
          error: this.vendorError(data.error),
          content: jsonSafe(data.content),
        })
      }

      case 'session.execution.failed': {
        const error = this.vendorError(data.error)
        return {
          draft: {
            taskId: this.identity.taskId,
            botId: this.identity.botId,
            type: 'error',
            payload: jsonSafe(error),
            ...(ts === undefined ? {} : { ts }),
          },
          terminal: 'failed',
        }
      }

      case 'session.execution.interrupted':
        return {
          ...draft('diagnostic', { kind: 'execution.interrupted', reason: text(data, 'reason') }),
          terminal: 'interrupted',
        }

      case 'session.execution.succeeded':
        return { ...draft('diagnostic', { kind: 'execution.succeeded' }), terminal: 'succeeded' }

      case 'session.retry.scheduled':
        return draft('retry.scheduled', {
          attempt: num(data, 'attempt'),
          delay: num(data, 'delay'),
          error: jsonSafe(data.error),
        })

      default:
        return { draft: null }
    }
  }

  private errorLike(value: unknown): VendorSessionErrorLike | undefined {
    return value && typeof value === 'object' ? (value as VendorSessionErrorLike) : undefined
  }

  private vendorError(value: unknown): {
    readonly class: string
    readonly code: string
    readonly message: string
    readonly status?: number
    readonly retryAfterMs?: number
  } {
    const like = this.errorLike(value)
    const status = typeof like?.status === 'number' ? like.status : undefined
    const retryAfterMs = typeof like?.retryAfterMs === 'number' ? like.retryAfterMs : undefined
    return {
      class: classifyVendorError(like),
      code: typeof like?.type === 'string' ? `harness_${like.type}` : 'harness_error',
      message: vendorErrorMessage(like, this.secrets),
      ...(status === undefined ? {} : { status }),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    }
  }
}
