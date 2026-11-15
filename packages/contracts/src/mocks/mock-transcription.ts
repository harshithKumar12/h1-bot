import { FatalError } from '../errors/errors.js'
import type {
  TranscriptSegment,
  TranscriptionPort,
  TranscriptionRequest,
  TranscriptionResult,
} from '../index.js'

export interface InMemoryTranscriptionOptions {
  readonly now?: () => number
  readonly text?: string
  readonly segments?: readonly TranscriptSegment[]
  readonly language?: string
  readonly model?: string
  readonly supportedMimeTypes?: readonly string[]
  /** Script a result per request; return undefined to use the defaults. */
  readonly onTranscribe?: (request: TranscriptionRequest) => TranscriptionResult | undefined
  /** Throw this instead of transcribing, for retry/failure tests. */
  readonly failWith?: Error
}

const DEFAULT_MIME_TYPES = ['audio/webm', 'audio/wav', 'audio/mp4', 'audio/ogg'] as const

/**
 * Contract mock (D15). Empty audio yields empty text, never invented words; an
 * unsupported format is fatal, and a scripted failure passes through unchanged.
 */
export class InMemoryTranscription implements TranscriptionPort {
  private readonly now: () => number
  private readonly text: string
  private readonly segments: readonly TranscriptSegment[]
  private readonly language: string | undefined
  private readonly model: string
  private readonly supportedMimeTypes: readonly string[]
  private readonly onTranscribe:
    | ((request: TranscriptionRequest) => TranscriptionResult | undefined)
    | undefined
  private readonly failWith: Error | undefined

  constructor(options: InMemoryTranscriptionOptions = {}) {
    this.now = options.now ?? Date.now
    this.text = options.text ?? ''
    this.segments = options.segments ?? []
    this.language = options.language
    this.model = options.model ?? 'mock-transcribe-1'
    this.supportedMimeTypes = options.supportedMimeTypes ?? DEFAULT_MIME_TYPES
    this.onTranscribe = options.onTranscribe
    this.failWith = options.failWith
  }

  async transcribe(request: TranscriptionRequest): Promise<TranscriptionResult> {
    if (this.failWith !== undefined) throw this.failWith
    if (!this.supportedMimeTypes.includes(request.mimeType)) {
      throw new FatalError(`unsupported audio format: ${request.mimeType}`, {
        code: 'unsupported_audio_format',
      })
    }

    const scripted = this.onTranscribe?.(request)
    if (scripted !== undefined) return scripted

    const empty = request.audio.byteLength === 0
    const segments = empty ? [] : [...this.segments]
    return {
      text: empty ? '' : this.text,
      segments,
      language: request.language ?? this.language,
      durationMs: request.durationMs ?? (segments.at(-1)?.endMs ?? 0),
      model: this.model,
      at: this.now(),
    }
  }
}
