import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'

export type SignInState =
  | 'idle'
  | 'waiting_for_browser'
  | 'email_unverified'
  | 'pairing'
  | 'success'
  | 'browser_failed'
  | 'timed_out'
  | 'device_limit'
  | 'trial_unavailable'
  | 'offline'
  | 'revoked'

export interface Props {
  readonly state: SignInState
  readonly onContinue: () => void
  readonly onCancel: () => void
  readonly onOpenPageAgain: () => void
  readonly onCopyLink: () => void
  readonly onResendEmail: () => void
  readonly onManageComputers: () => void
  readonly onManagePlan: () => void
  readonly onPairWithCode: () => void
  readonly copied: boolean
  readonly notice?: string | null
}

const TITLE: Readonly<Record<SignInState, string>> = {
  idle: '',
  waiting_for_browser: 'Waiting for the browser',
  email_unverified: 'Check your inbox',
  pairing: 'Waiting for the browser',
  success: 'This computer is paired',
  browser_failed: 'The browser did not open',
  timed_out: 'Sign-in timed out',
  device_limit: 'Too many computers',
  trial_unavailable: 'Trial already used',
  offline: 'You are offline',
  revoked: 'This computer was removed',
}

const STATUS: Readonly<Record<SignInState, string>> = {
  idle: 'Sign-in happens in your browser. This window waits here.',
  waiting_for_browser: 'Waiting for your browser. Finish signing in there, then come back.',
  email_unverified: 'Check your inbox and open the link we sent.',
  pairing: 'Pairing this computer…',
  success: 'This computer is paired.',
  browser_failed: 'The browser did not open. Open the page again, or enter a code.',
  timed_out: 'That took too long. Start again when you are ready.',
  device_limit: 'This account already has the maximum number of computers. Remove one, then try again.',
  trial_unavailable: 'A trial was already used on this account. Choose a plan to continue.',
  offline: 'You are offline. Connect to the internet to sign in for the first time.',
  revoked: 'This computer was removed from your account. Sign in again to keep using H1bot.',
}

const STRIP = ['Local-first', 'Bring your own key', 'Resumes after a crash', 'Asks before it acts'] as const

/**
 * Signed-out screen (design-desktop §7). A full hero, one action that opens the
 * website in the system browser, and a text link for code entry. Once a handoff
 * is in flight the hero gains one glass card with the state and its recovery
 * actions. No panes, no sample workspace.
 */
export function SignInPage(props: Props) {
  const { state } = props
  const active = state !== 'idle'
  const waiting = state === 'waiting_for_browser' || state === 'pairing'
  const canContinue = !waiting && state !== 'success' && state !== 'offline'

  return (
    <div className={`signin${active ? ' signin--active' : ''}`}>
      <header className="signin__head">
        <Logo />
      </header>

      <div className="signin__body">
        <div className="signin__intro">
          <h1 className="signin__title">Your agents. Your keys. Your machine.</h1>
          <p className="signin__lede">
            H1bot runs on this computer, keeps your key local, and asks before it acts.
          </p>

          {active ? null : (
            <div className="signin__actions">
              <button type="button" className="btn btn--primary" onClick={props.onContinue}>
                Continue in browser
                <Icon name="external" size={15} />
              </button>
              <button type="button" className="link-btn" onClick={props.onPairWithCode}>
                Enter a code
              </button>
            </div>
          )}
        </div>

        {active ? (
          <section className="signin__panel" aria-labelledby="signin-title">
            <h2 id="signin-title" className="signin__panel-title">
              {TITLE[state]}
            </h2>
            <p className="signin__status" role="status">
              {waiting ? <span className="spinner" aria-hidden="true" /> : null}
              {STATUS[state]}
            </p>

            {props.notice === undefined || props.notice === null ? null : (
              <p className="signin__notice" role="status">
                <Icon name="check" size={13} />
                {props.notice}
              </p>
            )}

            {state === 'waiting_for_browser' ? (
              <div className="signin__links">
                <button type="button" className="link-btn" onClick={props.onOpenPageAgain}>
                  Open the page again
                </button>
                <button type="button" className="link-btn" onClick={props.onCopyLink}>
                  {props.copied ? 'Link copied' : 'Copy sign-in link'}
                </button>
              </div>
            ) : null}

            {state === 'email_unverified' ? (
              <button type="button" className="link-btn" onClick={props.onResendEmail}>
                Resend email
              </button>
            ) : null}

            {state === 'device_limit' ? (
              <button type="button" className="link-btn" onClick={props.onManageComputers}>
                Manage computers
              </button>
            ) : null}

            {state === 'trial_unavailable' ? (
              <button type="button" className="link-btn" onClick={props.onManagePlan}>
                Manage plan
              </button>
            ) : null}

            {state === 'browser_failed' ? (
              <button type="button" className="link-btn" onClick={props.onCopyLink}>
                {props.copied ? 'Link copied' : 'Copy sign-in link'}
              </button>
            ) : null}

            <div className="signin__panel-actions">
              {canContinue ? (
                <button type="button" className="btn btn--primary" onClick={props.onContinue}>
                  {state === 'revoked' ? 'Sign in again' : 'Continue in browser'}
                </button>
              ) : null}
              {waiting || state === 'email_unverified' || state === 'browser_failed' ? (
                <button type="button" className="btn btn--ghost" onClick={props.onCancel}>
                  Cancel
                </button>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>

      <ul className="signin__strip" aria-label="What H1bot does">
        {STRIP.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  )
}
