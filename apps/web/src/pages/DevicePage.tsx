import { useEffect, useState } from 'react'
import { PageShell } from '../components/PageShell'
import { AuthForm } from '../components/AuthForm'
import { ArrowUpRight, CheckIcon, ComputerIcon, SpinnerIcon } from '../components/icons'
import { api } from '../api'
import type { PairingCode } from '../api/generated/types'
import { hrefFor } from '../router'
import { setSession, useSession } from '../session'

export interface Props {
  /** A code the app put in the address (`#/device/:code`). Informational only. */
  readonly code?: string
}

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
})

function formatExpiry(epochMs: number): string {
  return TIME_FORMAT.format(new Date(epochMs))
}

/** The browser → app hand-off. Only a short-lived, single-use code travels here. */
function deepLinkFor(code: string): string {
  // The API's generator never emits dashes; the local mock groups codes as
  // XXXX-XXXX. The deep link carries the alphanumeric form both sides accept.
  const compact = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  return `h1bot://pair?code=${encodeURIComponent(compact)}`
}

/**
 * W7: the device authorization page.
 *
 * The signed-in user mints a single-use code here with
 * `POST /devices/pairing-codes`, then hands it to the desktop app through
 * `h1bot://pair?code=…`. The **app** redeems the code with `POST /device/pair`
 * and keeps the resulting device credential; this website never redeems a code
 * and never receives a credential.
 *
 * This authorizes a computer to use the account. It does not start, resume or
 * approve anything that runs: those actions belong to the app, not the site.
 */
export function DevicePage({ code }: Props) {
  const session = useSession()
  const suppliedCode = code?.trim().toUpperCase() ?? ''
  const [pairingCode, setPairingCode] = useState<PairingCode | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mintNonce, setMintNonce] = useState(0)

  useEffect(() => {
    if (!session) {
      setPairingCode(null)
      return
    }
    let active = true
    setLoading(true)
    api
      .createPairingCode()
      .then((created) => {
        if (!active) return
        setPairingCode(created)
        setError(null)
      })
      .catch(() => {
        if (active) setError('A pairing code could not be created. Try again.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [session, mintNonce])

  return (
    <PageShell>
      <div className="device-page">
        <div className="auth__aside">
          <h1 className="auth__aside-title">Authorize this computer.</h1>
          <p className="auth__aside-text">
            Get a short code here and open it in the H1Bot app. The app redeems the code and links
            the computer to your account. The code works once and this page never uses it up.
          </p>

          <ol className="steps">
            <li className="step">
              <span className="step__marker" aria-hidden="true">
                1
              </span>
              <span>Sign in to the account the app should use.</span>
            </li>
            <li className="step">
              <span className="step__marker" aria-hidden="true">
                2
              </span>
              <span>Get a one-time code on this page.</span>
            </li>
            <li className="step">
              <span className="step__marker" aria-hidden="true">
                3
              </span>
              <span>Open the code in the app. The app finishes pairing.</span>
            </li>
          </ol>
        </div>

        <div className="auth__panel glass glass--text">
          {!session ? (
            <>
              <h2 className="auth__title">Sign in to authorize</h2>
              <p className="panel__text" style={{ marginBottom: '16px' }}>
                The computer is added to the account you sign in with.
              </p>
              <AuthForm
                mode="signin"
                submitLabel="Sign in and continue"
                onSuccess={(next) => setSession(next)}
              />
              <p className="form__footer" style={{ marginTop: '18px' }}>
                No account yet? <a href={hrefFor('signup')}>Start the free trial</a>
              </p>
            </>
          ) : (
            <div className="stack">
              <h2 className="auth__title">Your pairing code</h2>

              {suppliedCode ? (
                <p className="notice">
                  The H1Bot app started pairing with code <strong>{suppliedCode}</strong>. Codes
                  are redeemed by the app, not this website — return to the app, or get a fresh
                  code below and open it there.
                </p>
              ) : null}

              {loading ? (
                <p className="panel__text">
                  <SpinnerIcon size={18} className="spin" /> Creating a one-time code…
                </p>
              ) : error ? (
                <p className="notice notice--error" role="alert">
                  {error}
                </p>
              ) : pairingCode ? (
                <>
                  <p className="code-display" aria-label={`Pairing code ${pairingCode.code}`}>
                    {pairingCode.code}
                  </p>
                  <p className="panel__text">
                    Open it in the app on the computer you want to authorize, or type it there. It
                    works once and expires at {formatExpiry(pairingCode.expiresAt)}.
                  </p>
                  <div className="inline-actions">
                    <a
                      className="button button--primary"
                      href={deepLinkFor(pairingCode.code)}
                      aria-label="Open the H1Bot app to finish pairing"
                    >
                      <ComputerIcon size={18} />
                      Open the H1Bot app
                    </a>
                  </div>
                  <p className="panel__text inline-actions">
                    <CheckIcon size={16} /> The app completes pairing. This page never redeems the
                    code.
                  </p>
                </>
              ) : null}

              <div className="inline-actions" style={{ marginTop: '16px' }}>
                <button
                  className="button button--ghost"
                  type="button"
                  onClick={() => setMintNonce((value) => value + 1)}
                  disabled={loading}
                >
                  {pairingCode ? 'Get a new code' : 'Try again'}
                </button>
                <a className="button button--quiet" href={hrefFor('account')}>
                  Manage computers
                  <ArrowUpRight size={18} />
                </a>
              </div>

              <p className="field__hint">
                Authorizing a computer never starts a task or gives the app your model key.
              </p>
            </div>
          )}
        </div>
      </div>
    </PageShell>
  )
}
