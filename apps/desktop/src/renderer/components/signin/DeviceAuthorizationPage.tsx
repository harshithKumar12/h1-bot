import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'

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
}

const STATUS: Readonly<Record<DeviceState, string>> = {
  preparing: 'Creating a single-use code…',
  waiting: 'Waiting for approval in your browser. This window updates by itself.',
  approved: 'This computer is paired. Opening your workspace…',
  expired: 'This code expired. Get a new code and try again.',
  unavailable: 'Could not reach the pairing service. Check your connection and try again.',
}

/**
 * Pairing screen (design-desktop §7): one glass card over the hero background.
 * The window chrome lives in `WindowShell`, so this page draws no traffic lights
 * and no caption buttons of its own.
 */
export function DeviceAuthorizationPage(props: Props) {
  const { state } = props
  const waiting = state === 'waiting' || state === 'preparing'

  return (
    <div className="signin signin--device">
      <header className="signin__head">
        <Logo />
      </header>

      <div className="signin__center">
        <section className="device glass-card" aria-labelledby="device-title">
          <h1 id="device-title" className="device__title">
            Pair this computer
          </h1>
          <p className="device__text">
            Open the pairing page in your browser and enter this code. It is single use and expires automatically.
          </p>

          <p
            className="device__code"
            aria-label={props.code === null ? 'Pairing code pending' : `Pairing code ${props.code.split('').join(' ')}`}
          >
            {props.code ?? '•••-•••'}
          </p>

          <p className="signin__status" role="status">
            {waiting ? <span className="spinner" aria-hidden="true" /> : null}
            {STATUS[state]}
          </p>

          <div className="device__actions">
            <button
              type="button"
              className="btn btn--glass"
              onClick={props.onCopyCode}
              disabled={props.code === null}
            >
              {props.copied ? 'Code copied' : 'Copy code'}
            </button>
            <button
              type="button"
              className="btn btn--glass"
              onClick={props.onOpenPage}
              disabled={props.code === null}
            >
              Open the browser page
              <Icon name="external" size={14} />
            </button>
          </div>

          {state === 'waiting' ? (
            <button type="button" className="btn btn--primary btn--wide" onClick={props.onApprove}>
              I approved it
            </button>
          ) : null}
          {state === 'approved' ? (
            <button type="button" className="btn btn--primary btn--wide" onClick={props.onOpenWorkspace}>
              Open workspace
            </button>
          ) : null}
          {state === 'expired' ? (
            <button type="button" className="btn btn--primary btn--wide" onClick={props.onNewCode}>
              Get a new code
            </button>
          ) : null}
          {state === 'unavailable' ? (
            <button type="button" className="btn btn--primary btn--wide" onClick={props.onNewCode}>
              Try again
            </button>
          ) : null}

          <div className="signin__foot">
            <button type="button" className="link-btn" onClick={props.onBack}>
              Cancel
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
