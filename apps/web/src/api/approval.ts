import { ApiError, createJsonRequester, type FetchLike } from './client'

/**
 * The approval-link relay, as the website sees it (A1).
 *
 * This module is hand-written rather than generated: the relay endpoints are
 * additive to the frozen contract and recorded in `docs/CONTRACT-REQUESTS.md`.
 * It only ever reads a redacted summary and posts a decision; it never sees the
 * desktop's capability, the argument hash or a device credential.
 */

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired'

export interface ApprovalSummary {
  readonly id: string
  readonly requestId: string
  readonly title: string
  readonly body: string
  readonly tool?: string
  readonly keyArgs?: Readonly<Record<string, string>>
  readonly riskSummary?: string
  readonly status: ApprovalStatus
  readonly createdAt: number
  readonly expiresAt: number
  readonly decidedAt?: number
}

/** Returned only to a signed-in account; the CSRF token is scoped to the link. */
export interface ApprovalDecisionContext {
  readonly summary: ApprovalSummary
  readonly csrfToken: string
  readonly canDecide: boolean
  readonly state: ApprovalStatus
}

export interface ApprovalDecision {
  readonly linkId: string
  readonly requestId: string
  readonly outcome: 'approved' | 'rejected'
  readonly decidedAt: number
}

export type ApprovalAction = 'approve' | 'reject'

export interface ApprovalClient {
  readonly kind: 'http' | 'mock'
  /** Public read: needs the link token, returns the redacted summary. */
  readSummary(linkId: string, token: string): Promise<ApprovalSummary>
  /** Signed-in read: the same summary plus a CSRF token for the decision. */
  readContext(linkId: string): Promise<ApprovalDecisionContext>
  decide(linkId: string, token: string, csrfToken: string, action: ApprovalAction): Promise<ApprovalDecision>
}

export interface HttpApprovalOptions {
  readonly baseUrl: string
  readonly getToken?: () => string | null
  readonly fetchImpl?: FetchLike
}

export function createHttpApprovalClient(options: HttpApprovalOptions): ApprovalClient {
  const request = createJsonRequester(options)

  return {
    kind: 'http',
    readSummary: (linkId, token) =>
      request<ApprovalSummary>(`/approval-links/${encodeURIComponent(linkId)}`, {
        method: 'GET',
        auth: false,
        search: { token },
      }),
    readContext: (linkId) =>
      request<ApprovalDecisionContext>(`/approval-links/${encodeURIComponent(linkId)}/decision-context`, {
        method: 'GET',
      }),
    decide: (linkId, token, csrfToken, action) =>
      request<ApprovalDecision>(`/approval-links/${encodeURIComponent(linkId)}/decisions`, {
        method: 'POST',
        body: { action },
        csrf: csrfToken,
        search: { token },
      }),
  }
}

// ---------------------------------------------------------------------- mock

/** The link the local preview mints. Exported so the page tests can open it. */
export const MOCK_APPROVAL_LINK_ID = 'lnk_preview'
export const MOCK_APPROVAL_TOKEN = 'mock-approval-token'
const MOCK_CSRF = 'mock-approval-csrf'

interface MockState {
  status: ApprovalStatus
  decidedAt: number | null
}

let mockState: MockState = { status: 'pending', decidedAt: null }

/** Test-only: returns the preview link to `pending` between renders. */
export function resetMockApprovals(): void {
  mockState = { status: 'pending', decidedAt: null }
}

export interface MockApprovalOptions {
  readonly now?: () => number
  readonly getToken?: () => string | null
  /** Expire the preview link, for the expired-state test. */
  readonly expiresAt?: number
}

export function createMockApprovalClient(options: MockApprovalOptions = {}): ApprovalClient {
  const now = options.now ?? (() => Date.now())
  const getToken = options.getToken ?? (() => null)

  const summary = (): ApprovalSummary => {
    const expiresAt = options.expiresAt ?? now() + 24 * 60 * 60 * 1000
    const status = mockState.status === 'pending' && expiresAt <= now() ? 'expired' : mockState.status
    return {
      id: MOCK_APPROVAL_LINK_ID,
      requestId: 'req_preview',
      title: 'Send an invoice email',
      body: 'The agent wants to send one invoice email to billing@acme.test.',
      tool: 'email.send',
      keyArgs: { recipient: 'billing@acme.test' },
      riskSummary: 'Leaves this computer',
      status,
      createdAt: now() - 60 * 1000,
      expiresAt,
      ...(mockState.decidedAt === null ? {} : { decidedAt: mockState.decidedAt }),
    }
  }

  const requireSummary = (linkId: string, token: string): ApprovalSummary => {
    if (linkId !== MOCK_APPROVAL_LINK_ID || token !== MOCK_APPROVAL_TOKEN) {
      throw new ApiError('approval_link_not_found', 'That approval link is not valid or has expired.', 404)
    }
    return summary()
  }

  return {
    kind: 'mock',
    readSummary: async (linkId, token) => requireSummary(linkId, token),
    readContext: async (linkId) => {
      if (getToken() === null) throw new ApiError('unauthorized', 'Sign in to continue.', 401)
      const current = requireSummary(linkId, MOCK_APPROVAL_TOKEN)
      return {
        summary: current,
        csrfToken: MOCK_CSRF,
        canDecide: current.status === 'pending',
        state: current.status,
      }
    },
    decide: async (linkId, token, csrfToken, action) => {
      if (getToken() === null) throw new ApiError('unauthorized', 'Sign in to continue.', 401)
      const current = requireSummary(linkId, token)
      if (csrfToken !== MOCK_CSRF) throw new ApiError('csrf_invalid', 'Refresh the page and try again.', 403)
      if (current.status !== 'pending') {
        throw new ApiError('approval_link_already_decided', 'That approval has already been decided.', 409)
      }
      mockState = {
        status: action === 'approve' ? 'approved' : 'rejected',
        decidedAt: now(),
      }
      return {
        linkId,
        requestId: current.requestId,
        outcome: action === 'approve' ? 'approved' : 'rejected',
        decidedAt: mockState.decidedAt ?? now(),
      }
    },
  }
}

async function readError(response: Response): Promise<{ code: string; message: string }> {
  try {
    const parsed: unknown = await response.json()
    if (typeof parsed === 'object' && parsed !== null) {
      const candidate = parsed as Record<string, unknown>
      if (typeof candidate.code === 'string' && typeof candidate.message === 'string') {
        return { code: candidate.code, message: candidate.message }
      }
    }
  } catch {
    // fall through to the generic message
  }
  return { code: 'http_error', message: `Request failed (${response.status}).` }
}
