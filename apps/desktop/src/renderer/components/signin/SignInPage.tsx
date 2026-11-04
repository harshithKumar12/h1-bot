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

type StepStatus = 'pending' | 'active' | 'done'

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
  idle: 'Ready when you are. Sign-in happens in your browser.',
  waiting_for_browser: 'Waiting for your browser. This window updates by itself.',
  email_unverified: 'Check your inbox and select the link we sent. This page updates by itself.',
  pairing: 'Pairing this computer...',
  success: "You're in",
  browser_failed: "We couldn't open your browser. Copy the link and paste it into one.",
  timed_out: 'That took too long. Start again.',
  device_limit: 'This account already has the maximum number of computers. Remove one, then try again.',
  trial_unavailable: 'A trial was already used on this account. Choose a plan to continue.',
  offline: "You're offline. Connect to the internet to sign in for the first time.",
}

function stepsFor(state: SignInState): readonly [StepStatus, StepStatus, StepStatus] {
  switch (state) {
    case 'idle':
    case 'browser_failed':
    case 'timed_out':
    case 'device_limit':
    case 'trial_unavailable':
    case 'offline':
      return ['pending', 'pending', 'pending']
    case 'waiting_for_browser':
      return ['active', 'pending', 'pending']
    case 'email_unverified':
      return ['done', 'active', 'pending']
    case 'pairing':
      return ['done', 'done', 'active']
    case 'success':
      return ['done', 'done', 'done']
  }
}

const STEP_LABELS = [
  'Sign in or create an account in your browser.',
  'Verify your email.',
  'This computer is paired with your account.',
] as const

function Steps({ state }: { state: SignInState }) {
  const statuses = stepsFor(state)
  return (
    <ol className="steps" aria-label="Sign-in progress">
      {STEP_LABELS.map((label, index) => {
        const status = statuses[index] ?? 'pending'
        return (
          <li key={label} className={`step step--${status}`}>
            <span className="step__marker" aria-hidden="true">
              {status === 'done' ? (
                <Icon name="check" size={13} />
              ) : status === 'active' ? (
                <span className="step__pulse" />
              ) : (
                <span className="step__number">{index + 1}</span>
              )}
            </span>
            <span className="step__label">
              {label}
              <span className="visually-hidden">
                {status === 'done' ? ' (done)' : status === 'active' ? ' (in progress)' : ' (pending)'}
              </span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function SignInPage(props: Props) {
  const { state } = props
  const busy = state === 'waiting_for_browser' || state === 'pairing' || state === 'success'
  const disabled = busy || state === 'offline'
  const buttonLabel =
    state === 'waiting_for_browser'
      ? 'Waiting for browser'
      : state === 'pairing'
        ? 'Pairing this computer'
        : state === 'success'
          ? "You're in"
          : 'Continue in browser'

  return (
    <div className="signin">
      <div className="scene" aria-hidden="true">
        <span className="scene__figure" />
      </div>
      <div className="flutes-blur" aria-hidden="true" />
      <div className="flutes-light" aria-hidden="true" />

      <div className="signin__content">
        <header className="signin__head">
          <Logo />
          <span className="signin__badge">10-day free trial</span>
          <span className="signin__head-spacer" />
          {props.controls === undefined ? null : <TrafficLights controls={props.controls} floating />}
        </header>

        <div className="signin__grid">
          <div className="signin__lede">
            <h1 className="signin__headline">
              Sign in to keep
              <br />
              your agents working.
            </h1>
            <p className="signin__paragraph">
              Sign in opens your browser. When you come back, this computer is paired and your agents are ready.
            </p>
            <p className="signin__note">10-day free trial. Your model key stays on this computer.</p>
          </div>

          <section className="signin__panel glass glass--text" aria-labelledby="signin-title">
            <h2 id="signin-title" className="signin__panel-title">
              Sign in to H1Bot
            </h2>

            <button
              type="button"
              className="btn btn--white btn--wide"
              onClick={props.onContinue}
              disabled={disabled}
              aria-describedby="signin-status"
            >
              {busy ? <span className="spinner" aria-hidden="true" /> : null}
              {buttonLabel}
              {state === 'idle' || state === 'browser_failed' || state === 'timed_out' ? (
                <Icon name="external" size={15} />
              ) : null}
            </button>

            <Steps state={state} />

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
          </section>
        </div>
      </div>
    </div>
  )
}
