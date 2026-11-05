import { useState, type FormEvent } from 'react'
import { PageShell } from '../components/PageShell'
import { Field } from '../components/Field'
import { ArrowUpRight, ComputerIcon, SpinnerIcon } from '../components/icons'
import { api, ApiError, usingMockApi } from '../api'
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
async function signOut(): Promise<void> {
  try {
    await api.logout()
  } finally {
    setSession(null)
    navigate(hrefFor('home'))
  }
}
export function AccountPage() {
  const session = useSession()
  const { profile, entitlement, devices, loading, error, reload } = useAccountOverview(
    session !== null,
  )
  const [revoking, setRevoking] = useState<string | null>(null)
  const [revokeError, setRevokeError] = useState<string | null>(null)

  const [editingProfile, setEditingProfile] = useState(false)
  const [nameValue, setNameValue] = useState('')
  const [emailValue, setEmailValue] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [profileSaved, setProfileSaved] = useState(false)

  function startEditingProfile(): void {
    setNameValue(profile?.name ?? '')
    setEmailValue(profile?.email ?? '')
    setProfileError(null)
    setProfileSaved(false)
    setEditingProfile(true)
  }

  async function handleProfileSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setProfileError(null)
    setSavingProfile(true)
    try {
      await api.updateProfile({ name: nameValue, email: emailValue })
      setEditingProfile(false)
      setProfileSaved(true)
      reload()
    } catch (caught) {
      setProfileError(
        caught instanceof ApiError ? caught.message : 'Your details could not be saved.',
      )
    } finally {
      setSavingProfile(false)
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
          This page is the account side of H1Bot: your details, plan, allowance and authorized
          computers. Your bots, tasks and model key live in the desktop app, on the computers below.
        </p>
      </div>

      {error ? (
        <p className="notice notice--error" role="status">
          {error}
        </p>
      ) : null}

      <section className="panel glass glass--text" aria-labelledby="profile-title">
        <h2 className="panel__title" id="profile-title">
          Profile
        </h2>

        {loading ? (
          <p className="panel__text">
            <SpinnerIcon size={16} className="spin" /> Loading your details…
          </p>
        ) : !profile ? null : editingProfile ? (
          <form className="form" onSubmit={handleProfileSubmit} noValidate>
            <Field
              id="profile-name"
              label="Name"
              value={nameValue}
              onChange={setNameValue}
              autoComplete="name"
              hint="How your account is addressed in emails and on this page."
              error={profileError ?? undefined}
              required
            />
            <Field
              id="profile-email"
              label="Email"
              type="email"
              value={emailValue}
              onChange={setEmailValue}
              autoComplete="email"
              inputMode="email"
              required
            />
            <div className="inline-actions">
              <button className="button button--primary" type="submit" disabled={savingProfile}>
                {savingProfile ? <SpinnerIcon size={18} className="spin" /> : null}
                {savingProfile ? 'Saving…' : 'Save details'}
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={() => setEditingProfile(false)}
                disabled={savingProfile}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="stat">
              <span className="stat__label">Name</span>
              <span className="stat__value">{profile.name}</span>
            </div>
            <div className="stat">
              <span className="stat__label">Email</span>
              <span className="stat__value">{profile.email}</span>
            </div>

            {profileSaved ? (
              <p className="notice notice--info" role="status" style={{ marginTop: '12px' }}>
                Your details are saved.
              </p>
            ) : null}

            <div className="inline-actions" style={{ marginTop: '18px' }}>
              <button className="button button--quiet" type="button" onClick={startEditingProfile}>
                Edit details
              </button>
            </div>
          </>
        )}
      </section>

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
        <button className="button button--quiet" type="button" onClick={() => void signOut()}>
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
