import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'

export interface Props {
  readonly reason: string
  /** Defaults to the startup wording; a runtime stop says it is restarting. */
  readonly title?: string
  readonly detail?: string
  readonly onRetry: () => void
  readonly onExportDiagnostics: () => void
}

/**
 * Blocking startup failure (design-desktop §7). H1bot refuses to invent a
 * workspace when the local service cannot be reached: one glass card explains
 * why, offers a retry, and can export a secret-free bundle for support.
 */
export function ServiceErrorPage({ reason, title, detail, onRetry, onExportDiagnostics }: Props) {
  return (
    <div className="service-error" role="alert">
      <div className="service-error__head">
        <Logo />
      </div>
      <div className="service-error__panel glass-card">
        <h1 className="service-error__title">{title ?? 'Can’t reach the local H1bot service'}</h1>
        <p className="service-error__text">{reason}</p>
        <p className="service-error__text">
          Nothing is being shown from a sample workspace. Your bots and task history are still on this computer.
        </p>
        {detail === undefined ? null : <p className="service-error__text mono">{detail}</p>}
        <div className="service-error__actions">
          <button type="button" className="btn btn--primary" onClick={onRetry}>
            <Icon name="refresh" size={15} />
            Retry
          </button>
          <button type="button" className="btn btn--glass" onClick={onExportDiagnostics}>
            <Icon name="file" size={15} />
            Export diagnostics
          </button>
        </div>
      </div>
    </div>
  )
}
