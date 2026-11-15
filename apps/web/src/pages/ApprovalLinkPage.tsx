import { useEffect, useState } from 'react'
import { PageShell } from '../components/PageShell'
import { AuthForm } from '../components/AuthForm'
import { CheckIcon, ShieldIcon, SpinnerIcon } from '../components/icons'
import { approvals, ApiError } from '../api'
import type {
  ApprovalAction,
  ApprovalClient,
  ApprovalDecisionContext,
  ApprovalSummary,
} from '../api/approval'
import { hrefFor } from '../router'
import { setSession, useSession } from '../session'

export interface Props {
  /** Link id from `#/approval/:linkId`. */
  readonly linkId: string
  /** Override for tests and the local preview; the app uses the relay client. */
  readonly client?: ApprovalClient
}

const EXPIRY_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/**
 * A1: approve or reject from an email link.
 *
 * The GET is a pure read, so an inbox scanner that follows the link reveals
 * nothing and decides nothing. A decision needs a signed-in account, this
 * link's token (in the URL fragment) and a CSRF token minted for the link.
 *
 * The answer is queued at the relay and signed; the computer that asked still
 * verifies it and only acts while it is online. That is why this page says
 * "the computer will carry it out", not "done".
 */
export function ApprovalLinkPage({ linkId, client }: Props) {
  const session = useSession()
  const token = readLinkToken()
  const relay = client ?? approvals
  const [summary, setSummary] = useState<ApprovalSummary | null>(null)
  const [context, setContext] = useState<ApprovalDecisionContext | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [contextError, setContextError] = useState<string | null>(null)
  const [decideError, setDecideError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<'approved' | 'rejected' | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    setLoadError(null)
    if (token === '') {
      setLoadError('This approval link is incomplete. Open the newest link from your email.')
      return () => {
        active = false
      }
    }
    relay
      .readSummary(linkId, token)
      .then((read) => {
        if (!active) return
        setSummary(read)
      })
      .catch((error: unknown) => {
        if (!active) return
        setLoadError(messageFor(error))
      })
    return () => {
      active = false
    }
  }, [linkId, token, relay])

  useEffect(() => {
    if (session === null || summary === null || summary.status !== 'pending') {
      setContext(null)
      setContextError(null)
      return
    }
    let active = true
    setContextError(null)
    relay
      .readContext(linkId)
      .then((read) => {
        if (active) setContext(read)
      })
      .catch((error: unknown) => {
        if (active) setContextError(messageFor(error))
      })
    return () => {
      active = false
    }
  }, [session, summary?.status, linkId, relay])

  async function submit(action: ApprovalAction): Promise<void> {
    if (context === null) return
    setBusy(true)
    setDecideError(null)
    try {
      const decision = await relay.decide(linkId, token, context.csrfToken, action)
      setOutcome(decision.outcome)
      const read = await relay.readSummary(linkId, token)
      setSummary(read)
    } catch (error) {
      setDecideError(messageFor(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <PageShell>
      <div className="device-page">
        <div className="auth__aside">
          <h1 className="auth__aside-title">Approve from your inbox.</h1>
          <p className="auth__aside-text">
            The computer that runs the task asked for permission. Nothing has run yet. Your answer
            is signed and queued; the computer verifies it and carries it out the next time it is
            online.
          </p>

          <ol className="steps">
            <li className="step">
              <span className="step__marker" aria-hidden="true">
                1
              </span>
              <span>Read the summary. Arguments are redacted before they are sent.</span>
            </li>
            <li className="step">
              <span className="step__marker" aria-hidden="true">
                2
              </span>
              <span>Sign in to the account that owns the computer.</span>
            </li>
            <li className="step">
              <span className="step__marker" aria-hidden="true">
                3
              </span>
              <span>Approve or reject. The link works once.</span>
            </li>
          </ol>
        </div>

        <div className="auth__panel glass glass--text">
          {loadError !== null ? (
            <div className="stack">
              <h2 className="auth__title">This link cannot be opened</h2>
              <p className="notice notice--error" role="alert">
                {loadError}
              </p>
              <p className="panel__text">
                Ask the computer to send a new approval email, then open the newest message.
              </p>
            </div>
          ) : summary === null ? (
            <p className="panel__text">
              <SpinnerIcon size={18} className="spin" /> Loading the request…
            </p>
          ) : (
            <div className="stack">
              <h2 className="auth__title">{summary.title}</h2>
              <p className="panel__text">{summary.body}</p>

              {summary.tool !== undefined ? (
                <p className="field__hint">
                  <ShieldIcon size={16} /> Tool: <strong>{summary.tool}</strong>
                </p>
              ) : null}

              {summary.keyArgs !== undefined ? (
                <ul className="stack">
                  {Object.entries(summary.keyArgs).map(([key, value]) => (
                    <li key={key} className="field__hint">
                      <strong>{key}:</strong> {value}
                    </li>
                  ))}
                </ul>
              ) : null}

              {summary.riskSummary !== undefined ? (
                <p className="notice">{summary.riskSummary}</p>
              ) : null}

              <p className="field__hint">
                {summary.status === 'pending'
                  ? `Works once. Expires ${EXPIRY_FORMAT.format(new Date(summary.expiresAt))}.`
                  : `Requested ${EXPIRY_FORMAT.format(new Date(summary.createdAt))}.`}
              </p>

              <DecisionArea
                summary={summary}
                signedIn={session !== null}
                context={context}
                contextError={contextError}
                decideError={decideError}
                outcome={outcome}
                busy={busy}
                onSubmit={(action) => {
                  void submit(action)
                }}
              />
            </div>
          )}
        </div>
      </div>
    </PageShell>
  )
}

interface DecisionAreaProps {
  readonly summary: ApprovalSummary
  readonly signedIn: boolean
  readonly context: ApprovalDecisionContext | null
  readonly contextError: string | null
  readonly decideError: string | null
  readonly outcome: 'approved' | 'rejected' | null
  readonly busy: boolean
  readonly onSubmit: (action: ApprovalAction) => void
}

function DecisionArea(props: DecisionAreaProps) {
  const { summary, contextError, decideError, outcome, busy } = props

  if (outcome !== null) {
    return (
      <p className="notice" role="status">
        <CheckIcon size={16} /> {outcome === 'approved' ? 'Approved' : 'Rejected'}. The computer
        will carry this out the next time it is online.
      </p>
    )
  }

  if (summary.status === 'approved' || summary.status === 'rejected') {
    return (
      <p className="notice" role="status">
        This request was already {summary.status}. Nothing else can be decided from this link.
      </p>
    )
  }

  if (summary.status === 'expired') {
    return (
      <p className="notice notice--error" role="alert">
        This link has expired and nothing was approved. Ask the computer to send a new one.
      </p>
    )
  }

  if (!props.signedIn) {
    return (
      <>
        <h3 className="auth__title">Sign in to decide</h3>
        <p className="panel__text">
          The approval is recorded against the account that owns the computer.
        </p>
        <AuthForm mode="signin" submitLabel="Sign in and continue" onSuccess={(next) => setSession(next)} />
        <p className="form__footer" style={{ marginTop: '18px' }}>
          No account yet? <a href={hrefFor('signup')}>Start the free trial</a>
        </p>
      </>
    )
  }

  if (contextError !== null) {
    return (
      <p className="notice notice--error" role="alert">
        {contextError}
      </p>
    )
  }

  if (props.context === null) {
    return (
      <p className="panel__text">
        <SpinnerIcon size={18} className="spin" /> Checking your account…
      </p>
    )
  }

  return (
    <div className="stack">
      <div className="inline-actions">
        <button className="button button--primary" type="button" disabled={busy} onClick={() => props.onSubmit('approve')}>
          {busy ? 'Sending…' : 'Approve'}
        </button>
        <button className="button button--ghost" type="button" disabled={busy} onClick={() => props.onSubmit('reject')}>
          Reject
        </button>
      </div>
      {decideError !== null ? (
        <p className="notice notice--error" role="alert">
          {decideError}
        </p>
      ) : null}
      <p className="field__hint">
        Approving here does not start anything by itself. The computer still checks the signed
        answer against the request it is holding, and only then acts.
      </p>
    </div>
  )
}

/** The token lives after `#`, so it is never sent to a server or a referrer. */
export function readLinkToken(hash?: string): string {
  const value = hash ?? (typeof window === 'undefined' ? '' : window.location.hash)
  const query = value.indexOf('?')
  if (query === -1) return ''
  return new URLSearchParams(value.slice(query + 1)).get('token') ?? ''
}

function messageFor(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'approval_link_wrong_account') {
      return 'This approval belongs to a different account. Sign in with the account that owns the computer.'
    }
    if (error.code === 'approval_link_not_found' || error.status === 404) {
      return 'This link is not valid any more. It may have been replaced by a newer email.'
    }
    if (error.code === 'approval_link_expired') {
      return 'This link has expired and nothing was approved. Ask the computer to send a new one.'
    }
    if (error.code === 'approval_link_already_decided') {
      return 'This request has already been decided. Refresh to see the final state.'
    }
    if (error.code === 'csrf_invalid') {
      return 'Your session could not confirm this action. Refresh the page and try again.'
    }
    return error.message
  }
  return 'Something went wrong. Try again in a moment.'
}
