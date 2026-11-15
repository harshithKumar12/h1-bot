import { SECRET_KEYS, type ModelRef, type TranscriptionResult } from '@h1bot/contracts'
import { OPENAI_COMPATIBLE_PROVIDER_ID } from '@h1bot/harness-adapter'
import type { SecretsPort } from '@h1bot/contracts'
import { badRequest, conflict, LocalServerError } from './errors.js'

/**
 * Push-to-talk transcription (D15).
 *
 * The renderer records audio and hands it to this service through the loopback
 * server; the endpoint and the key stay here. Both come from the same Settings
 * the model calls use: the saved OpenAI-compatible endpoint and `model.<provider>.apiKey`.
 * Nothing vendor-specific is hardcoded — `<endpoint>/audio/transcriptions` is the
 * OpenAI-compatible path every such endpoint shares.
 *
 * Two rules shape this module:
 * - nothing that leaves it may contain the key, the endpoint or the audio;
 * - the feature is advertised only after a real probe, so the UI never offers a
 *   microphone against an endpoint that has no transcription support.
 */

export type TranscriptionCapability =
  | 'ready'
  | 'no_endpoint'
  | 'no_key'
  | 'unauthorized'
  | 'unsupported'
  | 'unreachable'

export interface TranscriptionStatus {
  readonly featureEnabled: boolean
  /** True only when the probe proved the endpoint accepts audio. */
  readonly supported: boolean
  readonly capability: TranscriptionCapability
  /** Provider id only; the endpoint URL may carry credentials and never crosses the seam. */
  readonly provider: string
  readonly model: string
  readonly checkedAt: number | null
  readonly reason: string
}

export interface TranscriptionInput {
  readonly bytes: Uint8Array
  readonly mimeType: string
  readonly language?: string
}

/** The part of `SettingsStore` this service reads; a narrow seam keeps it testable. */
export interface TranscriptionSettings {
  readAll(): { readonly modelEndpoint: string | null; readonly model: ModelRef | null }
}

export interface TranscriptionServiceOptions {
  readonly settings: TranscriptionSettings
  readonly secrets: SecretsPort
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  readonly now?: () => number
  readonly logger?: (line: string) => void
  /** How long a probe result is reused. */
  readonly probeTtlMs?: number
  readonly maxAudioBytes?: number
  /** Transcription model sent to the endpoint; `whisper-1` is the compatible default. */
  readonly model?: string
}

export const DEFAULT_TRANSCRIPTION_MODEL = 'whisper-1'
export const DEFAULT_TRANSCRIPTION_MAX_BYTES = 512 * 1024
const DEFAULT_PROBE_TTL_MS = 10 * 60_000
const DEFAULT_TIMEOUT_MS = 30_000

const REASONS: Readonly<Record<TranscriptionCapability, string>> = {
  ready: 'Voice input is ready.',
  no_endpoint: 'Add your model endpoint in Settings to use voice input.',
  no_key: 'Add your API key in Settings to use voice input.',
  unauthorized: 'The transcription endpoint rejected the saved key.',
  unsupported: 'The configured endpoint does not offer transcription.',
  unreachable: 'The transcription endpoint could not be reached.',
}

/** Append the OpenAI-compatible transcription path unless it is already there. */
export function transcriptionEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  return /\/audio\/transcriptions$/i.test(base) ? base : `${base}/audio/transcriptions`
}

/** 150 ms of silence, used only to ask the endpoint whether it accepts audio. */
export function silentWavProbe(sampleRate = 16_000, samples = 2_400): Uint8Array {
  const dataLength = samples * 2
  const buffer = new Uint8Array(44 + dataLength)
  const view = new DataView(buffer.buffer)
  const ascii = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) buffer[offset + index] = text.charCodeAt(index)
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + dataLength, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, dataLength, true)
  return buffer
}

/** The exact text a user sees; never includes a provider body or a URL. */
function providerFailure(status: number): LocalServerError {
  if (status === 401 || status === 403) {
    return new LocalServerError(502, 'transcription_unauthorized', REASONS.unauthorized)
  }
  if (status === 404 || status === 405 || status === 501) {
    return conflict('transcription_unsupported', REASONS.unsupported)
  }
  if (status === 413) {
    return new LocalServerError(413, 'audio_too_large', 'That recording is too large to transcribe.')
  }
  if (status === 429) {
    return new LocalServerError(
      429,
      'transcription_rate_limited',
      'The transcription endpoint is busy. Try again in a moment.',
    )
  }
  return new LocalServerError(502, 'transcription_failed', 'The recording could not be transcribed.')
}

function unreachable(): LocalServerError {
  return new LocalServerError(502, 'transcription_unreachable', REASONS.unreachable)
}

export class TranscriptionService {
  private readonly options: TranscriptionServiceOptions
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly probeTtlMs: number
  private readonly maxAudioBytes: number
  private readonly model: string
  private probe: { readonly capability: TranscriptionCapability; readonly checkedAt: number } | null = null

  constructor(options: TranscriptionServiceOptions) {
    this.options = options
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.now = options.now ?? (() => Date.now())
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.probeTtlMs = options.probeTtlMs ?? DEFAULT_PROBE_TTL_MS
    this.maxAudioBytes = options.maxAudioBytes ?? DEFAULT_TRANSCRIPTION_MAX_BYTES
    this.model = options.model ?? DEFAULT_TRANSCRIPTION_MODEL
  }

