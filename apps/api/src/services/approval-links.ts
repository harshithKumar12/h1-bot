import type {
  ApprovalDecisionEnvelope,
  ApprovalLinkDecision,
  ApprovalLinkStatus,
  ApprovalLinkSummary,
} from '@h1bot/contracts'
import type { ApiConfig } from '../config.js'
import { ApiError, badRequest, conflict, forbidden, notFound, rateLimited } from '../http/errors.js'
import type { RateLimiter, RateLimitRule } from '../http/rate-limit.js'
import type { EmailProviderPort } from '../ports/email-provider.js'
import {
  DuplicateApprovalLinkError,
  type ApiStore,
  type ApprovalDecisionRecord,
  type ApprovalLinkRecord,
  type ApprovalLinkRefresh,
  type StoreTransaction,
} from '../ports/store.js'
import {
  canonicalDecisionPayload,
  generateLinkToken,
  hashLinkToken,
  issueCsrfToken,
  linkTokenMatches,
  verifyCsrfToken,
  type DecisionSigner,
} from '../security/approval-link.js'
import type { AccountAuthContext, DeviceAuthContext } from './auth.js'
import { normalizeEmail } from './auth.js'

/**
 * The relay's own behaviour: mint a link, mail a redacted summary, carry one
 * decision back.
 *
 * What this module deliberately does **not** do:
 * - it never decides. `GET` is a pure read, so an email scanner that prefetches
 *   the link cannot approve anything;
 * - it never trusts the caller for the arguments. `argsHash` and `capability`
 *   arrive at create time and go back out unchanged inside the signed envelope;
 * - it never mints a decision without the link token, a signed-in account, a
 *   matching CSRF token and an unspent link.
 */
export interface ApprovalLinkDeps {
  readonly store: ApiStore
  readonly config: ApiConfig
  readonly now: () => number
  readonly newId: () => string
  readonly limiter: RateLimiter
  readonly email: EmailProviderPort
  readonly signer: DecisionSigner
}

/** New links per install per minute: a loop, not a person, hits this. */
export const APPROVAL_LINK_CREATE_RULE: RateLimitRule = { limit: 30, windowMs: 60 * 1000 }
/** Decisions per account per minute. */
export const APPROVAL_LINK_DECIDE_RULE: RateLimitRule = { limit: 20, windowMs: 60 * 1000 }
/** Decision contexts per account per minute (the page reads it once). */
export const APPROVAL_LINK_CONTEXT_RULE: RateLimitRule = { limit: 60, windowMs: 60 * 1000 }
/** Mail sends a person can trigger: the test button plus resends. */
export const APPROVAL_EMAIL_SEND_RULE: RateLimitRule = { limit: 5, windowMs: 10 * 60 * 1000 }
/** Polls per device per minute; the desktop polls every 15s by default. */
export const APPROVAL_POLL_RULE: RateLimitRule = { limit: 120, windowMs: 60 * 1000 }

const MAX_TITLE = 200
const MAX_BODY = 2_000
const MAX_TOOL = 120
const MAX_RISK = 300
const MAX_ARG_VALUE = 200
const MAX_ARGS = 8
const MAX_IDENTIFIER = 200

/** Email decisions have no paired-device key, so provenance is the account. */
export function webDeviceId(accountId: string): string {
  return `web:${accountId}`
}

/** One message for every token failure, so probing cannot confirm a link id. */
function linkNotFound(): ApiError {
  return notFound('approval_link_not_found', 'That approval link is not valid or has expired.')
}

function unconfigured(): ApiError {
  return new ApiError(503, 'approval_relay_unconfigured', 'Approval email is not configured on this server.')
}

function csrfInvalid(): ApiError {
  return forbidden('csrf_invalid', 'Refresh the page and try again.')
}

// ------------------------------------------------------------------ validation

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('invalid_body', 'Request body must be an object.')
  }
  return value as Record<string, unknown>
}

