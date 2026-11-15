import { randomUUID } from 'node:crypto'
import type { ApiConfig } from './config.js'
import { buildDownloadLinks } from './domain/downloads.js'
import { resolveClientIp } from './http/client-ip.js'
import { ApiError } from './http/errors.js'
import { RateLimiter } from './http/rate-limit.js'
import { json, noContent, readJsonBody, readTextBody } from './http/respond.js'
import { Router } from './http/router.js'
import type { PaymentProviderPort } from './ports/payment-provider.js'
import type { ApiStore } from './ports/store.js'
import { TokenService } from './security/tokens.js'
import { readProfile, updateProfile } from './services/account.js'
import { authenticate, authenticateAccount, login, logout, optionalAccount, signup } from './services/auth.js'
import { handleBillingWebhook } from './services/billing.js'
import { createCheckoutSession, createPortalSession } from './services/checkout.js'
import { listDevices, pairDevice, revokeDevice } from './services/device.js'
import { readEntitlement } from './services/entitlement.js'
import { createPairingCode } from './services/pairing.js'
import { mountFeedbackRoutes } from './feedback/routes.js'
import { MemoryFeedbackStore, type FeedbackStore } from './feedback/store.js'

/** Dependencies are injected so tests run without a socket or a database. */
export interface ApiDeps {
  readonly store: ApiStore
  readonly payment: PaymentProviderPort
  readonly config: ApiConfig
  /** Feedback/waitlist storage; defaults to an in-memory store for tests. */
  readonly feedbackStore?: FeedbackStore
  readonly now?: () => number
  readonly newId?: () => string
  /**
   * Caller address for per-IP rate limits. Defaults to `resolveClientIp`, which
   * trusts `X-Forwarded-For` only up to `config.trustedProxyHops`.
   */
  readonly clientIp?: (request: Request, peerAddress: string | null) => string | null
  /** Socket peer address; `bin/serve.ts` wires `Bun.serve`'s `requestIP` here. */
  readonly peerAddress?: (request: Request) => string | null
  /** Called for unexpected errors only; receives no request bodies or tokens. */
  readonly onError?: (error: unknown) => void
}

export interface Api {
  handle(request: Request): Promise<Response>
}

