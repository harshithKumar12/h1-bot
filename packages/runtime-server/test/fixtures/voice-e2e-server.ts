import { createInterface } from 'node:readline'
import { SECRET_KEYS } from '@h1bot/contracts'
import { OPENAI_COMPATIBLE_PROVIDER_ID } from '@h1bot/harness-adapter'
import { InMemorySecretStore } from '@h1bot/safety'
import { createTestServer } from '../helpers.js'

/**
 * A real local server on a real loopback port, for the desktop end-to-end voice
 * test (D15). The test process owns the fake OpenAI-compatible endpoint; this
 * process owns the loopback API and its `TranscriptionService`, exactly as the
 * packaged app would. It has to run under Bun because the durable runtime loads
 * `bun:sqlite` at import time, which is why it is a child process rather than an
 * in-process helper.
 *
 * Protocol, one JSON object per line:
 * - stdout `{ ready: true, url, token }` once the API is listening;
 * - stdout `{ log: string }` for every line the server itself logs;
 * - stdin `close` asks for a graceful shutdown (removes the temp data dir).
 */

function emit(value: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}

const provider = process.env.H1BOT_E2E_PROVIDER
const key = process.env.H1BOT_E2E_KEY
if (provider === undefined || key === undefined) {
  emit({ error: 'H1BOT_E2E_PROVIDER and H1BOT_E2E_KEY are required' })
  process.exit(2)
}

// The key is saved before boot so the server's redactor registers it: if any
// code path ever logged it, the log line would carry the redaction marker.
const secrets = new InMemorySecretStore()
await secrets.set(SECRET_KEYS.modelApiKey(OPENAI_COMPATIBLE_PROVIDER_ID), key)

// An injected logger (not a no-op) so the desktop test can inspect every line.
const server = await createTestServer({
  configureModel: false,
  secrets,
  env: { H1BOT_TRANSCRIPTION: '1' },
  logger: (line) => emit({ log: line }),
})

try {
  const patched = await server.request('PATCH', '/api/settings', {
    modelEndpoint: provider,
    model: { provider: OPENAI_COMPATIBLE_PROVIDER_ID, model: 'whisper-1' },
  })
  if (!patched.ok) {
    emit({ error: `settings patch failed with HTTP ${patched.status}` })
    process.exit(1)
  }

  emit({ ready: true, url: server.url, token: server.token })

  const input = createInterface({ input: process.stdin })
  for await (const line of input) {
    if (line.trim() === 'close') break
  }
  input.close()
} finally {
  await server.close()
}
