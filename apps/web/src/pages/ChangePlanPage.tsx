import { useState } from 'react'
import { PageShell } from '../components/PageShell'
import { ArrowUpRight, SpinnerIcon } from '../components/icons'
import { formatDate, planLabel, useAccountOverview } from '../hooks/useAccountOverview'
import { FREE_PLAN, formatBots } from '../content/plans'
import { CURRENCY_UNSET } from '../config/billing'
import { hrefFor } from '../router'
import { useSession } from '../session'
import { api, ApiError, usingMockApi } from '../api'

/**
 * W5 + DECISIONS (1): the cancel-and-change page.
 *
 * The contract has no downgrade operation, so the page does what the billing
 * provider supports: it asks the control plane for a hosted portal session
 * (`POST /billing/portal-sessions`) and sends the browser to the provider's page
 * to change or cancel. Nothing about the plan or the card is handled here.
 *
 * The page also states the post-trial rule agreed in docs/DECISIONS.md: the
 * account falls back to Free, the earliest bots stay usable, and any bot beyond
 * the Free allowance becomes read-only with its history intact.
 */
export function ChangePlanPage() {
  const session = useSession()
  const { entitlement, loading, error } = useAccountOverview(session !== null)
  const [busy, setBusy] = useState(false)
  const [portalError, setPortalError] = useState<string | null>(null)
  const [portalNotice, setPortalNotice] = useState<string | null>(null)

  async function openPortal(): Promise<void> {
    setBusy(true)
    setPortalError(null)
    setPortalNotice(null)
    try {
      const portal = await api.createPortalSession()
      if (usingMockApi) {
        setPortalNotice(
          `The billing portal is simulated in this preview. A running control plane returns a hosted page; this build minted ${portal.url} and would have sent you there.`,
        )
        return
      }
      window.location.assign(portal.url)
    } catch (caught) {
      setPortalError(
        caught instanceof ApiError
          ? caught.message
          : 'The billing portal could not be opened. Try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  if (!session) {
    return (
      <PageShell>
        <div className="page__head">
          <h1 className="page__title">Change plan.</h1>
          <p className="page__lede">Sign in to change or cancel the plan for this account.</p>
          <div className="page__actions">
            <a className="button button--primary" href={hrefFor('signin')}>
              Sign in
              <ArrowUpRight size={18} />
            </a>
            <a className="button button--ghost" href={hrefFor('pricing')}>
              See the plans
            </a>
          </div>
        </div>
      </PageShell>
    )
  }

  const status =
    entitlement === null
      ? null
      : entitlement.status === 'trial'
        ? 'Trial'
        : entitlement.status === 'expired'
          ? 'Expired'
          : entitlement.status === 'cancelled'
            ? 'Cancelled'
            : 'Active'
  const dateLabel =
    entitlement === null
      ? null
      : entitlement.status === 'trial'
        ? 'Trial ends'
        : entitlement.status === 'expired' || entitlement.status === 'cancelled'
          ? 'Ended on'
          : 'Renews on'
  const dateValue =
    entitlement === null
      ? null
      : entitlement.status === 'trial'
        ? formatDate(entitlement.trialEndsAt)
        : formatDate(entitlement.periodEndsAt)

  return (
    <PageShell>
      <div className="page__head">
        <h1 className="page__title">Change plan.</h1>
        <p className="page__lede">
          Change or cancel the paid plan for this account. The billing provider&apos;s hosted page
          handles the payment details; H1Bot never stores card details.
        </p>
      </div>

      <section className="panel glass glass--text" aria-labelledby="change-current">
        <h2 className="panel__title" id="change-current">
          Current plan
        </h2>
        {loading || entitlement === null ? (
          <p className="panel__text">
            <SpinnerIcon size={16} className="spin" /> Loading…
          </p>
        ) : (
          <>
            <div className="stat">
              <span className="stat__label">Plan</span>
              <span className="stat__value">{planLabel(entitlement.plan)}</span>
            </div>
            <div className="stat">
              <span className="stat__label">Status</span>
              <span className="stat__value">{status}</span>
            </div>
            <div className="stat">
              <span className="stat__label">{dateLabel}</span>
              <span className="stat__value">{dateValue}</span>
            </div>
            <div className="stat">
              <span className="stat__label">Allowance</span>
              <span className="stat__value">
                {entitlement.botLimit} bots · {entitlement.deviceLimit} computers
              </span>
            </div>
          </>
        )}
      </section>

      <section className="panel glass glass--text" aria-labelledby="change-rule" style={{ marginTop: '20px' }}>
        <h2 className="panel__title" id="change-rule">
          What happens when a plan ends
        </h2>
        <ul className="plan-facts">
          <li>
            The account falls back to the Free plan — {formatBots(FREE_PLAN).toLowerCase()}, no card
            needed.
          </li>
          <li>
            The earliest bots within the Free allowance stay usable. Any bot beyond it becomes
            read-only: its history stays visible, but it cannot start new tasks.
          </li>
          <li>New bots stay blocked until the allowance grows.</li>
          <li>Nothing is deleted. Task history is stored by the desktop app on each computer.</li>
        </ul>
      </section>

      <section className="panel glass glass--text" aria-labelledby="change-actions" style={{ marginTop: '20px' }}>
        <h2 className="panel__title" id="change-actions">
          Change or cancel
        </h2>
        <p className="panel__text">
          The hosted billing portal is the only place a plan is changed or cancelled. It also shows
          receipts and the next payment date.
        </p>
        <div className="inline-actions" style={{ marginTop: '16px' }}>
          <button
            type="button"
            className="button button--primary"
            onClick={() => void openPortal()}
            disabled={busy}
          >
            {busy ? (
              <>
                <SpinnerIcon size={16} className="spin" /> Opening portal…
              </>
            ) : (
              <>
                Open billing portal
                <ArrowUpRight size={18} />
              </>
            )}
          </button>
          <a className="button button--ghost" href={hrefFor('billing')}>
            Compare plans
          </a>
        </div>
      </section>

      {error ? (
        <p className="notice notice--error" role="alert" style={{ marginTop: '20px' }}>
          {error}
        </p>
      ) : null}

      {portalError ? (
        <p className="notice notice--error" role="alert" style={{ marginTop: '20px' }}>
          {portalError}
        </p>
      ) : null}

      {portalNotice ? (
        <p className="notice notice--info" role="status" style={{ marginTop: '20px' }}>
          {portalNotice}
        </p>
      ) : null}

      <p className="plan-note">
        Payment is handled by the billing provider; H1Bot never stores card details.
        {usingMockApi ? ' This preview build simulates the portal without changing anything.' : ''}
        {CURRENCY_UNSET
          ? ' The currency is not configured in this build; the provider confirms it on the hosted page.'
          : ''}
      </p>

      <div className="inline-actions" style={{ marginTop: '26px' }}>
        <a className="button button--quiet" href={hrefFor('account')}>
          Back to account
        </a>
        <a className="button button--quiet" href={hrefFor('pricing')}>
          Compare plans
        </a>
      </div>
    </PageShell>
  )
}
