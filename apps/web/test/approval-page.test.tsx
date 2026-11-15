import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApprovalLinkPage } from '../src/pages/ApprovalLinkPage'
import { ApiError } from '../src/api'
import type {
  ApprovalAction,
  ApprovalClient,
  ApprovalDecisionContext,
  ApprovalSummary,
} from '../src/api/approval'
import { setSession } from '../src/session'

const NOW = 1_760_000_000_000

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function session() {
  return {
    accountId: 'acc_1',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    expiresAt: NOW + 3_600_000,
  }
}

function makeSummary(overrides: Partial<ApprovalSummary> = {}): ApprovalSummary {
  return {
    id: 'lnk_1',
    requestId: 'req_1',
    title: 'Send an invoice email',
    body: 'The agent wants to send one invoice email to billing@acme.test.',
    tool: 'email.send',
    keyArgs: { recipient: 'billing@acme.test' },
    riskSummary: 'Leaves this computer',
    status: 'pending',
    createdAt: NOW,
    expiresAt: NOW + 24 * 60 * 60 * 1000,
    ...overrides,
  }
}

interface FakeOptions {
  readonly summary?: ApprovalSummary
  readonly contextError?: ApiError
  readonly decideError?: ApiError
  readonly summaryError?: ApiError
  readonly onDecide?: (action: ApprovalAction) => void
}

/** A client double with the same observable behaviour as the relay. */
function fakeClient(options: FakeOptions = {}): ApprovalClient {
  let status = options.summary?.status ?? 'pending'
  const read = (): ApprovalSummary => ({ ...(options.summary ?? makeSummary()), status })

  return {
    kind: 'mock',
    readSummary: async () => {
      if (options.summaryError !== undefined) throw options.summaryError
      return read()
    },
    readContext: async (): Promise<ApprovalDecisionContext> => {
      if (options.contextError !== undefined) throw options.contextError
      const summary = read()
      return { summary, csrfToken: 'csrf-token', canDecide: summary.status === 'pending', state: summary.status }
    },
    decide: async (_linkId, _token, _csrf, action) => {
      if (options.decideError !== undefined) throw options.decideError
      options.onDecide?.(action)
      status = action === 'approve' ? 'approved' : 'rejected'
      return { linkId: 'lnk_1', requestId: 'req_1', outcome: status, decidedAt: NOW }
    },
  }
}

function renderPage(client: ApprovalClient): void {
  render(<ApprovalLinkPage linkId="lnk_1" client={client} />)
}

beforeEach(() => {
  setSession(null)
  window.location.hash = '#/approval/lnk_1?token=link-secret'
})

afterEach(cleanup)

describe('approval link page (A1)', () => {
  test('shows the redacted summary to anyone with the link and never decides on load', async () => {
    let decided = false
    renderPage(fakeClient({ onDecide: () => (decided = true) }))
    await settle()

    expect(screen.getByRole('heading', { name: 'Send an invoice email' })).toBeTruthy()
    expect(screen.getAllByText(/billing@acme\.test/).length).toBeGreaterThan(0)
    expect(screen.getByText(/Leaves this computer/)).toBeTruthy()
    // A scanner that opens the link sees a page and a sign-in prompt, nothing else.
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Sign in to decide' })).toBeTruthy()
    expect(decided).toBe(false)
  })

  test('approving posts the decision and states that the computer still has to act', async () => {
    setSession(session())
    const actions: ApprovalAction[] = []
    renderPage(fakeClient({ onDecide: (action) => actions.push(action) }))
    await settle()

    const approve = screen.getByRole('button', { name: 'Approve' })
    fireEvent.click(approve)
    await settle()

    expect(actions).toEqual(['approve'])
    expect(screen.getByRole('status').textContent).toContain('Approved')
    expect(screen.getByRole('status').textContent).toContain('next time it is online')
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  test('rejecting is a separate, explicit action', async () => {
    setSession(session())
    const actions: ApprovalAction[] = []
    renderPage(fakeClient({ onDecide: (action) => actions.push(action) }))
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await settle()

    expect(actions).toEqual(['reject'])
    expect(screen.getByRole('status').textContent).toContain('Rejected')
  })

  test('an expired link says nothing was approved', async () => {
    setSession(session())
    renderPage(fakeClient({ summary: makeSummary({ status: 'expired' }) }))
    await settle()

    expect(screen.getByRole('alert').textContent).toContain('expired')
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  test('a decided link shows its final state and cannot be decided again', async () => {
    setSession(session())
    renderPage(fakeClient({ summary: makeSummary({ status: 'approved', decidedAt: NOW }) }))
    await settle()

    expect(screen.getByRole('status').textContent).toContain('already approved')
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  test('a link from another account explains the mismatch instead of offering buttons', async () => {
    setSession(session())
    renderPage(
      fakeClient({
        contextError: new ApiError('approval_link_wrong_account', 'Wrong account.', 403),
      }),
    )
    await settle()

    expect(screen.getByRole('alert').textContent).toContain('different account')
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  test('a replaced or unknown link is a clear dead end', async () => {
    window.location.hash = '#/approval/lnk_1?token=stale'
    renderPage(fakeClient({ summaryError: new ApiError('approval_link_not_found', 'Gone.', 404) }))
    await settle()

    expect(screen.getByRole('alert').textContent).toContain('not valid any more')
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  test('a link with no token in the fragment is rejected before any request', async () => {
    window.location.hash = '#/approval/lnk_1'
    let read = false
    renderPage({
      ...fakeClient(),
      readSummary: async () => {
        read = true
        return makeSummary()
      },
    })
    await settle()

    expect(read).toBe(false)
    expect(screen.getByRole('alert').textContent).toContain('incomplete')
  })

  test('a failed decision is reported and the buttons stay available', async () => {
    setSession(session())
    renderPage(
      fakeClient({ decideError: new ApiError('approval_link_already_decided', 'Taken.', 409) }),
    )
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await settle()

    expect(screen.getByRole('alert').textContent).toContain('already been decided')
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy()
  })
})