function readText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw badRequest(`invalid_${field}`, `${field} is required.`)
  const text = sanitizeText(value, max, true)
  if (text === '') throw badRequest(`invalid_${field}`, `${field} is required.`)
  return text
}

function readOptionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw badRequest(`invalid_${field}`, `${field} must be text.`)
  const text = sanitizeText(value, max, true)
  return text === '' ? null : text
}

/**
 * Collapses control characters and caps the length before anything is stored.
 * Built character by character so no control character appears in a regex.
 */
function sanitizeText(value: string, max: number, singleLine: boolean): string {
  let out = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    const isControl = code < 0x20 || code === 0x7f
    if (!isControl) {
      out += char
      continue
    }
    // A body may keep its line breaks and tabs; every other field is one line.
    const keep = !singleLine && (code === 0x0a || code === 0x0d || code === 0x09)
    out += keep ? char : ' '
  }
  if (singleLine) out = out.replace(/\s+/g, ' ')
  return out.trim().slice(0, max)
}

function readIdentifier(value: unknown, field: string): string {
  if (typeof value !== 'string') throw badRequest(`invalid_${field}`, `${field} is required.`)
  const text = value.trim()
  if (text === '' || text.length > MAX_IDENTIFIER) {
    throw badRequest(`invalid_${field}`, `${field} is required.`)
  }
  return text
}

/**
 * A requested link expiry, bounded by the configured TTL. Desktops ask for one
 * so their capability can name it; a malformed or out-of-range value is ignored
 * in favour of the server default (never an error, never a longer-lived link).
 */
function readLinkExpiry(value: unknown, now: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return fallback
  if (value <= now + 60_000 || value > fallback) return fallback
  return value
}

function readKeyArgs(value: unknown): Readonly<Record<string, string>> | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('invalid_key_args', 'keyArgs must be an object of short strings.')
  }
  const entries: Array<[string, string]> = []
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (entries.length >= MAX_ARGS) break
    if (typeof raw !== 'string') continue
    const text = sanitizeText(raw, MAX_ARG_VALUE, true)
    if (text === '') continue
    entries.push([sanitizeText(key, 40, true), text])
  }
  return entries.length === 0 ? null : Object.fromEntries(entries)
}

// --------------------------------------------------------------------- summary

function effectiveStatus(record: ApprovalLinkRecord, now: number): ApprovalLinkStatus {
  if (record.status === 'pending' && record.expiresAt <= now) return 'expired'
  return record.status
}

function toSummary(record: ApprovalLinkRecord, now: number): ApprovalLinkSummary {
  return {
    id: record.id,
    requestId: record.requestId,
    title: record.title,
    body: record.body,
    ...(record.tool === null ? {} : { tool: record.tool }),
    ...(record.keyArgs === null ? {} : { keyArgs: record.keyArgs }),
    ...(record.riskSummary === null ? {} : { riskSummary: record.riskSummary }),
    status: effectiveStatus(record, now),
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    ...(record.decidedAt === null ? {} : { decidedAt: record.decidedAt }),
  }
}

// ---------------------------------------------------------------------- audit

interface AuditInput {
  readonly linkId: string | null
  readonly accountId: string
  readonly event: string
  readonly detail?: Readonly<Record<string, unknown>>
}

async function audit(tx: StoreTransaction, deps: ApprovalLinkDeps, input: AuditInput): Promise<void> {
  await tx.appendApprovalAudit({
    id: deps.newId(),
    linkId: input.linkId,
    accountId: input.accountId,
    event: input.event,
    at: deps.now(),
    detail: input.detail ?? null,
  })
}

// ----------------------------------------------------------------------- mail

function buildEmail(record: ApprovalLinkRecord, url: string): { subject: string; text: string } {
  const lines = [
    record.title,
    '',
    record.body,
    record.tool === null ? null : `Tool: ${record.tool}`,
    record.riskSummary === null ? null : `Risk: ${record.riskSummary}`,
    '',
    'Open this link to approve or reject:',
    url,
    '',
    `The link works once and expires ${new Date(record.expiresAt).toISOString()}.`,
    'The computer running the task must be online for your decision to be carried out.',
  ]
  return {
    subject: `Approval needed: ${record.title}`.slice(0, 160),
    text: lines.filter((line) => line !== null).join('\n'),
  }
}

