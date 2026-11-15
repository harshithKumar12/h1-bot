import { createHmac, createPublicKey, randomUUID, timingSafeEqual, verify } from 'node:crypto'
import { SECRET_KEYS, type ApprovalOutcome, type ApprovalRequestRecord, type SecretsPort } from '@h1bot/contracts'
import { buildApprovalNotification } from '../../notifier/src/index.js'
import type { HarnessApprovalService } from './approval-service.js'
import { badRequest, conflict, LocalServerError, serviceUnavailable } from './errors.js'
import type { SettingsStore } from './settings.js'

/**
 * Desktop half of the approval-link relay (A1).
 *
 * The control plane carries a redacted summary to an email and carries a
 * decision back. It is never an approval authority: this module refuses a
 * decision unless the relay's Ed25519 signature verifies against a key pinned
 * in the app, the request id and argument hash match the local row, and the
 * link is the one this computer registered. Only then does it call the same
 * `decide` path the desktop UI uses, which mints the scoped token.
 *
 * The capability never leaves the computer except as an opaque HMAC inside the
 * signed envelope; it is not in the email and not in the summary page.
 */

const INSTALL_ID_KEY = 'approval.relay.installId'
const LINK_PREFIX = 'approval.relay.link:'
const DECIDED_PREFIX = 'approval.relay.decided:'

/** The desktop's own capability format; opaque to the relay. */
export const CAPABILITY_VERSION = 'h1bot.approval-capability.v1'
/** Must stay byte-identical to the relay's canonical payload. */
export const DECISION_PAYLOAD_VERSION = 'h1bot.approval-decision.v1'

/** Never ask the relay for a link longer-lived than this. */
const MAX_LINK_TTL_MS = 12 * 60 * 60 * 1000
/** Below this a link is not worth sending: the mail would arrive expired. */
const MIN_LINK_TTL_MS = 60 * 1000

export interface CapabilityInput {
  readonly installId: string
  readonly requestId: string
  readonly argsHash: string
}

/** HMAC over the fields the relay must echo unchanged for this request. */
export function approvalCapability(signingKey: string, input: CapabilityInput): string {
  const payload = [
    CAPABILITY_VERSION,
    input.installId,
    input.requestId,
    input.argsHash,
  ].join('\n')
  return createHmac('sha256', signingKey).update(payload, 'utf8').digest('base64url')
}

/** A decision as the relay signs it: the contract envelope plus what the desktop pinned. */
export interface RelayDecisionEnvelope {
  readonly requestId: string
  readonly installId: string
  readonly deviceId: string
  readonly action: 'approve' | 'reject'
  readonly decidedAt: number
  readonly nonce: string
  readonly expiresAt: number
  readonly signature: string
  readonly linkId: string
  readonly capability: string
  readonly argsHash: string
}

export interface RelayDecision {
  readonly linkId: string
  readonly requestId: string
  readonly installId: string
  readonly outcome: 'approved' | 'rejected'
  readonly deviceId: string
  readonly decidedAt: number
  readonly envelope: RelayDecisionEnvelope
}

/** A registered link, remembered so a restart can still verify a decision. */
export interface ApprovalLinkBinding {
  readonly linkId: string
  readonly requestId: string
  readonly argsHash: string
  readonly expiresAt: number
}

/** Settings view the desktop's dialog renders (never a secret). */
export interface ApprovalEmailView {
  readonly address: string
  readonly channel: 'email'
  readonly updatedAt: number | null
  /** False when this computer has no device credential yet. */
  readonly ready: boolean
}

