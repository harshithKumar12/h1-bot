import type { AccountId } from '../types/ids.js'

/**
 * Approval-link relay (HX3, `apps/api/docs/APPROVAL-RELAY.md`).
 *
 * The desktop owns the durable approval and is unreachable from a phone, so a
 * hosted relay carries a redacted summary out and a signed decision back. The
 * relay is not an approval authority: it may drop, delay or reject traffic but
 * it can never fabricate a decision. A decision needs the phone's signature and
 * the desktop's capability, and the desktop still records the truth locally.
 */
export const APPROVAL_LINK_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const
export type ApprovalLinkStatus = (typeof APPROVAL_LINK_STATUSES)[number]

export interface ApprovalLinkCreateInput {
  readonly installId: string
  readonly accountId: AccountId
  /** Local durable approval request id, echoed by every decision. */
  readonly requestId: string
  readonly title: string
  readonly body: string
  readonly tool?: string
  /** Redacted argument highlights only; never a raw argument or secret. */
  readonly keyArgs?: Readonly<Record<string, string>>
  readonly riskSummary?: string
  /** HMAC the desktop minted for this request; never shown to the phone. */
  readonly capability: string
  readonly createdAt: number
  readonly expiresAt: number
}

export interface ApprovalLink {
  readonly id: string
  readonly requestId: string
  readonly installId: string
  /** Public page a notification opens. */
  readonly url: string
  /** Link secret; returned only to the creator and carried by the phone. */
  readonly token: string
  readonly status: ApprovalLinkStatus
  readonly createdAt: number
  readonly expiresAt: number
}

/** What the phone may read: redacted metadata, no capability and no args. */
export interface ApprovalLinkSummary {
  readonly id: string
  readonly requestId: string
  readonly title: string
  readonly body: string
  readonly tool?: string
  readonly keyArgs?: Readonly<Record<string, string>>
  readonly riskSummary?: string
  readonly status: ApprovalLinkStatus
  readonly createdAt: number
  readonly expiresAt: number
  readonly decidedAt?: number
}

/**
 * Signed by the paired device. The relay checks what it can (shape, expiry,
 * device binding) and forwards it; only the desktop verifies the signature
 * against the device public key and its own capability.
 */
export interface ApprovalDecisionEnvelope {
  readonly requestId: string
  readonly installId: string
  readonly deviceId: string
  readonly action: 'approve' | 'reject'
  readonly decidedAt: number
  readonly nonce: string
  readonly expiresAt: number
  readonly signature: string
}

export interface ApprovalLinkDecision {
  readonly linkId: string
  readonly requestId: string
  readonly installId: string
  readonly outcome: 'approved' | 'rejected'
  readonly deviceId: string
  readonly decidedAt: number
  /** Returned verbatim so the desktop can verify it end to end. */
  readonly envelope: ApprovalDecisionEnvelope
}

export interface ApprovalLinkPollOptions {
  /**
   * How long the desktop is willing to hold the connection. A real relay waits;
   * an in-memory double returns immediately with whatever is queued.
   */
  readonly waitMs?: number
}

/**
 * The relay's four operations.
 *
 * - `createLink` is idempotent on `(installId, requestId)`.
 * - `getSummary` needs the link token and never reveals the capability.
 * - `decide` records one signed envelope; a second decision is refused, and an
 *   expired link fails closed (nothing is ever auto-approved).
 * - `poll` is the desktop's long-poll: it returns queued decisions once, then
 *   nothing until the next decision arrives.
 */
export interface ApprovalLinkRelayPort {
  createLink(input: ApprovalLinkCreateInput): Promise<ApprovalLink>
  getSummary(linkId: string, token: string): Promise<ApprovalLinkSummary | null>
  decide(linkId: string, token: string, envelope: ApprovalDecisionEnvelope): Promise<ApprovalLinkDecision>
  poll(installId: string, options?: ApprovalLinkPollOptions): Promise<readonly ApprovalLinkDecision[]>
}
