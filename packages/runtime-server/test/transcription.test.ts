import { describe, expect, test } from 'bun:test'
import { SECRET_KEYS, type ModelRef } from '@h1bot/contracts'
import { InMemorySecretStore } from '@h1bot/safety'
import {
  DEFAULT_TRANSCRIPTION_MAX_BYTES,
  TranscriptionService,
  loadServerConfig,
  silentWavProbe,
  transcriptionEndpoint,
  type TranscriptionServiceOptions,
  type TranscriptionSettings,
} from '../src/index.js'
import { createTestServer } from './helpers.js'

const KEY = 'sk-test-transcription-key'
const BASE = 'https://models.example.com/v1'
const PROVIDER = 'deepseek'
const MODEL: ModelRef = { provider: PROVIDER, model: 'test-model' }

interface Call {
  readonly url: string
  readonly init: RequestInit
}

function recorder(answer: () => Response | Promise<Response>): {
  readonly calls: Call[]
  readonly fetch: typeof fetch
} {
  const calls: Call[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} })
    return answer()
  }) as unknown as typeof fetch
  return { calls, fetch: fetchImpl }
}

/** The Settings seam this service reads; a test supplies the saved endpoint. */
function settings(endpoint: string | null = BASE, model: ModelRef | null = MODEL): TranscriptionSettings {
  return { readAll: () => ({ modelEndpoint: endpoint, model }) }
}

async function service(
  overrides: Partial<TranscriptionServiceOptions> = {},
  fetchImpl?: typeof fetch,
): Promise<TranscriptionService> {
  const secrets = new InMemorySecretStore()
  await secrets.set(SECRET_KEYS.modelApiKey(PROVIDER), KEY)
  return new TranscriptionService({
    settings: settings(),
    secrets,
    model: 'whisper-1',
    now: () => 1_700_000_000_000,
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
    ...overrides,
  })
}