function linkUrl(config: ApiConfig, linkId: string, token: string): string {
  // The token sits after `#`, so it is never sent to the server in a request
  // line and never leaks through a `Referer` header to a third party.
  return `${config.approvalLinks.webBaseUrl}/#/approval/${encodeURIComponent(linkId)}?token=${encodeURIComponent(token)}`
}

async function recipientFor(deps: ApprovalLinkDeps, accountId: string): Promise<string | null> {
  const settings = await deps.store.getApprovalEmailSettings(accountId)
  if (settings !== null) return settings.address
  const account = await deps.store.findAccountById(accountId)
  return account?.email ?? null
}

// --------------------------------------------------------------------- create

export interface ApprovalLinkCreated {
  readonly id: string
  readonly requestId: string
  readonly installId: string
  /** Public page including the link secret; the same URL the recipient gets. */
  readonly url: string
  readonly token: string
  readonly status: ApprovalLinkStatus
  readonly createdAt: number
  readonly expiresAt: number
  /** Additive (contract request): where the mail went, never a secret. */
  readonly emailedTo: string | null
  readonly emailSent: boolean
  /** True when this call rotated the secret of an existing pending link. */
  readonly resent: boolean
}

/** `POST /approval-links` — idempotent on `(installId, requestId)`. */
export async function createApprovalLink(
  deps: ApprovalLinkDeps,
  auth: DeviceAuthContext,
  body: unknown,
): Promise<{ status: number; link: ApprovalLinkCreated }> {
  if (!deps.signer.enabled) throw unconfigured()

  const input = asRecord(body)
  const installId = readIdentifier(input.installId, 'install_id')
  const requestId = readIdentifier(input.requestId, 'request_id')
  const capability = readIdentifier(input.capability, 'capability')
  const argsHash = readIdentifier(input.argsHash, 'args_hash')
  const title = readText(input.title, 'title', MAX_TITLE)
  const bodyText = readText(input.body, 'body', MAX_BODY)
  const tool = readOptionalText(input.tool, 'tool', MAX_TOOL)
  const riskSummary = readOptionalText(input.riskSummary, 'risk_summary', MAX_RISK)
  const keyArgs = readKeyArgs(input.keyArgs)

  const decision = deps.limiter.take(`approval:create:${auth.deviceId}`, APPROVAL_LINK_CREATE_RULE)
  if (!decision.allowed) throw rateLimited(decision.retryAfterMs)

  const now = deps.now()
  const defaultExpiry = now + deps.config.approvalLinks.linkTtlSeconds * 1000
  // Additive (contract request): the desktop binds its capability to a link
  // expiry, so it asks for one. Anything outside the accepted window falls back
  // to the server's own TTL rather than failing an otherwise valid request.
  const expiresAt = readLinkExpiry(input.expiresAt, now, defaultExpiry)
  const token = generateLinkToken()
  const existing = await deps.store.findApprovalLinkByInstallRequest(installId, requestId)

  if (existing !== null && existing.accountId !== auth.accountId) {
    throw conflict('approval_link_conflict', 'That request id is already used by another account.')
  }
  if (existing !== null && (existing.status === 'approved' || existing.status === 'rejected')) {
    throw conflict('approval_link_already_decided', 'That approval has already been decided.')
  }

  const recipient = await recipientFor(deps, auth.accountId)
  let record: ApprovalLinkRecord

  if (existing !== null) {
    const refresh: ApprovalLinkRefresh = {
      id: existing.id,
      tokenHash: hashLinkToken(token),
      argsHash,
      title,
      body: bodyText,
      tool,
      keyArgs,
      riskSummary,
      recipient,
      expiresAt,
    }
    const refreshed = await deps.store.transaction(async (tx) => {
      const updated = await tx.refreshApprovalLink(refresh)
      if (updated !== null) {
        await audit(tx, deps, { linkId: updated.id, accountId: auth.accountId, event: 'link.resent' })
      }
      return updated
    })
    if (refreshed === null) throw conflict('approval_link_already_decided', 'That approval has already been decided.')
    record = refreshed
  } else {
    const created: ApprovalLinkRecord = {
      id: deps.newId(),
      accountId: auth.accountId,
      installId,
      requestId,
      deviceId: auth.deviceId,
      tokenHash: hashLinkToken(token),
      capability,
      argsHash,
      title,
      body: bodyText,
      tool,
      keyArgs,
      riskSummary,
      recipient,
      status: 'pending',
      createdAt: now,
      expiresAt,
      decidedAt: null,
      decidedBy: null,
    }
    try {
      await deps.store.transaction(async (tx) => {
        await tx.createApprovalLink(created)
        await audit(tx, deps, { linkId: created.id, accountId: auth.accountId, event: 'link.created' })
      })
    } catch (error) {
      if (error instanceof DuplicateApprovalLinkError) {
        throw conflict('approval_link_conflict', 'That approval request is already registered.')
      }
      throw error
    }
    record = created
  }

  const url = linkUrl(deps.config, record.id, token)
  const emailSent = await deliver(deps, record, url, recipient)

  return {
    status: existing === null ? 201 : 200,
    link: {
      id: record.id,
      requestId: record.requestId,
      installId: record.installId,
      url,
      token,
      status: effectiveStatus(record, now),
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      emailedTo: recipient,
      emailSent,
      resent: existing !== null,
    },
  }
}

