import type {
  ApprovalDecisionEnvelope,
  ApprovalLink,
  ApprovalLinkCreateInput,
  ApprovalLinkDecision,
  ApprovalLinkPollOptions,
  ApprovalLinkRelayPort,
  ApprovalLinkSummary,
} from '../index.js'

export interface InMemoryApprovalLinkRelayOptions {
  readonly now?: () => number
  readonly publicBaseUrl?: string
  /** Not cryptographic; lets tests use predictable link tokens. */
  readonly token?: (linkId: string) => string
}

interface StoredLink {
  link: ApprovalLink
  readonly capability: string
  readonly title: string
  readonly body: string
  readonly tool: string | undefined
  readonly keyArgs: Readonly<Record<string, string>> | undefined
  readonly riskSummary: string | undefined
  readonly nonces: Set<string>
  decidedAt: number | undefined
  decision: ApprovalLinkDecision | undefined
  delivered: boolean
}

function copyDecision(decision: ApprovalLinkDecision): ApprovalLinkDecision {
  return { ...decision, envelope: { ...decision.envelope } }
}

/**
 * Contract mock (HX3 relay). It is a pipe, not an approval authority:
 *
 * - `decide` only accepts a signed envelope for the request/install it was
 *   created for, and it cannot approve without one;
 * - a second decision, a replayed nonce or an expired link fails closed;
 * - `getSummary` never returns the capability, and a wrong token looks like a
 *   missing link;
 * - `poll` hands each decision to the desktop exactly once.
 *
 * Signature *verification* belongs to the desktop (it holds the device public
 * key); this double only checks that a signature is present.
 */
export class InMemoryApprovalLinkRelay implements ApprovalLinkRelayPort {
  private readonly now: () => number
  private readonly publicBaseUrl: string
  private readonly tokenFor: (linkId: string) => string
  private readonly links = new Map<string, StoredLink>()
  private readonly byRequest = new Map<string, StoredLink>()
  private sequence = 0

  constructor(options: InMemoryApprovalLinkRelayOptions = {}) {
    this.now = options.now ?? Date.now
    this.publicBaseUrl = options.publicBaseUrl ?? 'https://app.h1bot.local/approval-links'
    this.tokenFor = options.token ?? ((linkId) => `mock-token-${linkId}`)
  }

  async createLink(input: ApprovalLinkCreateInput): Promise<ApprovalLink> {
    if (input.installId.trim().length === 0 || input.requestId.trim().length === 0) {
      throw new Error('approval_link_scope_required')
    }
    if (input.capability.trim().length === 0) {
      throw new Error('approval_link_capability_required')
    }
    const at = this.now()
    if (input.expiresAt <= at) throw new Error('approval_link_expired')

    const key = `${input.installId}:${input.requestId}`
    const existing = this.byRequest.get(key)
    if (existing !== undefined) {
      this.refresh(existing)
      return { ...existing.link }
    }

    const id = `alink_${(this.sequence += 1)}`
    const link: ApprovalLink = {
      id,
      requestId: input.requestId,
      installId: input.installId,
      url: `${this.publicBaseUrl}/${id}`,
      token: this.tokenFor(id),
      status: 'pending',
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
    }
    const stored: StoredLink = {
      link,
      capability: input.capability,
      title: input.title,
      body: input.body,
      tool: input.tool,
      keyArgs: input.keyArgs === undefined ? undefined : { ...input.keyArgs },
      riskSummary: input.riskSummary,
      nonces: new Set<string>(),
      decidedAt: undefined,
      decision: undefined,
      delivered: false,
    }
    this.links.set(id, stored)
    this.byRequest.set(key, stored)
    return { ...link }
  }

  async getSummary(linkId: string, token: string): Promise<ApprovalLinkSummary | null> {
    const stored = this.links.get(linkId)
    if (stored === undefined || token !== stored.link.token) return null
    this.refresh(stored)
    return {
      id: stored.link.id,
      requestId: stored.link.requestId,
      title: stored.title,
      body: stored.body,
      tool: stored.tool,
      keyArgs: stored.keyArgs === undefined ? undefined : { ...stored.keyArgs },
      riskSummary: stored.riskSummary,
      status: stored.link.status,
      createdAt: stored.link.createdAt,
      expiresAt: stored.link.expiresAt,
      decidedAt: stored.decidedAt,
    }
  }

  async decide(
    linkId: string,
    token: string,
    envelope: ApprovalDecisionEnvelope,
  ): Promise<ApprovalLinkDecision> {
    const stored = this.links.get(linkId)
    if (stored === undefined || token !== stored.link.token) {
      throw new Error('approval_link_not_found')
    }
    this.refresh(stored)
    if (stored.link.status === 'expired') throw new Error('approval_link_expired')
    if (stored.link.status !== 'pending') throw new Error('approval_link_already_decided')

    if (
      envelope.requestId !== stored.link.requestId ||
      envelope.installId !== stored.link.installId
    ) {
      throw new Error('approval_decision_scope_mismatch')
    }
    const at = this.now()
    if (
      envelope.expiresAt <= at ||
      envelope.decidedAt <= 0 ||
      envelope.decidedAt > envelope.expiresAt ||
      envelope.decidedAt > at
    ) {
      throw new Error('approval_decision_expired')
    }
    if (envelope.nonce.trim().length === 0) {
      throw new Error('approval_decision_nonce_required')
    }
    if (envelope.signature.trim().length === 0) {
      throw new Error('approval_decision_unsigned')
    }
    if (stored.nonces.has(envelope.nonce)) {
      throw new Error('approval_decision_replayed')
    }

    const outcome = envelope.action === 'approve' ? 'approved' : 'rejected'
    const decision: ApprovalLinkDecision = {
      linkId: stored.link.id,
      requestId: stored.link.requestId,
      installId: stored.link.installId,
      outcome,
      deviceId: envelope.deviceId,
      decidedAt: envelope.decidedAt,
      envelope: { ...envelope },
    }
    stored.nonces.add(envelope.nonce)
    stored.decision = decision
    stored.decidedAt = envelope.decidedAt
    stored.delivered = false
    stored.link = {
      ...stored.link,
      status: outcome,
    }
    return copyDecision(decision)
  }

  async poll(
    installId: string,
    options: ApprovalLinkPollOptions = {},
  ): Promise<readonly ApprovalLinkDecision[]> {
    if ((options.waitMs ?? 0) < 0) throw new Error('approval_link_wait_invalid')
    const ready: ApprovalLinkDecision[] = []
    for (const stored of this.links.values()) {
      if (stored.link.installId !== installId) continue
      this.refresh(stored)
      if (stored.decision === undefined || stored.delivered) continue
      stored.delivered = true
      ready.push(copyDecision(stored.decision))
    }
    return ready
  }

  private refresh(stored: StoredLink): void {
    if (stored.link.status === 'pending' && this.now() >= stored.link.expiresAt) {
      stored.link = { ...stored.link, status: 'expired' }
    }
  }
}
