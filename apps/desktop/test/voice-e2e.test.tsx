import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { LocalApiClient, type FetchLike } from '../src/bridge/http'
import { HttpTranscriptionPort } from '../src/bridge/transcribe'
import type { VoiceInput } from '../src/renderer/data/transcription'
import { makeDeps, renderWorkspace, NOW } from './helpers'

/**
 * End-to-end voice input (D15) without a microphone.
 *
 * The real chain, not doubles: the composer's capture stub hands over bytes,
 * the real `HttpTranscriptionPort` posts them to a real loopback server through
 * the real `LocalApiClient`, that server calls a fake OpenAI-compatible endpoint
 * over HTTP, and the answer travels back into the composer as a draft.
 *
 * The server runs in a child Bun process because the durable runtime imports
 * `bun:sqlite` at module load; jsdom/Node cannot load it in-process. The test
 * still owns the endpoint, so every hop is real HTTP on 127.0.0.1.
 */

const KEY = 'sk-voice-e2e-secret-0123456789'
const TRANSCRIPT = 'summarise the build log'
const AUDIO_MARKER = 'H1BOT-E2E-AUDIO-MARKER'
const AUDIO = new TextEncoder().encode(AUDIO_MARKER)

interface ProviderCall {
  readonly authorization: string | undefined
  readonly body: Buffer
}

let provider: Server | null = null
const providerCalls: ProviderCall[] = []
let child: ChildProcessWithoutNullStreams | null = null
let serverInfo: { readonly url: string; readonly token: string } | null = null
const serverLogs: string[] = []
const serverDiagnostics: string[] = []

/** A stand-in for `POST <endpoint>/audio/transcriptions`, on a real port. */
async function startProvider(): Promise<string> {
  const http = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      providerCalls.push({
        authorization: request.headers.authorization,
        body: Buffer.concat(chunks),
      })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ text: TRANSCRIPT }))
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (address === null || typeof address === 'string') {
    throw new Error('the fake provider did not report a port')
  }
  provider = http
  return `http://127.0.0.1:${address.port}/v1`
}

/** Prefer the Bun that runs this suite; fall back to the one on PATH. */
function bunBinary(): string {
  return path.basename(process.execPath).toLowerCase().startsWith('bun') ? process.execPath : 'bun'
}

/** Locate the fixture from the package directory Vitest runs in. */
function fixturePath(): string {
  const candidates = [
    path.resolve(process.cwd(), '../../packages/runtime-server/test/fixtures/voice-e2e-server.ts'),
    path.resolve(process.cwd(), 'packages/runtime-server/test/fixtures/voice-e2e-server.ts'),
  ]
  const found = candidates.find((candidate) => existsSync(candidate))
  if (found === undefined) throw new Error('the voice e2e fixture could not be located')
  return found
}

/** Start the fixture, then resolve once it prints the loopback URL and token. */
function startServer(providerUrl: string): Promise<{ url: string; token: string }> {
  const fixture = fixturePath()
  const workspace = path.resolve(fixture, '../../../..')
  const spawned = spawn(bunBinary(), [fixture], {
    cwd: workspace,
    env: { ...process.env, H1BOT_E2E_PROVIDER: providerUrl, H1BOT_E2E_KEY: KEY },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child = spawned

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('the loopback server did not start in time'))
    }, 60_000)
    const settle = (error: Error): void => {
      clearTimeout(timer)
      spawned.off('error', onError)
      spawned.off('exit', onExit)
      reject(error)
    }
    const onError = (error: Error): void => settle(error)
    const onExit = (code: number | null): void =>
      settle(new Error(`the loopback server exited early (code ${String(code)})`))
    spawned.on('error', onError)
    spawned.on('exit', onExit)

    spawned.stderr.setEncoding('utf8')
    spawned.stderr.on('data', (text: string) => {
      serverDiagnostics.push(...text.split(/\r?\n/).filter((line) => line !== ''))
    })

    spawned.stdout.setEncoding('utf8')
    let buffer = ''
    spawned.stdout.on('data', (text: string) => {
      buffer += text
      for (;;) {
        const index = buffer.indexOf('\n')
        if (index < 0) break
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line === '') continue
        let message: { ready?: unknown; url?: unknown; token?: unknown; log?: unknown; error?: unknown }
        try {
          message = JSON.parse(line) as typeof message
        } catch {
          serverDiagnostics.push(line)
          continue
        }
        if (message.ready === true && typeof message.url === 'string' && typeof message.token === 'string') {
          clearTimeout(timer)
          spawned.off('error', onError)
          spawned.off('exit', onExit)
          resolve({ url: message.url, token: message.token })
        } else if (typeof message.log === 'string') {
          serverLogs.push(message.log)
        } else if (typeof message.error === 'string') {
          settle(new Error(message.error))
        }
      }
    })
  })
}