/**
 * Sends the mail and records the outcome. A provider failure does not fail the
 * call: the link is already durable and the desktop can re-post to retry with a
 * fresh secret, which is the only safe retry (the old token may be in flight).
 */
async function deliver(
  deps: ApprovalLinkDeps,
  record: ApprovalLinkRecord,
  url: string,
  recipient: string | null,
): Promise<boolean> {
  if (recipient === null) {
    await deps.store.transaction((tx) =>
      audit(tx, deps, {
        linkId: record.id,
        accountId: record.accountId,
        event: 'email.skipped',
        detail: { reason: 'no_address' },
      }),
    )
    return false
  }

  const message = buildEmail(record, url)
  try {
    const receipt = await deps.email.send({
      to: recipient,
      subject: message.subject,
      text: message.text,
    })
    await deps.store.transaction((tx) =>
      audit(tx, deps, {
        linkId: record.id,
        accountId: record.accountId,
        event: 'email.sent',
        detail: { provider: deps.email.name, messageId: receipt.id },
      }),
    )
    return true
  } catch {
    await deps.store.transaction((tx) =>
      audit(tx, deps, {
        linkId: record.id,
        accountId: record.accountId,
        event: 'email.failed',
        detail: { provider: deps.email.name },
      }),
    )
    return false
  }
}

// -------------------------------------------------------------------- reading

/** `GET /approval-links/{id}?token=` — a pure read; it cannot decide anything. */
export async function readApprovalLink(
  deps: ApprovalLinkDeps,
  linkId: string,
  token: string,
): Promise<ApprovalLinkSummary> {
  const record = await deps.store.findApprovalLinkById(linkId)
  if (record === null || !linkTokenMatches(record.tokenHash, token)) throw linkNotFound()
  return toSummary(record, deps.now())
}

export interface ApprovalDecisionContext {
  readonly summary: ApprovalLinkSummary
  readonly csrfToken: string
  readonly canDecide: boolean
  /** `pending`, `approved`, `rejected` or `expired`; never a silent failure. */
  readonly state: ApprovalLinkStatus
}

/**
 * `GET /approval-links/{id}/decision-context` — needs a signed-in web session.
 * Returns the same redacted summary plus a scoped CSRF token. It is separate
 * from the read above so the page can render before the user signs in.
 */
