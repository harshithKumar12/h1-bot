import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'
import { TrafficLights } from '../ui/TrafficLights'
import type { WindowControls } from '../window/WindowShell'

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
  readonly controls?: WindowControls
}

const STATUS: Readonly<Record<SignInState, string>> = {
  idle: 'Sign-in happens in your browser. This window waits here.',
  waiting_for_browser: 'Waiting for your browser. Finish signing in there, then come back.',
  email_unverified: 'Check your inbox and open the link we sent.',
  pairing: 'Pairing this computer…',
  success: 'This computer is paired.',
  browser_failed: 'The browser did not open. Open the page again, or pair with a code.',
  timed_out: 'That took too long. Start again when you are ready.',
  device_limit: 'This account already has the maximum number of computers. Remove one, then try again.',
  trial_unavailable: 'A trial was already used on this account. Choose a plan to continue.',
  offline: 'You are offline. Connect to the internet to sign in for the first time.',
}

/**
 * Signed-out screen. One action opens the website in the system browser; the
 * pairing fallback is a link, not a second flow. No decorative scene, no
 * progress animation the app cannot observe.
 */
export function SignInPage(props: Props) {
  const { state } = props
  const waiting = state === 'waiting_for_browser' || state === 'pairing'
  const disabled = waiting || state === 'success' || state === 'offline'
  const buttonLabel =
    state === 'waiting_for_browser'
      ? 'Waiting for browser'
      : state === 'pairing'
        ? 'Pairing this computer'
        : state === 'success'
          ? 'Paired'
          : 'Sign in with H1bot'

  return (
    <div className="signin">
      <header className="signin__head">
        <Logo />
        <span className="signin__head-spacer" />
        {props.controls === undefined ? null : <TrafficLights controls={props.controls} floating />}
      </header>

      <div className="signin__center">
        <section className="signin__panel" aria-labelledby="signin-title">
          <h1 id="signin-title" className="signin__panel-title">
            Sign in to H1bot
          </h1>
          <p className="signin__paragraph">
            Sign-in opens your browser. Coming back pairs this computer and loads your plan.
          </p>

          <button
            type="button"
            className="btn btn--primary btn--wide"
            onClick={props.onContinue}
            disabled={disabled}
            aria-describedby="signin-status"
          >
            {waiting ? <span className="spinner" aria-hidden="true" /> : null}
            {buttonLabel}
            {state === 'idle' || state === 'browser_failed' || state === 'timed_out' ? (
              <Icon name="external" size={15} />
            ) : null}
          </button>

          <p id="signin-status" className="signin__status" role="status">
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
              <button type="button" className="link-btn" onClick={props.onCancel}>
                Cancel
              </button>
            </div>
          ) : null}

          {state === 'email_unverified' ? (
            <div className="signin__links">
              <button type="button" className="link-btn" onClick={props.onResendEmail}>
                Resend email
              </button>
            </div>
          ) : null}

          {state === 'device_limit' ? (
            <div className="signin__links">
              <button type="button" className="link-btn" onClick={props.onManageComputers}>
                Manage computers
              </button>
            </div>
          ) : null}

          {state === 'trial_unavailable' ? (
            <div className="signin__links">
              <button type="button" className="link-btn" onClick={props.onManagePlan}>
                Manage plan
              </button>
            </div>
          ) : null}

          {state === 'browser_failed' ? (
            <div className="signin__links">
              <button type="button" className="link-btn" onClick={props.onCopyLink}>
                {props.copied ? 'Link copied' : 'Copy sign-in link'}
              </button>
            </div>
          ) : null}

          {state === 'offline' ? null : (
            <div className="signin__foot">
              <span>Have a pairing code?</span>
              <button type="button" className="link-btn" onClick={props.onPairWithCode}>
                Pair with a code
              </button>
            </div>
          )}

          <p className="signin__note">
            10-day free trial. Your model key stays on this computer.
          </p>
        </section>
      </div>
    </div>
  )
}