export interface ApprovalRelayOptions {
  /** Control plane base URL (the same one pairing uses). */
  readonly baseUrl: string
  /**
   * Base64 SPKI DER of the relay's Ed25519 public key, baked into the build.
   * Empty string disables verification, which disables decisions entirely.
   */
  readonly publicKey: string
  /** Local HMAC key for the capability; the runtime's approval signing key. */
  readonly signingKey: string
  readonly settings: SettingsStore
  readonly secrets: SecretsPort
  /** The local approval service; decisions go through its `decide`. */
  readonly approvals: Pick<HarnessApprovalService, 'get' | 'decide'>
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
  readonly logger?: (line: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/**
 * The exact bytes the relay signs. Line-delimited; no field may contain a
 * newline, and every field is an id, a hash, an action or a number.
 */
export function decisionPayload(envelope: RelayDecisionEnvelope): string {
  return [
    DECISION_PAYLOAD_VERSION,
    envelope.capability,
    envelope.argsHash,
    envelope.linkId,
    envelope.requestId,
    envelope.installId,
    envelope.deviceId,
    envelope.action,
    String(envelope.decidedAt),
    envelope.nonce,
    String(envelope.expiresAt),
  ].join('\n')
}

export function isRelayEnvelope(value: unknown): value is RelayDecisionEnvelope {
  if (!isRecord(value)) return false
  return (
    text(value.requestId) !== null &&
    text(value.installId) !== null &&
    text(value.deviceId) !== null &&
    (value.action === 'approve' || value.action === 'reject') &&
    Number.isSafeInteger(value.decidedAt) &&
    text(value.nonce) !== null &&
    Number.isSafeInteger(value.expiresAt) &&
    text(value.signature) !== null &&
    text(value.linkId) !== null &&
    text(value.capability) !== null &&
    text(value.argsHash) !== null
  )
}

/** Verifies the relay's Ed25519 signature over the canonical payload. */
export function verifyDecisionSignature(
  publicKey: string,
  envelope: RelayDecisionEnvelope,
): boolean {
  if (publicKey.trim() === '') return false
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey.trim(), 'base64'),
      format: 'der',
      type: 'spki',
    })
    if (key.asymmetricKeyType !== 'ed25519') return false
    return verify(
      null,
      Buffer.from(decisionPayload(envelope), 'utf8'),
      key,
      Buffer.from(envelope.signature, 'base64url'),
    )
  } catch {
    return false
  }
}

