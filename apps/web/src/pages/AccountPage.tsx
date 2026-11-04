import { useState } from 'react'
import { PageShell } from '../components/PageShell'
import { ArrowUpRight, ComputerIcon, SpinnerIcon } from '../components/icons'
import { api, usingMockApi } from '../api'
import { formatDate, planLabel, useAccountOverview } from '../hooks/useAccountOverview'
import { hrefFor, navigate } from '../router'
import { setSession, useSession } from '../session'

/**
 * W5 (plan) and W7's reverse side: the signed-in view of the account — plan,
 * trial dates, bot allowance and the computers that may open the app.
 *
 * Only account data lives here. Bots and tasks are never fetched or shown: they
 * belong to the desktop app on each machine.
 */
export function AccountPage() {
  const session = useSession()
  const { entitlement, devices, loading, error, reload } = useAccountOverview(session !== null)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [revokeError, setRevokeError] = useState<string | null>(null)

  async function handleSignOut(): Promise<void> {
    try {
      await api.logout()
    } finally {
      setSession(null)
      navigate(hrefFor('home'))
    }
  }

  async function handleRevoke(deviceId: string): Promise<void> {
    setRevoking(deviceId)
    setRevokeError(null)
    try {
      await api.revokeDevice(deviceId)
      reload()
    } catch {
      setRevokeError('That computer could not be removed. Try again.')
    } finally {
      setRevoking(null)
    }
  }

  if (!session) {
    return (
      <PageShell>
        <div className="page__head">
          <h1 className="page__title">Your account.</h1>
          <p className="page__lede">
            Sign in to see your plan, the trial dates, and the computers allowed to open the app.
          </p>
          <div className="page__actions">
            <a className="button button--primary" href={hrefFor('signin')}>
              Sign in
              <ArrowUpRight size={18} />
            </a>
            <a className="button button--ghost" href={hrefFor('signup')}>
              Start free trial
            </a>
          </div>
        </div>
      </PageShell>
    )
  }

  return (
    <PageShell>
      <div className="page__head">
        <h1 className="page__title">Your account.</h1>
        <p className="page__lede">
          This page is the account side of H1Bot: plan, allowance and authorized computers. Your
          bots, tasks and model key live in the desktop app, on the computers below.
        </p>
      </div>

      {error ? (
        <p className="notice notice--error" role="status">
          {error}
        </p>
      ) : null}

      <div className="account-grid">
        <section className="panel glass glass--text" aria-labelledby="plan-summary">
          <h2 className="panel__title" id="plan-summary">
            Plan
          </h2>

          {loading || !entitlement ? (
            <p className="panel__text">
              <SpinnerIcon size={16} className="spin" /> Loading your plan…
            </p>
          ) : (
            <>
              <div className="stat">
                <span className="stat__label">Current plan</span>
                <span className="stat__value">{planLabel(entitlement.plan)}</span>
              </div>
              <div className="stat">
                <span className="stat__label">Status</span>
                <span className="stat__value">
                  {entitlement.status === 'trial'
                    ? `Trial ends ${formatDate(entitlement.trialEndsAt)}`
                    : entitlement.status === 'active'
                      ? `Renews ${formatDate(entitlement.periodEndsAt)}`
                      : entitlement.status === 'cancelled'
                        ? 'Cancelled'
                        : 'Expired'}
                </span>
              </div>
              <div className="stat">
                <span className="stat__label">Bots</span>
                <span className="stat__value tabular">
                  {entitlement.botsUsed} of {entitlement.botLimit} used
                </span>
              </div>
              <div className="stat">
                <span className="stat__label">Computers</span>
                <span className="stat__value tabular">
                  {devices.length} of {entitlement.deviceLimit} authorized
                </span>
              </div>

              <div className="inline-actions" style={{ marginTop: '18px' }}>
                <a className="button button--primary" href={hrefFor('billing')}>
                  Manage plan
                  <ArrowUpRight size={18} />
                </a>
                <a className="button button--quiet" href={hrefFor('download')}>
                  Download the app
                </a>
              </div>
            </>
          )}
        </section>

        <section className="panel glass glass--text" aria-labelledby="devices-title">
          <h2 className="panel__title" id="devices-title">
            Authorized computers
          </h2>
          <p className="panel__text">
            The app only opens its workspace on a computer authorized from this account.
          </p>

          {revokeError ? (
            <p className="notice notice--error" role="status" style={{ marginTop: '12px' }}>
              {revokeError}
            </p>
          ) : null}

          {devices.length === 0 ? (
            <p className="panel__text">
              No computers yet. Open the app and continue in the browser, or enter its pairing code
              on the device page.
            </p>
          ) : (
            <ul className="device-list">
              {devices.map((device) => (
                <li className="device" key={device.id}>
                  <ComputerIcon size={20} className="device__icon" />
                  <div className="device__body">
                    <p className="device__name">{device.name}</p>
                    <p className="device__meta">
                      {device.platform ?? 'Computer'} · added {formatDate(device.createdAt)}
                    </p>
                  </div>
                  <button
                    className="button button--quiet device__revoke"
                    type="button"
                    onClick={() => void handleRevoke(device.id)}
                    disabled={revoking === device.id}
                  >
                    {revoking === device.id ? 'Removing…' : 'Remove'}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="inline-actions" style={{ marginTop: '16px' }}>
            <a className="button button--ghost" href={hrefFor('device')}>
              Authorize a computer
            </a>
          </div>
        </section>
      </div>

      <div className="inline-actions" style={{ marginTop: '26px' }}>
        <button className="button button--quiet" type="button" onClick={() => void handleSignOut()}>
          Sign out
        </button>
        <a className="button button--quiet" href={hrefFor('docs')}>
          Read the docs
        </a>
      </div>

      {usingMockApi ? (
        <p className="plan-note">
          Preview build: account, plan and computer data come from a local stand-in for the
          control-plane API, so they reset when this tab closes.
        </p>
      ) : null}
    </PageShell>
  )
}
