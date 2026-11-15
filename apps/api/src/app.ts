import { randomUUID } from 'node:crypto'
import type { ApiConfig } from './config.js'
import { createEmailProvider } from './adapters/email/index.js'
import { buildDownloadLinks } from './domain/downloads.js'
import { resolveClientIp } from './http/client-ip.js'
import { ApiError } from './http/errors.js'
import { RateLimiter } from './http/rate-limit.js'
import { json, noContent, readJsonBody, readTextBody } from './http/respond.js'
import { Router } from './http/router.js'
import type { EmailProviderPort } from './ports/email-provider.js'
import type { PaymentProviderPort } from './ports/payment-provider.js'
import type { ApiStore } from './ports/store.js'
import { DecisionSigner } from './security/approval-link.js'
import { TokenService } from './security/tokens.js'
import { readProfile, updateProfile } from './services/account.js'
import {
  createApprovalLink,
  decideApprovalLink,
  pollApprovalDecisions,
  readApprovalEmailSettings,
  readApprovalEmailSettingsForDevice,
  readApprovalLink,
  readDecisionContext,
  sendApprovalEmailTest,
  sendApprovalEmailTestFromDevice,
  updateApprovalEmailSettings,
  updateApprovalEmailSettingsForDevice,
} from './services/approval-links.js'
import { authenticate, authenticateAccount, authenticateDevice, login, logout, optionalAccount, signup } from './services/auth.js'
import { handleBillingWebhook } from './services/billing.js'
import { createCheckoutSession, createPortalSession } from './services/checkout.js'
import { listDevices, pairDevice, revokeDevice } from './services/device.js'
import { readEntitlement } from './services/entitlement.js'
import { createPairingCode } from './services/pairing.js'

/** Dependencies are injected so tests run without a socket or a database. */
export interface ApiDeps {
  readonly store: ApiStore
  readonly payment: PaymentProviderPort
  readonly config: ApiConfig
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
  /**
   * Email adapter for the approval-link relay. Tests inject the fake; a real
   * deployment lets `createEmailProvider` build the configured one.
   */
  readonly email?: EmailProviderPort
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

  const reportError =
    deps.onError ??
    ((error: unknown) => {
      const message = error instanceof Error ? error.message : 'unknown error'
      console.error(`[api] unexpected error: ${message}`)
    })

  // The relay is off by default. When off, none of its routes exist, so a
  // deployment that has not opted in keeps exactly the behaviour it had.
  const approvalDeps = deps.config.approvalLinks.enabled
    ? {
        store: deps.store,
        config: deps.config,
        now,
        newId,
        limiter,
        email: deps.email ?? createEmailProvider(deps.config.approvalLinks.email),
        signer: new DecisionSigner(deps.config.approvalLinks.signingKey),
      }
    : null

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

  if (approvalDeps !== null) {
    const relay = approvalDeps
    router
      .add('POST', '/approval-links', async ({ request }) => {
        // The desktop holds a device credential; the account comes from it.
        const context = await authenticateDevice(authDeps, request.headers.get('authorization'))
        const result = await createApprovalLink(relay, context, await readJsonBody(request))
        return json(result.status, result.link)
      })
      .add('GET', '/approval-links/{linkId}', async ({ request, url, params }) => {
        // A pure read. An inbox scanner that opens the link decides nothing.
        return json(
          200,
          await readApprovalLink(relay, params.linkId ?? '', url.searchParams.get('token') ?? ''),
        )
      })
      .add('GET', '/approval-links/{linkId}/decision-context', async ({ request, params }) => {
        const context = await authenticate(authDeps, request.headers.get('authorization'))
        return json(200, await readDecisionContext(relay, context, params.linkId ?? ''))
      })
      .add('POST', '/approval-links/{linkId}/decisions', async ({ request, url, params }) => {
        const context = await authenticate(authDeps, request.headers.get('authorization'))
        const decision = await decideApprovalLink(
          relay,
          context,
          params.linkId ?? '',
          url.searchParams.get('token') ?? '',
          await readJsonBody(request),
          request.headers.get('x-h1bot-csrf'),
        )
        return json(200, decision)
      })
      .add('GET', '/approval-decisions', async ({ request, url }) => {
        const context = await authenticateDevice(authDeps, request.headers.get('authorization'))
        const decisions = await pollApprovalDecisions(relay, context, url.searchParams.get('installId') ?? '')
        return json(200, { decisions })
      })
      .add('GET', '/approval-email/settings', async ({ request }) => {
        const context = await authenticate(authDeps, request.headers.get('authorization'))
        return json(200, await readApprovalEmailSettings(relay, context))
      })
      .add('PUT', '/approval-email/settings', async ({ request }) => {
        const context = await authenticate(authDeps, request.headers.get('authorization'))
        return json(
          200,
          await updateApprovalEmailSettings(
            relay,
            context,
            await readJsonBody(request),
            request.headers.get('x-h1bot-csrf'),
          ),
        )
      })
      .add('POST', '/approval-email/test', async ({ request }) => {
        const context = await authenticate(authDeps, request.headers.get('authorization'))
        return json(200, await sendApprovalEmailTest(relay, context, request.headers.get('x-h1bot-csrf')))
      })
      // The paired computer cannot hold a browser session or a CSRF token, so
      // the desktop uses these device-authenticated twins. Same service, same
      // rate limits and audit; only the CSRF step is inapplicable.
      .add('GET', '/approval-email', async ({ request }) => {
        const context = await authenticateDevice(authDeps, request.headers.get('authorization'))
        return json(200, await readApprovalEmailSettingsForDevice(relay, context))
      })
      .add('PUT', '/approval-email', async ({ request }) => {
        const context = await authenticateDevice(authDeps, request.headers.get('authorization'))
        return json(200, await updateApprovalEmailSettingsForDevice(relay, context, await readJsonBody(request)))
      })
      .add('POST', '/approval-email/test-send', async ({ request }) => {
        const context = await authenticateDevice(authDeps, request.headers.get('authorization'))
        return json(200, await sendApprovalEmailTestFromDevice(relay, context))
      })
  }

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
