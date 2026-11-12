import type { ApprovalOutcome, ApprovalRequestRecord } from '@h1bot/contracts'
import { isOpen, openRequests, TIER_LABELS, tierNumber } from '../../lib/harness'
import { Icon } from '../ui/Icon'

export interface ApprovalBundleProps {
  readonly bundleId: string
  readonly requests: readonly ApprovalRequestRecord[]
  readonly busy?: boolean
  readonly disabled?: boolean
  readonly error?: string | null
  readonly onApproveAll: (requests: readonly ApprovalRequestRecord[]) => void
  readonly onDecide: (request: ApprovalRequestRecord, outcome: ApprovalOutcome) => void
}

function BundleRow({
  request,
  busy,
  disabled,
  onDecide,
}: {
  request: ApprovalRequestRecord
  busy: boolean
  disabled: boolean
  onDecide: ApprovalBundleProps['onDecide']
}) {
  const open = isOpen(request)
  return (
    <li className="harness-card harness-card--compact">
      <div className="harness-card__top">
        <span className={`chip chip--sm${tierNumber(request.tier) >= 2 ? ' chip--needs' : ''}`}>
          {`Tier ${tierNumber(request.tier)} · ${TIER_LABELS[request.tier]}`}
        </span>
        <span className="harness-card__name">{request.tool}</span>
        <span className={`chip chip--sm${request.status === 'approved' ? ' chip--live' : ''}`}>
          {request.status === 'escalated' ? 'Still waiting' : request.status === 'pending' ? 'Open' : request.status}
        </span>
      </div>
      <p className="harness-card__summary">{request.riskSummary}</p>
      <p className="harness-card__outcome">
        <span className="harness-card__outcome-label">If approved</span>
        {request.proposedOutcome}
      </p>
      {open ? (
        <div className="harness-card__actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={busy || disabled}
            aria-label={`Approve ${request.tool} from this bundle`}
            onClick={() => onDecide(request, 'approved')}
          >
            <Icon name="check" size={14} />
            Approve
          </button>
          <button
            type="button"
            className="btn btn--glass btn--sm"
            disabled={busy || disabled}
            aria-label={`Reject ${request.tool} from this bundle`}
            onClick={() => onDecide(request, 'rejected')}
          >
            <Icon name="close" size={14} />
            Reject
          </button>
        </div>
      ) : null}
    </li>
  )
}

/**
 * Pre-flight approval bundle (HX4). Every ask prepared for a task sits in one
 * place, so a person can answer them together before the task starts.
 *
 * The note matters: this screen is not a live wait. A decision is stored on each
 * request; nothing here is a running task blocked on the window.
 */
export function ApprovalBundle({
  bundleId,
  requests,
  busy = false,
  disabled = false,
  error = null,
  onApproveAll,
  onDecide,
}: ApprovalBundleProps) {
  const open = openRequests(requests)

  return (
    <section className="harness-section" aria-labelledby={`harness-bundle-${bundleId}`}>
      <div className="harness-section__head">
        <h3 id={`harness-bundle-${bundleId}`} className="harness-section__title">
          Pre-flight bundle
        </h3>
        <span className="chip chip--sm">
          {requests.length === 1 ? '1 ask' : `${requests.length} asks`}
        </span>
      </div>

      <p className="harness-note" role="note">
        <Icon name="clock" size={14} />
        These asks were collected before the task ran. A decision here is saved against each request; it
        is not a live wait for a running task.
      </p>

      {error === null ? null : (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      {requests.length === 0 ? (
        <div className="pane-empty">
          <p className="pane-empty__title">No asks in this bundle</p>
          <p className="pane-empty__text">The task did not prepare anything that needed a person.</p>
        </div>
      ) : (
        <>
          <div className="harness-section__actions">
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={open.length === 0 || busy || disabled}
              onClick={() => onApproveAll(open)}
            >
              <Icon name="check" size={14} />
              {open.length === 0
                ? 'All asks decided'
                : `Approve all ${open.length === 1 ? 'visible ask' : `${open.length} visible asks`}`}
            </button>
            {busy ? <span className="harness-card__busy">Saving…</span> : null}
          </div>
          <ul className="harness-list">
            {requests.map((request) => (
              <BundleRow
                key={request.id}
                request={request}
                busy={busy}
                disabled={disabled}
                onDecide={onDecide}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