function json(text: unknown, status = 200): Response {
  return new Response(JSON.stringify(text), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('transcription endpoint resolution', () => {
  test('appends the OpenAI-compatible path once', () => {
    expect(transcriptionEndpoint('https://x.dev/v1')).toBe('https://x.dev/v1/audio/transcriptions')
    expect(transcriptionEndpoint('https://x.dev/v1/')).toBe('https://x.dev/v1/audio/transcriptions')
    expect(transcriptionEndpoint('https://x.dev/v1/audio/transcriptions')).toBe(
      'https://x.dev/v1/audio/transcriptions',
    )
  })

  test('the probe is a valid, tiny WAV', () => {
    const wav = silentWavProbe()
    expect(wav.length).toBeGreaterThan(44)
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe('RIFF')
    expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe('WAVE')
  })
})

describe('voice input is off unless the endpoint and the key are present', () => {
  test('a missing endpoint is reported without a network call', async () => {
    const { calls, fetch } = recorder(() => json({ text: '' }))
    const svc = await service({ settings: settings(null) }, fetch)
    const status = await svc.status()
    expect(status.supported).toBe(false)
    expect(status.capability).toBe('no_endpoint')
    expect(calls).toHaveLength(0)
    await expect(
      svc.transcribe({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/webm' }),
    ).rejects.toMatchObject({ code: 'transcription_not_configured' })
  })

  test('a missing key is reported before any probe', async () => {
    const { calls, fetch } = recorder(() => json({ text: '' }))
    const svc = new TranscriptionService({
      settings: settings(),
      secrets: new InMemorySecretStore(),
      model: 'whisper-1',
      fetchImpl: fetch,
    })
    const status = await svc.status()
    expect(status.capability).toBe('no_key')
    expect(calls).toHaveLength(0)
  })

  test('the settings are read on every call, so a change is picked up', async () => {
    let endpoint: string | null = null
    const svc = await service(
      { settings: { readAll: () => ({ modelEndpoint: endpoint, model: MODEL }) } },
      recorder(() => json({ text: '' })).fetch,
    )
    expect((await svc.status()).capability).toBe('no_endpoint')
    endpoint = BASE
    expect((await svc.status({ fresh: true })).capability).toBe('ready')
  })

  test('the probe proves support and never exposes the key', async () => {
    const { calls, fetch } = recorder(() => json({ text: '' }))
    const svc = await service({}, fetch)
    const status = await svc.status()

    expect(status.capability).toBe('ready')
    expect(status.supported).toBe(true)
    expect(status.provider).toBe(PROVIDER)
    expect(status.model).toBe('whisper-1')
    expect(JSON.stringify(status)).not.toContain(KEY)
    expect(JSON.stringify(status)).not.toContain(BASE)

    expect(calls).toHaveLength(1)
    const call = calls[0] as Call
    expect(call.url).toBe(`${BASE}/audio/transcriptions`)
    const headers = call.init.headers as Record<string, string>
    expect(headers.authorization).toBe(`Bearer ${KEY}`)
    const form = call.init.body as FormData
    expect(form).toBeInstanceOf(FormData)
    expect(form.get('model')).toBe('whisper-1')
    expect(form.get('response_format')).toBe('json')
    expect((form.get('file') as Blob).type).toBe('audio/wav')
  })

  test('400, 404, 405 and 501 mean the endpoint cannot transcribe', async () => {
    for (const status of [400, 404, 405, 501]) {
      const svc = await service({}, recorder(() => json({ error: 'nope' }, status)).fetch)
      const result = await svc.status()
      expect(result.capability).toBe('unsupported')
      expect(result.supported).toBe(false)
    }
  })

  test('a rejected key and an unreachable host stay distinct', async () => {
    const denied = await service({}, recorder(() => json({ error: 'denied' }, 401)).fetch)
    expect((await denied.status()).capability).toBe('unauthorized')

    const offline = await service(
      {},
      (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch,
    )
    expect((await offline.status()).capability).toBe('unreachable')
  })

  test('a probe result is cached until it goes stale or is reset', async () => {
    const { calls, fetch } = recorder(() => json({ text: '' }))
    const svc = await service({}, fetch)
    await svc.status()
    await svc.status()
    expect(calls).toHaveLength(1)
    await svc.status({ fresh: true })
    expect(calls).toHaveLength(2)
    svc.reset()
    await svc.status()
    expect(calls).toHaveLength(3)
  })

  test('the ten-minute cache expires, and fresh=1 bypasses it', async () => {
    const { calls, fetch } = recorder(() => json({ text: '' }))
    let clock = 1_700_000_000_000
    const svc = await service({ now: () => clock }, fetch)

    await svc.status()
    clock += 9 * 60_000
    await svc.status()
    expect(calls).toHaveLength(1)

    // A person changing Settings should not have to wait out the cache.
    await svc.status({ fresh: true })
    expect(calls).toHaveLength(2)

    clock += 11 * 60_000
    await svc.status()
    expect(calls).toHaveLength(3)
  })
})

describe('transcribe', () => {
  test('returns the provider text for review', async () => {
    const svc = await service({}, recorder(() => json({ text: '  make the tea  ' })).fetch)
    const result = await svc.transcribe({ bytes: new Uint8Array([1, 2]), mimeType: 'audio/webm' })
    expect(result.text).toBe('make the tea')
    expect(result.model).toBe('whisper-1')
  })

  test('accepts a plain-text provider answer', async () => {
    const svc = await service({}, recorder(() => new Response('hello there', { status: 200 })).fetch)
    expect((await svc.transcribe({ bytes: new Uint8Array([1]), mimeType: 'audio/webm' })).text).toBe(
      'hello there',
    )
  })

  test('passes the language when one is given', async () => {
    const { calls, fetch } = recorder(() => json({ text: 'hola' }))
    const svc = await service({}, fetch)
    await svc.transcribe({ bytes: new Uint8Array([1]), mimeType: 'audio/webm', language: 'es' })
    expect(((calls[0] as Call).init.body as FormData).get('language')).toBe('es')
  })

  test('maps provider failures to stable, key-free errors', async () => {
    const failure = async (status: number) => {
      const svc = await service({}, recorder(() => json({ debug: `echo ${KEY}` }, status)).fetch)
      return svc
        .transcribe({ bytes: new Uint8Array([1]), mimeType: 'audio/webm' })
        .catch((error: unknown) => error)
    }

    const denied = await failure(401)
    expect(denied).toMatchObject({ status: 502, code: 'transcription_unauthorized' })
    expect(String(denied.message)).not.toContain(KEY)

    const unsupported = await failure(404)
    expect(unsupported).toMatchObject({ status: 409, code: 'transcription_unsupported' })

    const busy = await failure(429)
    expect(busy).toMatchObject({ status: 429, code: 'transcription_rate_limited' })

    const broken = await failure(500)
    expect(broken).toMatchObject({ status: 502, code: 'transcription_failed' })
    expect(String(broken.message)).not.toContain(KEY)
    expect(String(broken.message)).not.toContain(BASE)
  })

  test('keeps wrong input away from the provider', async () => {
    const { calls, fetch } = recorder(() => json({ text: 'x' }))
    const svc = await service({}, fetch)

    await expect(
      svc.transcribe({ bytes: new Uint8Array(), mimeType: 'audio/webm' }),
    ).rejects.toMatchObject({ code: 'invalid_audio' })
    await expect(
      svc.transcribe({ bytes: new Uint8Array([1]), mimeType: 'text/plain' }),
    ).rejects.toMatchObject({ code: 'invalid_audio' })
    await expect(
      svc.transcribe({
        bytes: new Uint8Array(DEFAULT_TRANSCRIPTION_MAX_BYTES + 1),
        mimeType: 'audio/webm',
      }),
    ).rejects.toMatchObject({ status: 413, code: 'audio_too_large' })

    expect(calls).toHaveLength(0)
  })
})

describe('config', () => {
  test('voice input is off by default and reads its own variables', () => {
    expect(loadServerConfig({}).transcription).toBe(false)
    expect(loadServerConfig({ H1BOT_TRANSCRIPTION: '0' }).transcription).toBe(false)
    const on = loadServerConfig({
      H1BOT_TRANSCRIPTION: '1',
      H1BOT_TRANSCRIPTION_MODEL: 'gpt-4o-mini-transcribe',
      H1BOT_TRANSCRIPTION_TIMEOUT_MS: '5000',
    })
    expect(on.transcription).toBe(true)
    expect(on.transcriptionModel).toBe('gpt-4o-mini-transcribe')
    expect(on.transcriptionTimeoutMs).toBe(5_000)
    const defaults = loadServerConfig({ H1BOT_TRANSCRIPTION: '1' })
    expect(defaults.transcriptionModel).toBe('whisper-1')
    expect(defaults.transcriptionTimeoutMs).toBe(30_000)
  })
})

describe('local API routes (D15)', () => {
  test('the routes do not exist unless the feature is on', async () => {
    const server = await createTestServer()
    try {
      const status = await server.request('GET', '/api/transcription/status')
      expect(status.status).toBe(404)
      expect(await status.json()).toMatchObject({ error: { code: 'unknown_route' } })
      const transcribe = await server.request('POST', '/api/transcription', {
        audio: 'AAAA',
        mimeType: 'audio/webm',
      })
      expect(transcribe.status).toBe(404)
    } finally {
      await server.close()
    }
  })

  test('status and transcription go through the injected service', async () => {
    const svc = await service({}, recorder(() => json({ text: 'draft this' })).fetch)
    const server = await createTestServer({ transcription: svc })
    try {
      const status = await server.json<{ supported: boolean; capability: string }>(
        'GET',
        '/api/transcription/status',
      )
      expect(status).toMatchObject({ supported: true, capability: 'ready' })
      expect(JSON.stringify(status)).not.toContain(KEY)

      const result = await server.json<{ text: string }>('POST', '/api/transcription', {
        audio: Buffer.from('fake-audio').toString('base64'),
        mimeType: 'audio/webm',
      })
      expect(result.text).toBe('draft this')

      const bad = await server.request('POST', '/api/transcription', {
        audio: 'not base64!',
        mimeType: 'audio/webm',
      })
      expect(bad.status).toBe(400)
      expect(await bad.json()).toMatchObject({ error: { code: 'invalid_audio' } })

      const noType = await server.request('POST', '/api/transcription', { audio: 'AAAA' })
      expect(noType.status).toBe(400)
      expect(await noType.json()).toMatchObject({ error: { code: 'invalid_audio' } })
    } finally {
      await server.close()
    }
  })

  test('a saved settings change drops a cached `unsupported` and re-probes', async () => {
    // The endpoint says no until the person fixes their Settings.
    let transcribable = false
    let providerCalls = 0
    const fetchImpl = (async () => {
      providerCalls += 1
      return transcribable ? json({ text: '' }) : json({ error: 'nope' }, 404)
    }) as unknown as typeof fetch
    const svc = await service({}, fetchImpl)
    const server = await createTestServer({ transcription: svc })
    try {
      const unsupported = await server.json<{ capability: string }>(
        'GET',
        '/api/transcription/status',
      )
      expect(unsupported.capability).toBe('unsupported')

      // Cached: the second read does not ask the endpoint again.
      const cached = await server.json<{ capability: string }>('GET', '/api/transcription/status')
      expect(cached.capability).toBe('unsupported')
      expect(providerCalls).toBe(1)

      transcribable = true
      const patched = await server.request('PATCH', '/api/settings', { modelEndpoint: BASE })
      expect(patched.status).toBe(200)

      const next = await server.json<{ capability: string }>('GET', '/api/transcription/status')
      expect(next.capability).toBe('ready')
      expect(providerCalls).toBe(2)
    } finally {
      await server.close()
    }
  })

  test('a settings change after `no_endpoint` reports the next real reason', async () => {
    const server = await createTestServer({
      configureModel: false,
      env: { H1BOT_TRANSCRIPTION: '1' },
    })
    try {
      const first = await server.json<{ capability: string }>('GET', '/api/transcription/status')
      expect(first.capability).toBe('no_endpoint')
      await server.request('PATCH', '/api/settings', {
        modelEndpoint: BASE,
        model: { provider: PROVIDER, model: 'test-model' },
      })
      const next = await server.json<{ capability: string }>(
        'GET',
        '/api/transcription/status',
        undefined,
      )
      // No key is saved in this server, so the honest answer is `no_key` — the
      // point is that the cached `no_endpoint` did not survive the change.
      expect(next.capability).toBe('no_key')
    } finally {
      await server.close()
    }
  })
})
