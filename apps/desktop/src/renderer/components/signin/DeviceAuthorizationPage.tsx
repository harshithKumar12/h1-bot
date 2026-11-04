import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'
import { TrafficLights } from '../ui/TrafficLights'
import type { WindowControls } from '../window/WindowShell'

export type DeviceState = 'preparing' | 'waiting' | 'approved' | 'expired' | 'unavailable'

export interface Props {
  readonly code: string | null
  readonly state: DeviceState
  readonly copied: boolean
  readonly onCopyCode: () => void
  readonly onOpenPage: () => void
  readonly onApprove: () => void
  readonly onOpenWorkspace: () => void
  readonly onNewCode: () => void
  readonly onBack: () => void
  readonly controls?: WindowControls
}

const STATUS: Readonly<Record<DeviceState, string>> = {
  preparing: 'Creating a single-use code...',
  waiting: 'Waiting for approval in your browser. This window updates by itself.',
  approved: 'This computer is paired. Opening your workspace...',
  expired: 'This code expired. Get a new code and try again.',
  unavailable: 'Could not reach the pairing service. Check your connection and try again.',
}

export function DeviceAuthorizationPage(props: Props) {
  const { state } = props
  return (
    <div className="signin">
      <div className="scene" aria-hidden="true">
        <span className="scene__figure" />
      </div>
      <div className="flutes-blur" aria-hidden="true" />
      <div className="flutes-light" aria-hidden="true" />

      {props.controls === undefined ? null : (
        <div className="device__controls">
          <TrafficLights controls={props.controls} floating />
        </div>
      )}

      <div className="signin__content signin__content--center">
        <section className="device glass glass--text" aria-labelledby="device-title">
          <Logo />
          <h1 id="device-title" className="device__title">
            Pair this computer
          </h1>
          <p className="device__text">
            Open the pairing page in your browser and enter this code. It is single use and expires
            automatically; get a new one if it runs out.
          </p>

          <p
            className="device__code"
            aria-label={
              props.code === null
                ? 'Pairing code pending'
                : `Pairing code ${props.code.split('').join(' ')}`
            }
          >
            {props.code ?? '•••-•••'}
          </p>

          <ol className="steps" aria-label="Pairing progress">
            <li
              className={`step step--${
                state === 'waiting' || state === 'preparing' ? 'active' : 'done'
              }`}
            >
              <span className="step__marker" aria-hidden="true">
                {state === 'waiting' || state === 'preparing' ? (
                  <span className="step__pulse" />
                ) : (
                  <Icon name="check" size={13} />
                )}
              </span>
              <span className="step__label">Open the pairing page in your browser.</span>
            </li>
            <li className={`step step--${state === 'expired' ? 'pending' : state === 'approved' ? 'done' : 'pending'}`}>
              <span className="step__marker" aria-hidden="true">
                {state === 'approved' ? <Icon name="check" size={13} /> : <span className="step__number">2</span>}
              </span>
              <span className="step__label">Approve this computer in your account.</span>
            </li>
          </ol>

          <p className="signin__status" role="status">
            {STATUS[state]}
          </p>

          <div className="device__actions">
            <button
              type="button"
              className="btn btn--ghost"
              onClick={props.onCopyCode}
              disabled={props.code === null}
            >
              {props.copied ? 'Code copied' : 'Copy code'}
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={props.onOpenPage}
              disabled={props.code === null}
            >
              Open the browser page
              <Icon name="external" size={14} />
            </button>
          </div>

          {state === 'waiting' ? (
            <button type="button" className="btn btn--white btn--wide" onClick={props.onApprove}>
              I approved it
            </button>
          ) : null}
          {state === 'approved' ? (
            <button type="button" className="btn btn--white btn--wide" onClick={props.onOpenWorkspace}>
              Open workspace
            </button>
          ) : null}
          {state === 'expired' ? (
            <button type="button" className="btn btn--white btn--wide" onClick={props.onNewCode}>
              Get a new code
            </button>
          ) : null}
          {state === 'unavailable' ? (
            <button type="button" className="btn btn--white btn--wide" onClick={props.onNewCode}>
              Try again
            </button>
          ) : null}

          <div className="signin__foot">
            <button type="button" className="link-btn" onClick={props.onBack}>
              Back to sign in
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
