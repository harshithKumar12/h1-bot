import { Pool } from 'pg'
import { createApi } from '../app.js'
import { createPaymentProvider } from '../adapters/payment/index.js'
import { PostgresFeedbackStore } from '../adapters/postgres/feedback-store.js'
import { PostgresStore } from '../adapters/postgres/pg-store.js'
import { loadConfig } from '../config.js'

/**
 * Control-plane HTTP entry point. Binds to a host/port from the environment and
 * never prints secrets (only the address and provider name).
 */
const databaseUrl = process.env.DATABASE_URL
if (databaseUrl === undefined || databaseUrl.trim() === '') {
  console.error('DATABASE_URL is required.')
  process.exit(1)
}

const config = loadConfig(process.env)
const pool = new Pool({ connectionString: databaseUrl })

/**
 * Set after `Bun.serve` returns; the callback only runs once a request arrives,
 * which is always after that. `x-forwarded-for` is only trusted as far as
 * `H1BOT_TRUSTED_PROXY_HOPS` says (see `src/http/client-ip.ts`), so a direct
 * caller cannot pick its own bucket.
 */
let requestIp: ((request: Request) => string | null) | null = null

const api = createApi({
  store: PostgresStore.fromPool(pool),
  payment: createPaymentProvider(config.payment),
  config,
  feedbackStore: new PostgresFeedbackStore(pool),
  peerAddress: (request) => requestIp?.(request) ?? null,
})

const port = Number.parseInt(process.env.PORT ?? '8787', 10)
const hostname = process.env.HOST ?? '127.0.0.1'
const listenPort = Number.isSafeInteger(port) && port > 0 ? port : 8787

const server = Bun.serve({
  hostname,
  port: listenPort,
  fetch: (request) => api.handle(request),
})

requestIp = (request) => server.requestIP(request)?.address ?? null

console.log(`[api] listening on ${server.hostname}:${server.port} (payments: ${config.payment.provider})`)
