import { useEffect, useState, type FormEvent } from 'react'
import { PageShell } from '../components/PageShell'
import { AuthForm } from '../components/AuthForm'
import { Field } from '../components/Field'
import { ArrowUpRight, CheckIcon, ComputerIcon, SpinnerIcon } from '../components/icons'
import { api, ApiError } from '../api'
import type { Device, PairingCode } from '../api/generated/types'
import { detectFromBrowser } from '../platform'
import { hrefFor } from '../router'
import { setSession, useSession } from '../session'

export interface Props {
  /** The pairing code from `#/device/:code`, when the app supplied one. */
  readonly code?: string
}

const PLATFORM_OPTIONS = [
  { value: 'windows', label: 'Windows' },
  { value: 'macos', label: 'macOS' },
  { value: 'linux', label: 'Linux' },
] as const

type PairPlatform = (typeof PLATFORM_OPTIONS)[number]['value']

function defaultPlatform(): PairPlatform {
  const detected = detectFromBrowser()
  return detected.platform === 'macos' ? 'macos' : 'windows'
}

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
})

function formatExpiry(epochMs: number): string {
  return TIME_FORMAT.format(new Date(epochMs))
}

/**
 * W7: the device authorization page. The signed-in user mints a single-use code
 * here with `POST /devices/pairing-codes` and types it into the desktop app,
 * which redeems it with `POST /device/pair`. When the address already carries a
 * code (`#/device/:code`) the page redeems that one instead.
 *
 * This authorizes a computer to use the account. It does not start, resume or
 * approve anything that runs: those actions belong to the app, not the site.
 */
export function DevicePage({ code }: Props) {
  const session = useSession()
  const [deviceName, setDeviceName] = useState('This computer')
  const [platform, setPlatform] = useState<PairPlatform>(defaultPlatform)
  const [pairing, setPairing] = useState(false)
  const [paired, setPaired] = useState<Device | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [pairingCode, setPairingCode] = useState<PairingCode | null>(null)
  const [codeLoading, setCodeLoading] = useState(false)
  const [codeError, setCodeError] = useState<string | null>(null)
  const [mintNonce, setMintNonce] = useState(0)

  const activeCode = code?.trim() ?? ''

  useEffect(() => {
    if (!session || activeCode) {
      setPairingCode(null)
      return
    }
    let active = true
    setCodeLoading(true)
    api
      .createPairingCode()
      .then((created) => {
        if (!active) return
        setPairingCode(created)
        setCodeError(null)
      })
      .catch(() => {
        if (active) setCodeError('A pairing code could not be created. Try again.')
      })
      .finally(() => {
        if (active) setCodeLoading(false)
      })
    return () => {
      active = false
    }
  }, [session, activeCode, mintNonce])

  async function handleAuthorize(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setError(null)
    setPairing(true)
    try {
      const device = await api.pairDevice({
        code: activeCode,
        deviceName: deviceName.trim() || 'This computer',
        platform,
      })
      setPaired(device)
    } catch (caught) {
      if (caught instanceof ApiError) {
        setError(caught.message)
      } else {
        setError('That code could not be used. Open the app and start again.')
      }
    } finally {
      setPairing(false)
    }
  }

  return (
    <PageShell>
      <div className="device-page">
        <div className="auth__aside">
          <h1 className="auth__aside-title">Authorize this computer.</h1>
          <p className="auth__aside-text">
            Get a short code here, then type it into the H1Bot app on the computer you want to
            authorize. The code works once and links that computer to your account.
          </p>

          {activeCode ? (
            <p className="code-display" aria-label={`Pairing code ${activeCode}`}>
              {activeCode}
            </p>
          ) : null}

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
              <span>Type it into the app on that computer. It pairs itself.</span>
            </li>
          </ol>
        </div>

        <div className="auth__panel glass glass--text">
          {paired ? (
            <div className="stack">
              <h2 className="auth__title">Computer authorized</h2>
              <p className="panel__text">
                <span className="inline-actions">
                  <CheckIcon size={16} /> {paired.name}
                </span>{' '}
                is now linked to your account. Go back to the app — it should move past the sign-in
                screen on its own.
              </p>
              <div className="inline-actions">
                <a className="button button--primary" href={hrefFor('account')}>
                  Manage computers
                  <ArrowUpRight size={18} />
                </a>
                <a className="button button--quiet" href={hrefFor('docs')}>
                  Read the setup docs
                </a>
              </div>
            </div>
          ) : !session ? (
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
          ) : activeCode ? (
            <form className="form" onSubmit={handleAuthorize} noValidate>
              <h2 className="auth__title">Approve this computer</h2>

              {error ? (
                <p className="notice notice--error" role="alert">
                  {error}
                  {error.toLowerCase().includes('maximum number of computers') ? (
                    <>
                      {' '}
                      <a href={hrefFor('account')}>Remove a computer</a> and try again.
                    </>
                  ) : null}
                </p>
              ) : null}

              <Field
                id="device-name"
                label="Computer name"
                value={deviceName}
                onChange={setDeviceName}
                hint="This is how the computer appears on your account."
                required
              />

              <div className="field">
                <label className="field__label" htmlFor="device-platform">
                  Platform
                </label>
                <select
                  className="field__input"
                  id="device-platform"
                  value={platform}
                  onChange={(event) => setPlatform(event.target.value as PairPlatform)}
                >
                  {PLATFORM_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <button className="button button--primary button--block" type="submit" disabled={pairing}>
                {pairing ? <SpinnerIcon size={18} className="spin" /> : <ComputerIcon size={18} />}
                {pairing ? 'Pairing this computer…' : 'Authorize this computer'}
              </button>

              <p className="field__hint">
                The code is single-use. Authorizing a computer never starts a task or gives the app
                your model key.
              </p>
            </form>
          ) : (
            <div className="stack">
              <h2 className="auth__title">Your pairing code</h2>

              {codeLoading ? (
                <p className="panel__text">
                  <SpinnerIcon size={18} className="spin" /> Creating a one-time code…
                </p>
              ) : codeError ? (
                <p className="notice notice--error" role="alert">
                  {codeError}
                </p>
              ) : pairingCode ? (
                <>
                  <p className="code-display" aria-label={`Pairing code ${pairingCode.code}`}>
                    {pairingCode.code}
                  </p>
                  <p className="panel__text">
                    Type this into the H1Bot app on the computer you want to authorize. It works
                    once and expires at {formatExpiry(pairingCode.expiresAt)}.
                  </p>
                </>
              ) : null}

              <div className="inline-actions" style={{ marginTop: '16px' }}>
                <button
                  className="button button--ghost"
                  type="button"
                  onClick={() => setMintNonce((value) => value + 1)}
                  disabled={codeLoading}
                >
                  {pairingCode ? 'Get a new code' : 'Try again'}
                </button>
                <a className="button button--quiet" href={hrefFor('account')}>
                  Manage computers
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
