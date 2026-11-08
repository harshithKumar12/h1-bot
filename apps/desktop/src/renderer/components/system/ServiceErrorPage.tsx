import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'

export interface Props {
  readonly reason: string
  readonly detail?: string
  readonly onRetry: () => void
  readonly onExportDiagnostics: () => void
}

/**
 * Blocking startup failure. H1bot refuses to invent a workspace when the local
 * service cannot be reached: the window shows why, offers a retry, and can
 * export a secret-free bundle for support.
 */
export function ServiceErrorPage({ reason, detail, onRetry, onExportDiagnostics }: Props) {
  return (
    <div className="service-error" role="alert">
      <div className="service-error__panel">
        <Logo size="sm" />
        <h1 className="service-error__title">H1bot can’t reach its local service</h1>
        <p className="service-error__text">{reason}</p>
        <p className="service-error__text">
          Nothing is being shown from a sample workspace. Your bots and task history are still on this computer.
        </p>
        {detail === undefined ? null : (
          <p className="service-error__text mono">{detail}</p>
        )}
        <div className="service-error__actions">
          <button type="button" className="btn btn--primary" onClick={onRetry}>
            <Icon name="refresh" size={15} />
            Retry
          </button>
          <button type="button" className="btn btn--ghost" onClick={onExportDiagnostics}>
            <Icon name="file" size={15} />
            Export diagnostics
          </button>
        </div>
      </div>
    </div>
  )
}
