import type {
  TranscriptionPort,
  TranscriptionRequest,
  TranscriptionResult,
} from '@h1bot/contracts'

/**
 * Push-to-talk transport (D15).
 *
 * The renderer only ever sees two seams: the frozen `TranscriptionPort` from
 * `@h1bot/contracts` (which talks to the local server, never to a provider) and
 * a capture factory that owns the microphone. Audio and the API key never meet
 * in the UI: the port sends bytes to the loopback server, which holds the key.
 *
 * Feature-flagged: `voice` is absent from `DesktopDeps` unless the build sets
 * `VITE_H1BOT_TRANSCRIPTION`, so the composer renders exactly as before.
 */

export type { TranscriptionPort, TranscriptionRequest, TranscriptionResult }

/**
 * Why the capability check lives here and not in the contract: the contract
 * port is deliberately stateless ("audio in, text out"). Whether a *particular
 * install* can transcribe is a local fact — an endpoint, a saved key and a
 * provider that accepts audio — so it is checked against the local server.
 */
export type TranscriptionCapability =
  | 'ready'
  | 'no_endpoint'
  | 'no_key'
  | 'unauthorized'
  | 'unsupported'
  | 'unreachable'

export interface TranscriptionStatus {
  readonly supported: boolean
  readonly capability: TranscriptionCapability
  readonly model: string
  readonly reason: string
}

export interface TranscriptionAvailability {
  /** Checks the configured endpoint; the answer gates the microphone button. */
  status(options?: { readonly fresh?: boolean }): Promise<TranscriptionStatus>
}

/** One microphone session. Tests inject a fake instead of touching the device. */
export interface VoiceCapture {
  start(): Promise<void>
  stop(): Promise<Blob>
  cancel(): void
}

export type VoiceCaptureErrorCode =
  | 'permission_denied'
  | 'no_microphone'
  | 'microphone_busy'
  | 'unsupported'
  | 'failed'

export class VoiceCaptureError extends Error {
  readonly code: VoiceCaptureErrorCode

  constructor(code: VoiceCaptureErrorCode, message: string) {
    super(message)
    this.name = 'VoiceCaptureError'
    this.code = code
  }
}

/** Everything the composer needs; absent unless the feature flag is on. */
export interface VoiceInput {
  readonly transcription: TranscriptionPort
  readonly availability: TranscriptionAvailability
  readonly createCapture: () => VoiceCapture
}

/** A message a person can act on; no device names, IDs or stack text. */
export function voiceCaptureMessage(error: unknown): string {
  if (error instanceof VoiceCaptureError) {
    switch (error.code) {
      case 'permission_denied':
        return 'Microphone access was denied. Allow it in your system settings to use voice input.'
      case 'no_microphone':
        return 'No microphone was found on this computer.'
      case 'microphone_busy':
        return 'The microphone is being used by another app.'
      case 'unsupported':
        return 'This build cannot record audio.'
      default:
        return 'The microphone could not be started.'
    }
  }
  return 'The microphone could not be started.'
}