export async function readDecisionContext(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
  linkId: string,
): Promise<ApprovalDecisionContext> {
  const decision = deps.limiter.take(`approval:context:${auth.accountId}`, APPROVAL_LINK_CONTEXT_RULE)
  if (!decision.allowed) throw rateLimited(decision.retryAfterMs)

  const record = await deps.store.findApprovalLinkById(linkId)
  if (record === null) throw linkNotFound()
  if (record.accountId !== auth.accountId) {
    throw forbidden('approval_link_wrong_account', 'This approval belongs to a different account.')
  }

  const status = effectiveStatus(record, deps.now())
  return {
    summary: toSummary(record, deps.now()),
    csrfToken: issueCsrfToken(
      deps.config.approvalLinks.csrfSecret,
      decisionScope(linkId),
      auth.accountId,
      deps.config.approvalLinks.csrfTtlSeconds,
      deps.now(),
    ),
    canDecide: status === 'pending',
    state: status,
  }
}

// ------------------------------------------------------------------- deciding

/** A relay-signed envelope: the contract shape plus what the desktop pins. */
export interface RelayDecisionEnvelope extends ApprovalDecisionEnvelope {
  readonly linkId: string
  readonly capability: string
  readonly argsHash: string
}

export interface RelayDecision extends Omit<ApprovalLinkDecision, 'envelope'> {
  readonly envelope: RelayDecisionEnvelope
}

function decisionScope(linkId: string): string {
  return `decision:${linkId}`
}

function readAction(value: unknown): 'approve' | 'reject' {
  if (value === 'approve' || value === 'reject') return value
  throw badRequest('invalid_action', 'Choose approve or reject.')
}

/**
 * `POST /approval-links/{id}/decisions?token=`.
 *
 * The caller must be the signed-in account, present the link token and a CSRF
 * token for this link. The answer is queued once; the desktop still verifies
 * the signature, the capability, the request id and its local args hash before
 * it acts. Any failure here means "no decision", never "approved".
 */
export async function decideApprovalLink(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
  linkId: string,
  token: string,
  body: unknown,
  csrfHeader: string | null,
): Promise<RelayDecision> {
  if (!deps.signer.enabled) throw unconfigured()

  const decision = deps.limiter.take(`approval:decide:${auth.accountId}`, APPROVAL_LINK_DECIDE_RULE)
  if (!decision.allowed) throw rateLimited(decision.retryAfterMs)

  const input = asRecord(body)
  const action = readAction(input.action)

  if (!verifyCsrfToken(deps.config.approvalLinks.csrfSecret, csrfHeader, decisionScope(linkId), auth.accountId, deps.now())) {
    throw csrfInvalid()
  }

  const record = await deps.store.findApprovalLinkById(linkId)
  if (record === null || !linkTokenMatches(record.tokenHash, token)) throw linkNotFound()
  if (record.accountId !== auth.accountId) {
    throw forbidden('approval_link_wrong_account', 'This approval belongs to a different account.')
  }

  const now = deps.now()
  if (record.status === 'approved' || record.status === 'rejected') {
    throw conflict('approval_link_already_decided', 'That approval has already been decided.')
  }
  if (record.status === 'expired' || record.expiresAt <= now) {
    await deps.store.transaction(async (tx) => {
      await tx.markApprovalLinkDecided(record.id, 'expired', now, 'system')
      await audit(tx, deps, {
        linkId: record.id,
        accountId: auth.accountId,
        event: 'link.expired',
        detail: { reason: 'expired' },
      })
    })
    throw conflict('approval_link_expired', 'That approval link has expired. Ask the computer to send a new one.')
  }

  const deviceId = webDeviceId(auth.accountId)
  const decidedAt = now
  const expiresAt = now + 5 * 60 * 1000
  const nonce = deps.newId()
  const signatureInput = {
    capability: record.capability,
    argsHash: record.argsHash,
    linkId: record.id,
    requestId: record.requestId,
    installId: record.installId,
    deviceId,
    action,
    decidedAt,
    nonce,
    expiresAt,
  } as const
  const signature = deps.signer.sign(canonicalDecisionPayload(signatureInput))

  const envelope: RelayDecisionEnvelope = {
    requestId: record.requestId,
    installId: record.installId,
    deviceId,
    action,
    decidedAt,
    nonce,
    expiresAt,
    signature,
    linkId: record.id,
    capability: record.capability,
    argsHash: record.argsHash,
  }

  const stored: ApprovalDecisionRecord = {
    id: deps.newId(),
    linkId: record.id,
    accountId: record.accountId,
    installId: record.installId,
    requestId: record.requestId,
    envelope: envelope as unknown as Readonly<Record<string, unknown>>,
    nonce,
    createdAt: now,
    deliveredAt: null,
  }
  const outcome = action === 'approve' ? 'approved' : 'rejected'

  await deps.store.transaction(async (tx) => {
    const recorded = await tx.recordApprovalDecision(stored)
    const marked = recorded ? await tx.markApprovalLinkDecided(record.id, outcome, now, auth.accountId) : false
    if (!recorded || !marked) {
      // The unique index on `link_id` (and the conditional update above) make
      // a second decision lose; this is the replay path.
      throw conflict('approval_link_already_decided', 'That approval has already been decided.')
    }
    await audit(tx, deps, {
      linkId: record.id,
      accountId: auth.accountId,
      event: 'link.decided',
      detail: { outcome },
    })
  })

  return {
    linkId: record.id,
    requestId: record.requestId,
    installId: record.installId,
    outcome,
    deviceId,
    decidedAt,
    envelope,
  }
}

