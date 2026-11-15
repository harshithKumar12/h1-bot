import type {
  TranscriptSegment,
  TranscriptionRequest,
  TranscriptionResult,
} from '@h1bot/contracts'
import type {
  TranscriptionAvailability,
  TranscriptionCapability,
  TranscriptionPort,
  TranscriptionStatus,
} from '../renderer/data/transcription.js'
import type { LocalApiClient } from './http.js'

/**
 * Transcription transport (D15).
 *
 * The key and the endpoint belong to the local server (both come from the same
 * Settings the model calls use). The renderer sends base64 audio over the
 * loopback API with the launch token and receives text back; nothing else about
 * the provider is visible here.
 */

interface StatusView {
  readonly supported?: unknown
  readonly capability?: unknown
  readonly model?: unknown
  readonly reason?: unknown
}

interface TranscriptView {
  readonly text?: unknown
  readonly segments?: unknown
  readonly language?: unknown
  readonly durationMs?: unknown
  readonly model?: unknown
  readonly at?: unknown
}

const CAPABILITIES: readonly TranscriptionCapability[] = [
  'ready',
  'no_endpoint',
  'no_key',
  'unauthorized',
  'unsupported',
  'unreachable',
]

function capabilityOf(value: unknown): TranscriptionCapability {
  return CAPABILITIES.includes(value as TranscriptionCapability)
    ? (value as TranscriptionCapability)
    : 'unreachable'
}

/** Base64 in chunks, so a long recording cannot blow the argument limit. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

/** Timed segments are optional in practice; anything malformed is dropped. */
function segmentsOf(value: unknown): TranscriptSegment[] {
  if (!Array.isArray(value)) return []
  const segments: TranscriptSegment[] = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const { startMs, endMs, text, speaker } = row
    if (typeof startMs !== 'number' || typeof endMs !== 'number' || typeof text !== 'string') continue
    segments.push({
      startMs,
      endMs,
      text,
      ...(typeof speaker === 'string' ? { speaker } : {}),
    })
  }
  return segments
}

export class HttpTranscriptionPort implements TranscriptionPort, TranscriptionAvailability {
  private readonly client: LocalApiClient
  private readonly now: () => number

  constructor(client: LocalApiClient, options: { readonly now?: () => number } = {}) {
    this.client = client
    this.now = options.now ?? (() => Date.now())
  }

  async status(options: { readonly fresh?: boolean } = {}): Promise<TranscriptionStatus> {
    const query = options.fresh === true ? '?fresh=1' : ''
    const view = await this.client.get<StatusView>(`/api/transcription/status${query}`)
    return {
      supported: view.supported === true,
      capability: capabilityOf(view.capability),
      model: typeof view.model === 'string' ? view.model : '',
      reason: typeof view.reason === 'string' ? view.reason : 'Voice input is not available.',
    }
  }

  async transcribe(request: TranscriptionRequest): Promise<TranscriptionResult> {
    const view = await this.client.post<TranscriptView>('/api/transcription', {
      audio: toBase64(request.audio),
      mimeType: request.mimeType,
      ...(request.language === undefined ? {} : { language: request.language }),
    })
    return {
      text: typeof view.text === 'string' ? view.text : '',
      segments: segmentsOf(view.segments),
      ...(typeof view.language === 'string' ? { language: view.language } : {}),
      durationMs:
        typeof view.durationMs === 'number' ? view.durationMs : (request.durationMs ?? 0),
      model: typeof view.model === 'string' ? view.model : '',
      at: typeof view.at === 'number' ? view.at : this.now(),
    }
  }
}