  /** Read on every call: the person can change the endpoint or key at any time. */
  private current(): { endpoint: string | null; provider: string; model: ModelRef | null } {
    const saved = this.options.settings.readAll()
    return {
      endpoint: saved.modelEndpoint,
      provider: saved.model?.provider ?? OPENAI_COMPATIBLE_PROVIDER_ID,
      model: saved.model,
    }
  }

  /** True when a saved key exists; the value is never returned. */
  private async apiKey(provider: string): Promise<string | null> {
    const value = await this.options.secrets.get(SECRET_KEYS.modelApiKey(provider))
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
  }

  private statusFor(
    capability: TranscriptionCapability,
    checkedAt: number | null,
    provider: string,
  ): TranscriptionStatus {
    return {
      featureEnabled: true,
      supported: capability === 'ready',
      capability,
      provider,
      model: this.model,
      checkedAt,
      reason: REASONS[capability],
    }
  }

  private async send(
    input: TranscriptionInput,
    endpoint: string,
    apiKey: string,
  ): Promise<Response> {
    const form = new FormData()
    form.set('file', new Blob([input.bytes], { type: input.mimeType }), 'speech.webm')
    form.set('model', this.model)
    form.set('response_format', 'json')
    if (input.language !== undefined && input.language !== '') form.set('language', input.language)
    try {
      return await this.fetchImpl(transcriptionEndpoint(endpoint), {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch {
      throw unreachable()
    }
  }

  /**
   * Ask the configured endpoint whether it accepts audio. A 200 answer is the
   * only proof; every other outcome is reported without quoting the provider.
   */
  private async check(): Promise<{ capability: TranscriptionCapability; checkedAt: number }> {
    const current = this.current()
    if (current.endpoint === null || current.endpoint.trim() === '') {
      return { capability: 'no_endpoint', checkedAt: this.now() }
    }
    const apiKey = await this.apiKey(current.provider)
    if (apiKey === null) return { capability: 'no_key', checkedAt: this.now() }
    let response: Response
    try {
      response = await this.send({ bytes: silentWavProbe(), mimeType: 'audio/wav' }, current.endpoint, apiKey)
    } catch {
      // A refused connection, a timeout or a bad URL: the UI must not offer a
      // microphone it cannot use, and no provider detail belongs in the answer.
      return { capability: 'unreachable', checkedAt: this.now() }
    }
    const checkedAt = this.now()
    if (response.ok) return { capability: 'ready', checkedAt }
    if (response.status === 401 || response.status === 403) return { capability: 'unauthorized', checkedAt }
    if (response.status === 404 || response.status === 405 || response.status === 501 || response.status === 400) {
      return { capability: 'unsupported', checkedAt }
    }
    return { capability: 'unreachable', checkedAt }
  }

  /** Cached capability, refreshed on request or when the cache has aged out. */
  async status(options: { readonly fresh?: boolean } = {}): Promise<TranscriptionStatus> {
    const now = this.now()
    if (options.fresh !== true && this.probe !== null && now - this.probe.checkedAt < this.probeTtlMs) {
      return this.statusFor(this.probe.capability, this.probe.checkedAt, this.current().provider)
    }
    const result = await this.check()
    this.probe = result
    if (result.capability !== 'ready') {
      this.options.logger?.(`transcription unavailable: ${result.capability}`)
    }
    return this.statusFor(result.capability, result.checkedAt, this.current().provider)
  }

  /** Drop the cached probe, e.g. after the endpoint or the key changes. */
  reset(): void {
    this.probe = null
  }

  async transcribe(input: TranscriptionInput): Promise<TranscriptionResult> {
    const current = this.current()
    if (current.endpoint === null || current.endpoint.trim() === '') {
      throw conflict('transcription_not_configured', REASONS.no_endpoint)
    }
    if (input.bytes.length === 0) throw badRequest('invalid_audio', 'That recording is empty.')
    if (input.bytes.length > this.maxAudioBytes) {
      throw new LocalServerError(413, 'audio_too_large', 'That recording is too large to transcribe.')
    }
    const mimeType = input.mimeType.trim().toLowerCase()
    if (!mimeType.startsWith('audio/')) throw badRequest('invalid_audio', 'That recording is not audio.')
    const apiKey = await this.apiKey(current.provider)
    if (apiKey === null) throw conflict('transcription_key_missing', REASONS.no_key)

    const response = await this.send(input, current.endpoint, apiKey)
    if (!response.ok) {
      this.probe = null
      throw providerFailure(response.status)
    }
    const text = await this.readText(response)
    // A successful call also proves support, so the next status read is cheap.
    this.probe = { capability: 'ready', checkedAt: this.now() }
    return {
      text,
      segments: [],
      ...(input.language === undefined || input.language === '' ? {} : { language: input.language }),
      durationMs: 0,
      model: this.model,
      at: this.now(),
    }
  }

  /** `{text}` for JSON answers, otherwise the plain body; never the raw error. */
  private async readText(response: Response): Promise<string> {
    let body: string
    try {
      body = await response.text()
    } catch {
      throw providerFailure(response.status)
    }
    const trimmed = body.trim()
    if (trimmed === '') return ''
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as { text?: unknown }
        if (typeof parsed.text === 'string') return parsed.text.trim()
      } catch {
        // Fall through: some servers answer with plain text and a JSON type.
      }
    }
    return trimmed
  }
}