export function createApi(deps: ApiDeps): Api {
  const now = deps.now ?? Date.now
  const newId = deps.newId ?? randomUUID
  const peerAddress = deps.peerAddress ?? (() => null)
  const clientIp =
    deps.clientIp ??
    ((request: Request, peer: string | null) =>
      resolveClientIp({
        forwardedFor: request.headers.get('x-forwarded-for'),
        peerAddress: peer,
        trustedProxyHops: deps.config.trustedProxyHops,
      }))
  const tokens = new TokenService(deps.config.tokenSecret, now)
  const limiter = new RateLimiter(now)
  const authDeps = { store: deps.store, tokens, config: deps.config, now, newId }
  const accountDeps = { store: deps.store, now }
  const deviceDeps = { store: deps.store, config: deps.config, now, newId, limiter, tokens }
  const billingDeps = { store: deps.store, payment: deps.payment, now, newId }
  const checkoutDeps = { store: deps.store, payment: deps.payment }
  const feedbackStore = deps.feedbackStore ?? new MemoryFeedbackStore()

  const reportError =
    deps.onError ??
    ((error: unknown) => {
      const message = error instanceof Error ? error.message : 'unknown error'
      console.error(`[api] unexpected error: ${message}`)
    })

  const router = new Router()
    .add('POST', '/account/signup', async ({ request }) => {
      return json(201, await signup(authDeps, await readJsonBody(request)))
    })
    .add('POST', '/account/login', async ({ request }) => {
      return json(200, await login(authDeps, await readJsonBody(request)))
    })
    .add('GET', '/account', async ({ request }) => {
      const context = await authenticateAccount(authDeps, request.headers.get('authorization'))
      return json(200, await readProfile(accountDeps, context.accountId))
    })
    .add('PATCH', '/account', async ({ request }) => {
      const context = await authenticate(authDeps, request.headers.get('authorization'))
      return json(200, await updateProfile(accountDeps, context.accountId, await readJsonBody(request)))
    })
    .add('POST', '/logout', async ({ request }) => {
      const context = await authenticate(authDeps, request.headers.get('authorization'))
      await logout(authDeps, context)
      return noContent()
    })
    .add('GET', '/device', async ({ request }) => {
      const context = await authenticateAccount(authDeps, request.headers.get('authorization'))
      return json(200, await listDevices(deviceDeps, context))
    })
    .add('POST', '/devices/pairing-codes', async ({ request }) => {
      const context = await authenticate(authDeps, request.headers.get('authorization'))
      return json(201, await createPairingCode(deviceDeps, context))
    })
    .add('POST', '/device/pair', async ({ request }) => {
      // The app has no session yet: the single-use code is the proof. A bearer
      // is optional and, when present, must belong to the code's account.
      const context = await optionalAccount(authDeps, request.headers.get('authorization'))
      const peer = peerAddress(request)
      return json(
        200,
        await pairDevice(deviceDeps, context, await readJsonBody(request), clientIp(request, peer)),
      )
    })
    .add('DELETE', '/device/{deviceId}', async ({ request, params }) => {
      const context = await authenticate(authDeps, request.headers.get('authorization'))
      await revokeDevice(deviceDeps, context, params.deviceId ?? '')
      return noContent()
    })
    .add('GET', '/entitlement', async ({ request }) => {
      const context = await authenticateAccount(authDeps, request.headers.get('authorization'))
      return json(200, await readEntitlement(deps.store, context.accountId, now()))
    })
    .add('POST', '/billing/checkout-sessions', async ({ request }) => {
      const context = await authenticate(authDeps, request.headers.get('authorization'))
      return json(201, await createCheckoutSession(checkoutDeps, context.accountId, await readJsonBody(request)))
    })
    .add('POST', '/billing/portal-sessions', async ({ request }) => {
      const context = await authenticate(authDeps, request.headers.get('authorization'))
      return json(201, await createPortalSession(checkoutDeps, context.accountId))
    })
    .add('POST', '/billing-webhook', async ({ request }) => {
      const rawBody = await readTextBody(request, 256 * 1024)
      const result = await handleBillingWebhook(billingDeps, {
        rawBody,
        signature: request.headers.get('x-signature'),
        headers: Object.fromEntries(request.headers.entries()),
      })
      return json(200, result)
    })
    .add('GET', '/downloads', async () => {
      return json(200, buildDownloadLinks(deps.config.downloads, now()))
    })

  mountFeedbackRoutes(router, {
    enabled: deps.config.feedback.enabled,
    store: feedbackStore,
    adminToken: deps.config.feedback.adminToken,
    now,
    newId,
    limiter,
    clientIp: (request) => clientIp(request, peerAddress(request)),
  })

  return {
    async handle(request: Request): Promise<Response> {
      const url = new URL(request.url)
      const method = request.method.toUpperCase()

      try {
        const match = router.match(method, url.pathname)
        if ('allowed' in match) {
          if (match.allowed.length > 0) {
            return json(
              405,
              { code: 'method_not_allowed', message: `Use ${match.allowed.join(' or ')} for this path.` },
              { allow: match.allowed.join(', ') },
            )
          }
          return json(404, { code: 'not_found', message: 'No such endpoint.' })
        }
        return await match.handler({ request, url, params: match.params })
      } catch (error) {
        if (error instanceof ApiError) {
          return json(error.status, { code: error.code, message: error.message }, { ...error.headers })
        }
        reportError(error)
        return json(500, { code: 'internal_error', message: 'Something went wrong.' })
      }
    },
  }
}