// ------------------------------------------------------------------- polling

/** `GET /approval-decisions?installId=` — claim-once, oldest first. */
export async function pollApprovalDecisions(
  deps: ApprovalLinkDeps,
  auth: DeviceAuthContext,
  installId: string,
): Promise<readonly RelayDecision[]> {
  const decision = deps.limiter.take(`approval:poll:${auth.deviceId}`, APPROVAL_POLL_RULE)
  if (!decision.allowed) throw rateLimited(decision.retryAfterMs)

  const id = readIdentifier(installId, 'install_id')
  const claimed = await deps.store.claimApprovalDecisions(id, auth.accountId, deps.now())
  return claimed.map((record) => {
    const envelope = record.envelope as unknown as RelayDecisionEnvelope
    return {
      linkId: record.linkId,
      requestId: record.requestId,
      installId: record.installId,
      outcome: envelope.action === 'reject' ? 'rejected' : 'approved',
      deviceId: envelope.deviceId,
      decidedAt: envelope.decidedAt,
      envelope,
    }
  })
}

// ------------------------------------------------------------------ settings

export interface ApprovalEmailSettingsView {
  readonly address: string
  readonly channel: 'email'
  readonly updatedAt: number | null
  /** Scoped CSRF token for `PUT` and the test send. */
  readonly csrfToken: string
}

/** `GET /approval-email/settings` */
export async function readApprovalEmailSettings(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
): Promise<ApprovalEmailSettingsView> {
  const settings = await deps.store.getApprovalEmailSettings(auth.accountId)
  const account = settings === null ? await deps.store.findAccountById(auth.accountId) : null
  return {
    address: settings?.address ?? account?.email ?? '',
    channel: 'email',
    updatedAt: settings?.updatedAt ?? null,
    csrfToken: issueCsrfToken(
      deps.config.approvalLinks.csrfSecret,
      'settings',
      auth.accountId,
      deps.config.approvalLinks.csrfTtlSeconds,
      deps.now(),
    ),
  }
}

/**
 * The same view for a paired computer. A device credential is a bearer header on
 * a same-origin loopback call, not a cookie, so there is no CSRF token to issue
 * and none is returned: nothing on that path could use one.
 */
export interface ApprovalEmailDeviceView {
  readonly address: string
  readonly channel: 'email'
  readonly updatedAt: number | null
}

