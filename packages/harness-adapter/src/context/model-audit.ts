import { redact } from '../redact.js'

/**
 * Model-call audit payload builder (HX11).
 *
 * The harness owns the raw request/response; the audit log must never see a raw
 * secret. Text goes through the adapter's redactor (registered secrets plus
 * bearer/api-key/`sk-` shapes) and then through a second pass for the other
 * secret shapes providers hand out. Token counts, model id and duration are
 * kept as-is; they are what makes a trajectory useful.
 */
export interface ModelExchangeInput {
  /** Model id, e.g. `deepseek-chat`. */
  readonly model: string
  readonly prompt: string
  readonly response: string
  readonly tokensIn?: number
  readonly tokensOut?: number
  readonly durationMs?: number
  /** Values registered with the adapter; each is replaced verbatim. */
  readonly secrets?: readonly string[]
}

export interface ModelCallAuditPayload {
  readonly prompt: string
  readonly response: string
  readonly tokensIn: number
  readonly tokensOut: number
  readonly model: string
  readonly durationMs: number
}

/** Structurally assignable to the runtime's `model_call` audit payload. */
export interface ModelExchangeAudit {
  readonly type: 'model_call'
  readonly payload: ModelCallAuditPayload
}

/** Provider-shaped tokens the generic adapter redactor does not cover. */
const SECRET_SHAPED: readonly { readonly pattern: RegExp; readonly replace: string }[] = [
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replace: '[redacted]' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replace: '[redacted]' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replace: '[redacted]' },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: '[redacted]' },
  { pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, replace: '[redacted]' },
  {
    pattern: /\b(secret|token|password|passwd|client[_-]?secret)\s*[:=]\s*["']?[^\s"',;]{8,}/gi,
    replace: '$1=[redacted]',
  },
]

function scrub(text: string, secrets: readonly string[]): string {
  let out = redact(text, secrets)
  for (const rule of SECRET_SHAPED) out = out.replace(rule.pattern, rule.replace)
  return out
}

function count(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

function duration(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

/** Turn one model exchange into a redacted `model_call` audit payload. */
export function redactModelExchange(input: ModelExchangeInput): ModelExchangeAudit {
  const secrets = input.secrets ?? []
  return {
    type: 'model_call',
    payload: {
      prompt: scrub(input.prompt, secrets),
      response: scrub(input.response, secrets),
      tokensIn: count(input.tokensIn),
      tokensOut: count(input.tokensOut),
      model: scrub(input.model, secrets),
      durationMs: duration(input.durationMs),
    },
  }
}