function sameSecret(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

export class ApprovalRelay {
  private readonly baseUrl: string
  private readonly publicKey: string
  private readonly signingKey: string
  private readonly settings: SettingsStore
  private readonly secrets: SecretsPort
  private readonly approvals: Pick<HarnessApprovalService, 'get' | 'decide'>
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly logger: (line: string) => void
  private polling = false
  private cachedInstallId: string | null = null

  constructor(options: ApprovalRelayOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.publicKey = options.publicKey
    this.signingKey = options.signingKey
    this.settings = options.settings
    this.secrets = options.secrets
    this.approvals = options.approvals
    this.now = options.now ?? (() => Date.now())
    this.timeoutMs = options.timeoutMs ?? 5_000
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.logger = options.logger ?? (() => undefined)
  }

  /** Stable per install, generated once and kept in the runtime's settings. */
  get installId(): string {
    if (this.cachedInstallId !== null) return this.cachedInstallId
    const stored = this.settings.read(INSTALL_ID_KEY)
    if (typeof stored === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(stored)) {
      this.cachedInstallId = stored
      return stored
    }
    const created = randomUUID()
    this.settings.write(INSTALL_ID_KEY, created)
    this.cachedInstallId = created
    return created
  }

  /**
   * Registers a link for one open request, at most once. Called on every
   * scheduler tick, so a network failure is simply retried later; the relay's
   * own create is idempotent on `(installId, requestId)`.
   */
  async ensure(request: ApprovalRequestRecord): Promise<boolean> {
    if (request.status !== 'pending' && request.status !== 'escalated') return false
    if (this.linkFor(request.id) !== null) return false
    if (this.decidedNonce(request.id) !== null) return false

    const now = this.now()
    const expiresAt = Math.min(request.expiresAt, now + MAX_LINK_TTL_MS)
    if (expiresAt <= now + MIN_LINK_TTL_MS) return false

    const installId = this.installId
    const capability = approvalCapability(this.signingKey, {
      installId,
      requestId: request.id,
      argsHash: request.argsHash,
    })
    // The notifier already knows which arguments may leave the process; the
    // relay email is built from the same redacted message.
    const message = buildApprovalNotification(request, {
      kind: 'request',
      // The relay builds the link; these action URLs are never read.
      decisionUrl: () => '',
      now: () => now,
    })

    try {
      const created = await this.request('POST', '/approval-links', {
        installId,
        requestId: request.id,
        capability,
        argsHash: request.argsHash,
        title: message.title,
        body: message.body,
        ...(message.tool === undefined ? {} : { tool: message.tool }),
        ...(message.keyArgs === undefined ? {} : { keyArgs: message.keyArgs }),
        ...(message.riskSummary === undefined ? {} : { riskSummary: message.riskSummary }),
        createdAt: request.createdAt,
        expiresAt,
      })
      if (!isRecord(created)) throw this.invalid('The relay did not return the new link.')
      const linkId = text(created.id)
      const relayExpiry = created.expiresAt
      if (linkId === null || typeof relayExpiry !== 'number' || !Number.isFinite(relayExpiry)) {
        throw this.invalid('The relay did not return the new link.')
      }
      if (text(created.requestId) !== null && created.requestId !== request.id) {
        throw this.invalid('The relay returned a link for another request.')
      }
      if (created.emailSent !== true) {
        // The link exists but nobody has it. Not remembering the binding makes
        // the next tick re-post, which mints a fresh token for a new email; the
        // old token is invalidated, so only the retried link can be opened.
        this.logger(`approval link ${linkId} registered for ${request.id} but the email was not sent; retrying`)
        return false
      }
      const binding: ApprovalLinkBinding = {
        linkId,
        requestId: request.id,
        argsHash: request.argsHash,
        expiresAt: relayExpiry,
      }
      this.settings.write(`${LINK_PREFIX}${request.id}`, binding)
      this.logger(`approval link ${linkId} registered for ${request.id}`)
      return true
    } catch (error) {
      this.logger(`approval link registration failed for ${request.id}: ${describe(error)}`)
      return false
    }
  }

  /** One registration pass over the open requests; never throws. */
  async sweep(open: readonly ApprovalRequestRecord[]): Promise<void> {
    for (const request of open) {
      await this.ensure(request)
    }
  }

  /**
   * Claims whatever the relay has queued for this install and applies each
   * decision that verifies. Returns how many were applied. A rejected decision
   * is consumed and logged; it is never retried and never treated as a yes.
   */
  async pollOnce(): Promise<number> {
    if (this.polling) return 0
    this.polling = true
    try {
      const installId = this.installId
      const body = await this.request(
        'GET',
        `/approval-decisions?installId=${encodeURIComponent(installId)}`,
      )
      if (!Array.isArray(body)) throw this.invalid('The relay sent an invalid decision list.')
      return this.applyQueued(body)
    } catch (error) {
      this.logger(`approval decision poll failed: ${describe(error)}`)
      return 0
    } finally {
      this.polling = false
    }
  }

  /**
   * Applies one batch of queued decisions. Every entry is verified on its own;
   * one bad entry never blocks the rest and never counts as an approval.
   */
  async applyQueued(items: readonly unknown[]): Promise<number> {
    const installId = this.installId
    let applied = 0
    for (const item of items) {
      if (await this.applyDecision(item, installId)) applied += 1
    }
    return applied
  }

  async readSettings(): Promise<ApprovalEmailView> {
    const body = await this.request('GET', '/approval-email')
    if (!isRecord(body) || typeof body.address !== 'string') {
      throw this.invalid('The relay sent an invalid email setting.')
    }
    return {
      address: body.address,
      channel: 'email',
      updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : null,
      ready: true,
    }
  }

  async saveAddress(address: string): Promise<ApprovalEmailView> {
    const trimmed = address.trim()
    if (trimmed === '' || !trimmed.includes('@') || trimmed.length > 254) {
      throw badRequest('invalid_approval_email', 'Enter the email address that should receive approvals.')
    }
    const body = await this.request('PUT', '/approval-email', { address: trimmed })
    if (!isRecord(body) || typeof body.address !== 'string') {
      throw this.invalid('The relay sent an invalid email setting.')
    }
    return {
      address: body.address,
      channel: 'email',
      updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : null,
      ready: true,
    }
  }

  async sendTest(): Promise<{ readonly sent: boolean; readonly to: string }> {
    const body = await this.request('POST', '/approval-email/test-send', {})
    if (!isRecord(body) || typeof body.to !== 'string') {
      throw this.invalid('The relay sent an invalid test response.')
    }
    return { sent: body.sent === true, to: body.to }
  }

  // ------------------------------------------------------------------ private

  private async applyDecision(item: unknown, installId: string): Promise<boolean> {
    if (!isRecord(item) || !isRelayEnvelope(item.envelope)) {
      this.logger('relay decision ignored: malformed envelope')
      return false
    }
    const envelope = item.envelope
    const requestId = envelope.requestId

    if (envelope.installId !== installId) {
      this.logger(`relay decision ignored for ${requestId}: another install`)
      return false
    }
    if (envelope.expiresAt <= this.now()) {
      this.logger(`relay decision ignored for ${requestId}: envelope expired`)
      return false
    }
    if (!verifyDecisionSignature(this.publicKey, envelope)) {
      this.logger(`relay decision rejected for ${requestId}: bad signature`)
      return false
    }
    // A device id starting with `web:` is an account decision from the page.
    if (!envelope.deviceId.startsWith('web:')) {
      this.logger(`relay decision rejected for ${requestId}: unexpected device`)
      return false
    }

    const binding = this.linkFor(requestId)
    if (binding === null) {
      this.logger(`relay decision rejected for ${requestId}: unknown link`)
      return false
    }
    if (binding.linkId !== envelope.linkId) {
      this.logger(`relay decision rejected for ${requestId}: wrong link`)
      return false
    }
    if (binding.expiresAt <= this.now()) {
      this.logger(`relay decision rejected for ${requestId}: link expired`)
      return false
    }
    if (binding.argsHash !== envelope.argsHash) {
      this.logger(`relay decision rejected for ${requestId}: arguments changed`)
      return false
    }
    const expected = approvalCapability(this.signingKey, {
      installId,
      requestId,
      argsHash: binding.argsHash,
    })
    if (!sameSecret(expected, envelope.capability)) {
      this.logger(`relay decision rejected for ${requestId}: capability mismatch`)
      return false
    }

    const seen = this.decidedNonce(requestId)
    if (seen !== null) {
      // The relay claims once, so this only happens if it re-delivered a
      // decision we already applied (or one we refused after consuming it).
      this.logger(`relay decision ignored for ${requestId}: already handled`)
      this.settings.delete(`${LINK_PREFIX}${requestId}`)
      return false
    }

    const request = await this.approvals.get(requestId)
    if (request === null) {
      this.logger(`relay decision rejected for ${requestId}: unknown request`)
      return false
    }
    if (request.argsHash !== envelope.argsHash) {
      this.logger(`relay decision rejected for ${requestId}: local arguments changed`)
      return false
    }
    if (request.status !== 'pending' && request.status !== 'escalated') {
      this.logger(`relay decision ignored for ${requestId}: request is ${request.status}`)
      this.consume(requestId, envelope.nonce)
      return false
    }

    const outcome: ApprovalOutcome = envelope.action === 'approve' ? 'approved' : 'rejected'
    try {
      await this.approvals.decide(
        request.taskId,
        requestId,
        outcome,
        `email:${envelope.deviceId}`,
        'approval email link',
      )
    } catch (error) {
      this.logger(`relay decision failed for ${requestId}: ${describe(error)}`)
      return false
    }
    this.consume(requestId, envelope.nonce)
    this.logger(`approval ${outcome} for ${requestId} from ${envelope.deviceId}`)
    return true
  }

  /** Marks a request handled and forgets its link, so a replay is inert. */
  private consume(requestId: string, nonce: string): void {
    this.settings.write(`${DECIDED_PREFIX}${requestId}`, { nonce, at: this.now() })
    this.settings.delete(`${LINK_PREFIX}${requestId}`)
  }

  private linkFor(requestId: string): ApprovalLinkBinding | null {
    const value = this.settings.read(`${LINK_PREFIX}${requestId}`)
    if (!isRecord(value)) return null
    const linkId = text(value.linkId)
    const argsHash = text(value.argsHash)
    const expiresAt = value.expiresAt
    if (linkId === null || argsHash === null) return null
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null
    return { linkId, requestId, argsHash, expiresAt }
  }

  private decidedNonce(requestId: string): string | null {
    const value = this.settings.read(`${DECIDED_PREFIX}${requestId}`)
    return isRecord(value) && typeof value.nonce === 'string' ? value.nonce : null
  }

  private invalid(message: string): LocalServerError {
    return new LocalServerError(502, 'approval_relay_invalid_response', message)
  }

  /** One authenticated JSON call. The device credential never appears in a URL. */
  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const token = await this.secrets.get(SECRET_KEYS.deviceToken)
    if (token === null || token.trim() === '') {
      throw conflict('approval_relay_unpaired', 'Pair this computer with an account to use approval email.')
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort('timeout'), this.timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch (error) {
      const aborted = (error as Error)?.name === 'AbortError'
      throw serviceUnavailable(
        aborted ? 'approval_relay_timeout' : 'approval_relay_unreachable',
        aborted
          ? 'The approval service did not answer in time.'
          : 'The approval service could not be reached.',
      )
    } finally {
      clearTimeout(timer)
    }

    if (!response.ok) {
      // Only the status and the server's stable code travel on; a provider
      // message could name an address, so nothing else is copied.
      let code = `approval_relay_${response.status}`
      try {
        const payload = (await response.json()) as { code?: unknown }
        if (typeof payload.code === 'string' && /^[a-z0-9_]{1,60}$/.test(payload.code)) {
          code = payload.code
        }
      } catch {
        // Non-JSON body; keep the status-derived code.
      }
      throw new LocalServerError(response.status, code, messageForStatus(response.status))
    }
    if (response.status === 204) return null
    try {
      return (await response.json()) as unknown
    } catch {
      throw this.invalid('The approval service sent an unreadable response.')
    }
  }
}

function messageForStatus(status: number): string {
  if (status === 401 || status === 403) return 'This computer is not authorised for approval email.'
  if (status === 409) return 'That approval was already handled.'
  if (status === 429) return 'Too many attempts. Wait a moment and try again.'
  if (status >= 500) return 'The approval service is temporarily unavailable.'
  return 'The approval service refused that request.'
}

function describe(error: unknown): string {
  if (error instanceof LocalServerError) return `${error.code}: ${error.message}`
  return error instanceof Error ? error.message : String(error)
}