export async function readApprovalEmailSettingsForDevice(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
): Promise<ApprovalEmailDeviceView> {
  const settings = await deps.store.getApprovalEmailSettings(auth.accountId)
  const account = settings === null ? await deps.store.findAccountById(auth.accountId) : null
  return {
    address: settings?.address ?? account?.email ?? '',
    channel: 'email',
    updatedAt: settings?.updatedAt ?? null,
  }
}

async function writeApprovalEmailSettings(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
  body: unknown,
): Promise<void> {
  const input = asRecord(body)
  const address = normalizeEmail(input.address)
  const now = deps.now()

  await deps.store.transaction(async (tx) => {
    await tx.saveApprovalEmailSettings({ accountId: auth.accountId, address, channel: 'email', updatedAt: now })
    await audit(tx, deps, { linkId: null, accountId: auth.accountId, event: 'settings.updated' })
  })
}

/** `PUT /approval-email/settings` — a signed-in browser session plus CSRF. */
export async function updateApprovalEmailSettings(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
  body: unknown,
  csrfHeader: string | null,
): Promise<ApprovalEmailSettingsView> {
  if (!verifyCsrfToken(deps.config.approvalLinks.csrfSecret, csrfHeader, 'settings', auth.accountId, deps.now())) {
    throw csrfInvalid()
  }
  await writeApprovalEmailSettings(deps, auth, body)
  return readApprovalEmailSettings(deps, auth)
}

/** `PUT /approval-email` — the paired computer, authenticated by its device credential. */
export async function updateApprovalEmailSettingsForDevice(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
  body: unknown,
): Promise<ApprovalEmailDeviceView> {
  await writeApprovalEmailSettings(deps, auth, body)
  return readApprovalEmailSettingsForDevice(deps, auth)
}

async function deliverTestMessage(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
): Promise<{ readonly sent: boolean; readonly to: string }> {
  const decision = deps.limiter.take(`approval:test:${auth.accountId}`, APPROVAL_EMAIL_SEND_RULE)
  if (!decision.allowed) throw rateLimited(decision.retryAfterMs)

  const recipient = await recipientFor(deps, auth.accountId)
  if (recipient === null) {
    throw badRequest('no_approval_email', 'Save an approval address first.')
  }

  try {
    await deps.email.send({
      to: recipient,
      subject: 'H1Bot approval email test',
      text: [
        'This is a test from H1Bot.',
        '',
        'Approval emails let you approve or reject a sensitive step from your inbox.',
        'No task was started and nothing was approved by this message.',
        '',
        'The computer running the task must be online for a decision to be carried out.',
      ].join('\n'),
    })
  } catch {
    await deps.store.transaction((tx) =>
      audit(tx, deps, {
        linkId: null,
        accountId: auth.accountId,
        event: 'email.test_failed',
        detail: { provider: deps.email.name },
      }),
    )
    throw new ApiError(502, 'email_delivery_failed', 'The email provider rejected the test message.')
  }

  await deps.store.transaction((tx) =>
    audit(tx, deps, { linkId: null, accountId: auth.accountId, event: 'email.test_sent' }),
  )
  return { sent: true, to: recipient }
}

/**
 * `POST /approval-email/test` — proves delivery end to end without creating an
 * approval. Rate limited; the message contains no link.
 */
export async function sendApprovalEmailTest(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
  csrfHeader: string | null,
): Promise<{ readonly sent: boolean; readonly to: string }> {
  if (!verifyCsrfToken(deps.config.approvalLinks.csrfSecret, csrfHeader, 'settings', auth.accountId, deps.now())) {
    throw csrfInvalid()
  }
  return deliverTestMessage(deps, auth)
}

/** `POST /approval-email/test-send` — the paired computer asks for a test. */
export async function sendApprovalEmailTestFromDevice(
  deps: ApprovalLinkDeps,
  auth: AccountAuthContext,
): Promise<{ readonly sent: boolean; readonly to: string }> {
  return deliverTestMessage(deps, auth)
}