describe('voice input end to end (D15)', () => {
  beforeAll(async () => {
    serverInfo = await startServer(await startProvider())
  }, 60_000)

  afterAll(async () => {
    if (child !== null) {
      const running = child
      running.stdin.on('error', () => undefined)
      try {
        running.stdin.write('close\n')
      } catch {
        // The fixture may already be gone; the kill below covers that.
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          running.kill()
          resolve()
        }, 5_000)
        running.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      child = null
    }
    if (provider !== null) {
      const endpoint = provider
      provider = null
      await new Promise<void>((resolve) => endpoint.close(() => resolve()))
    }
  }, 20_000)

  it('inserts the endpoint text as a draft, and keeps the key out of the renderer and the logs', async () => {
    const info = serverInfo
    if (info === null) throw new Error('the loopback server did not start')

    // Everything the renderer sends, captured at the bridge boundary.
    const rendererRequests: { readonly url: string; readonly init: RequestInit }[] = []
    const fetchImpl: FetchLike = async (url, init) => {
      rendererRequests.push({ url, init })
      return fetch(url, init)
    }
    const client = new LocalApiClient({ url: info.url, token: info.token }, { fetchImpl })
    const port = new HttpTranscriptionPort(client, { now: () => NOW })

    // The only injected piece: the device. The bytes are ours, the rest is real.
    const voice: VoiceInput = {
      transcription: port,
      availability: port,
      createCapture: () => ({
        start: async () => undefined,
        stop: async () => new Blob([AUDIO], { type: 'audio/webm' }),
        cancel: () => undefined,
      }),
    }

    const consoleSpies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]

    renderWorkspace(await makeDeps({ voice }))
    const thread = screen.getByRole('region', { name: 'Conversation with Build bot' })

    fireEvent.click(
      await within(thread).findByRole('button', { name: 'Record voice input' }, { timeout: 15_000 }),
    )
    fireEvent.click(await within(thread).findByRole('button', { name: 'Stop recording' }))

    const input = within(thread).getByRole('textbox', { name: 'Message Build bot' })
    await waitFor(() => expect(input).toHaveValue(TRANSCRIPT), { timeout: 15_000 })

    // A draft for review, not a sent message.
    expect(input).toHaveFocus()
    expect(within(thread).queryByText(TRANSCRIPT, { selector: '.msg__text' })).toBeNull()
    expect(within(thread).getByRole('button', { name: 'Send' })).toBeEnabled()

    // The server called the endpoint twice: a probe, then the recording.
    expect(providerCalls).toHaveLength(2)
    expect(providerCalls.some((call) => call.body.includes('RIFF'))).toBe(true)
    const transcription = providerCalls.find((call) => call.body.includes(AUDIO_MARKER))
    expect(transcription).toBeDefined()
    expect(transcription?.authorization).toBe(`Bearer ${KEY}`)
    for (const call of providerCalls) expect(call.authorization).toBe(`Bearer ${KEY}`)

    // The renderer only ever spoke to the loopback API, with the launch token.
    expect(rendererRequests.length).toBeGreaterThanOrEqual(2)
    for (const request of rendererRequests) {
      expect(request.url.startsWith(`${info.url}/api/`)).toBe(true)
      expect((request.init.headers as Record<string, string>).authorization).toBe(
        `Bearer ${info.token}`,
      )
    }
    const traffic = rendererRequests.map((request) =>
      JSON.stringify({
        url: request.url,
        method: request.init.method,
        headers: request.init.headers,
        body: request.init.body,
      }),
    )
    for (const line of traffic) expect(line).not.toContain(KEY)

    const posted = rendererRequests.find(
      (request) => request.url.endsWith('/api/transcription') && request.init.method === 'POST',
    )
    expect(posted).toBeDefined()
    const payload = JSON.parse(String(posted?.init.body)) as { audio: string; mimeType: string }
    expect(payload.mimeType).toBe('audio/webm')
    expect(Buffer.from(payload.audio, 'base64').toString('utf8')).toBe(AUDIO_MARKER)

    // No log line, on either side of the seam, carries the key.
    expect(serverLogs.some((line) => line.includes(KEY))).toBe(false)
    expect(serverDiagnostics.some((line) => line.includes(KEY))).toBe(false)
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(KEY)
    }
  }, 60_000)
})
