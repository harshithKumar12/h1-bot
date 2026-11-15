import { describe, expect, it, vi } from 'vitest'
import { createMediaRecorderCapture } from '../src/renderer/lib/voice'
import { VoiceCaptureError } from '../src/renderer/data/transcription'
import { LocalApiClient, LocalApiError } from '../src/bridge/http'
import { HttpTranscriptionPort, toBase64 } from '../src/bridge/transcribe'

interface Call {
  readonly url: string
  readonly init: RequestInit
}

function clientWith(answer: (call: Call) => Response | Promise<Response>): {
  readonly client: LocalApiClient
  readonly calls: Call[]
} {
  const calls: Call[] = []
  const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
    const call = { url, init }
    calls.push(call)
    return answer(call)
  }
  return {
    calls,
    client: new LocalApiClient(
      { url: 'http://127.0.0.1:45000', token: 'launch-token-0123456789' },
      { fetchImpl },
    ),
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('transcription bridge (D15)', () => {
  it('reads the capability from the local server', async () => {
    const { client, calls } = clientWith(() =>
      json({ supported: true, capability: 'ready', model: 'whisper-1', reason: 'Voice input is ready.' }),
    )
    const port = new HttpTranscriptionPort(client)
    const status = await port.status()

    expect(status).toMatchObject({ supported: true, capability: 'ready', model: 'whisper-1' })
    expect((calls[0] as Call).url).toBe('http://127.0.0.1:45000/api/transcription/status')
    expect(((calls[0] as Call).init.headers as Record<string, string>).authorization).toBe(
      'Bearer launch-token-0123456789',
    )
  })

  it('never trusts an unknown capability', async () => {
    const { client } = clientWith(() => json({ supported: 'yes', capability: 'wat' }))
    const status = await new HttpTranscriptionPort(client).status()
    expect(status.supported).toBe(false)
    expect(status.capability).toBe('unreachable')
    expect(status.reason).not.toBe('')
  })

  it('asks for a fresh probe when requested', async () => {
    const { client, calls } = clientWith(() => json({ supported: true, capability: 'ready' }))
    await new HttpTranscriptionPort(client).status({ fresh: true })
    expect((calls[0] as Call).url).toContain('/api/transcription/status?fresh=1')
  })

  it('posts base64 audio and returns the text with its segments', async () => {
    const { client, calls } = clientWith(() =>
      json({
        text: '  add the test  ',
        segments: [{ startMs: 0, endMs: 900, text: 'add the test', speaker: 'A' }],
        durationMs: 900,
        model: 'whisper-1',
        at: 1_700_000_000_000,
      }),
    )
    const result = await new HttpTranscriptionPort(client).transcribe({
      audio: new Uint8Array([104, 105]),
      mimeType: 'audio/webm',
    })

    expect(result.text).toBe('  add the test  ')
    expect(result.segments).toEqual([{ startMs: 0, endMs: 900, text: 'add the test', speaker: 'A' }])
    expect(result.durationMs).toBe(900)
    const body = JSON.parse(String((calls[0] as Call).init.body)) as { audio: string; mimeType: string }
    expect(body.audio).toBe('aGk=')
    expect(body.mimeType).toBe('audio/webm')
  })

  it('drops malformed segments instead of passing them to the UI', async () => {
    const { client } = clientWith(() =>
      json({ text: 'x', segments: [{ startMs: 'no', text: 1 }, { startMs: 0, endMs: 5, text: 'ok' }] }),
    )
    const result = await new HttpTranscriptionPort(client).transcribe({
      audio: new Uint8Array([1]),
      mimeType: 'audio/webm',
    })
    expect(result.segments).toEqual([{ startMs: 0, endMs: 5, text: 'ok' }])
  })

  it('surfaces the server error code for the composer', async () => {
    const { client } = clientWith(() =>
      json({ error: { code: 'transcription_unsupported', message: 'No transcription here.' } }, 409),
    )
    await expect(
      new HttpTranscriptionPort(client).transcribe({
        audio: new Uint8Array([1]),
        mimeType: 'audio/webm',
      }),
    ).rejects.toBeInstanceOf(LocalApiError)
  })

  it('base64-encodes audio larger than one chunk', () => {
    const bytes = new Uint8Array(0x8000 * 2 + 5).fill(7)
    const encoded = toBase64(bytes)
    expect(encoded).toBe(Buffer.from(bytes).toString('base64'))
  })
})

interface FakeTrack {
  readonly stop: ReturnType<typeof vi.fn>
}

function fakeStream(): { stream: MediaStream; tracks: FakeTrack[] } {
  const tracks: FakeTrack[] = [{ stop: vi.fn() }, { stop: vi.fn() }]
  return { tracks, stream: { getTracks: () => tracks } as unknown as MediaStream }
}

class FakeRecorder {
  static instances: FakeRecorder[] = []
  static isTypeSupported = (): boolean => false
  mimeType = 'audio/webm'
  state: 'inactive' | 'recording' = 'inactive'
  private readonly handlers = new Map<string, Array<(event: unknown) => void>>()

  constructor(_stream: MediaStream, _options?: MediaRecorderOptions) {
    FakeRecorder.instances.push(this)
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.handlers.get(type) ?? []
    list.push(handler)
    this.handlers.set(type, list)
  }

  private emit(type: string, event: unknown): void {
    for (const handler of this.handlers.get(type) ?? []) handler(event)
  }

  start(): void {
    this.state = 'recording'
    this.emit('dataavailable', { data: new Blob(['recorded'], { type: 'audio/webm' }) })
  }

  stop(): void {
    this.state = 'inactive'
    this.emit('stop', new Event('stop'))
  }
}

describe('microphone capture (D15)', () => {
  it('records and returns the audio, releasing the microphone', async () => {
    FakeRecorder.instances = []
    const { stream, tracks } = fakeStream()
    const getUserMedia = vi.fn(async () => stream)
    const capture = createMediaRecorderCapture({
      mediaDevices: { getUserMedia: getUserMedia as unknown as MediaDevices['getUserMedia'] },
      recorder: FakeRecorder as unknown as typeof MediaRecorder,
    })

    await capture.start()
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    const blob = await capture.stop()

    expect(blob.type).toBe('audio/webm')
    expect(await blob.text()).toBe('recorded')
    for (const track of tracks) expect(track.stop).toHaveBeenCalled()
  })

  it('maps a denied permission to a code the composer can explain', async () => {
    const denied = new Error('denied')
    denied.name = 'NotAllowedError'
    const capture = createMediaRecorderCapture({
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          throw denied
        }) as unknown as MediaDevices['getUserMedia'],
      },
      recorder: FakeRecorder as unknown as typeof MediaRecorder,
    })

    const error = await capture.start().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(VoiceCaptureError)
    expect(error).toMatchObject({ code: 'permission_denied' })
  })

  it('maps a missing device and a busy device', async () => {
    const missing = new Error('none')
    missing.name = 'NotFoundError'
    const busy = new Error('busy')
    busy.name = 'NotReadableError'

    for (const [error, code] of [
      [missing, 'no_microphone'],
      [busy, 'microphone_busy'],
    ] as const) {
      const capture = createMediaRecorderCapture({
        mediaDevices: {
          getUserMedia: vi.fn(async () => {
            throw error
          }) as unknown as MediaDevices['getUserMedia'],
        },
        recorder: FakeRecorder as unknown as typeof MediaRecorder,
      })
      expect(await capture.start().catch((reason: unknown) => reason)).toMatchObject({ code })
    }
  })

  it('says so when the window has no audio capture at all', async () => {
    const capture = createMediaRecorderCapture({})
    expect(await capture.start().catch((reason: unknown) => reason)).toMatchObject({
      code: 'unsupported',
    })
  })

  it('cancel releases the microphone without resolving audio', async () => {
    FakeRecorder.instances = []
    const { stream, tracks } = fakeStream()
    const capture = createMediaRecorderCapture({
      mediaDevices: {
        getUserMedia: vi.fn(async () => stream) as unknown as MediaDevices['getUserMedia'],
      },
      recorder: FakeRecorder as unknown as typeof MediaRecorder,
    })

    await capture.start()
    capture.cancel()
    for (const track of tracks) expect(track.stop).toHaveBeenCalled()
    await expect(capture.stop()).rejects.toMatchObject({ code: 'failed' })
  })
})
