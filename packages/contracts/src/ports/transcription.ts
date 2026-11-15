/**
 * Transcription (D15): speech to text for voice input mixed into a composer or
 * a run. Audio is passed in memory and is never persisted by this port; the
 * result is text plus timed segments.
 */
export interface TranscriptionRequest {
  /** Raw audio bytes; the port does not accept a file path. */
  readonly audio: Uint8Array
  /** e.g. `audio/webm`, `audio/wav`, `audio/mp4`. */
  readonly mimeType: string
  /** BCP-47 hint, e.g. `en-US`. */
  readonly language?: string
  /** Known length, when the caller has it; used for the no-speech check. */
  readonly durationMs?: number
  /** Ask for speaker labels when the provider supports them. */
  readonly diarize?: boolean
}

export interface TranscriptSegment {
  readonly startMs: number
  readonly endMs: number
  readonly text: string
  readonly speaker?: string
}

export interface TranscriptionResult {
  readonly text: string
  readonly segments: readonly TranscriptSegment[]
  readonly language?: string
  readonly durationMs: number
  /** Provider model identifier, for diagnostics. */
  readonly model: string
  readonly at: number
}

/**
 * transcribe(audio) → text.
 *
 * An empty or unreadable clip returns a result with empty `text` rather than
 * inventing words. Provider failure is a `RetryableError`; a rejected format is
 * `FatalError`.
 */
export interface TranscriptionPort {
  transcribe(request: TranscriptionRequest): Promise<TranscriptionResult>
}
