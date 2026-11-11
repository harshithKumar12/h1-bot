import type { ApprovalOutcome, ApprovalRequestRecord } from '@h1bot/contracts'
import { relativeTime } from '../../lib/format'
import {
  deadlineText,
  isOpen,
  keyArgs,
  statusLabel,
  TIER_LABELS,
  tierNumber,
} from '../../lib/harness'
import { Icon } from '../ui/Icon'

export interface ApprovalInboxProps {
  readonly requests: readonly ApprovalRequestRecord[]
  readonly now: number
  readonly busyId?: string | null
  readonly disabled?: boolean
  readonly error?: string | null
  readonly onDecide: (request: ApprovalRequestRecord, outcome: ApprovalOutcome) => void
}

function tierClass(tier: ApprovalRequestRecord['tier']): string {
  const number = tierNumber(tier)
  if (number >= 3) return 'chip--danger'
  if (number === 2) return 'chip--needs'
  return ''
}

function waitingOn(request: ApprovalRequestRecord): string {
  return request.status === 'escalated'
    ? 'A human on the escalation channel'
    : 'You, at this computer'
}

function RequestRow({
  request,
  now,
  busy,
  disabled,
  onDecide,
}: {
  request: ApprovalRequestRecord
  now: number
  busy: boolean
  disabled: boolean
  onDecide: ApprovalInboxProps['onDecide']
}) {
  const open = isOpen(request)
  const escalated = request.status === 'escalated'
  const args = keyArgs(request.args)

  return (
    <li
      className={`harness-card harness-card--ask${escalated ? ' harness-card--escalated' : ''}`}
      aria-busy={busy || undefined}
    >
      <div className="harness-card__top">
        <span className={`chip chip--sm ${tierClass(request.tier)}`}>
          {`Tier ${tierNumber(request.tier)} · ${TIER_LABELS[request.tier]}`}
        </span>
        {escalated ? (
          <span className="chip chip--sm chip--needs">
            <Icon name="alert" size={12} />
            Escalated
          </span>
        ) : null}
        {request.mandatory ? <span className="chip chip--sm">Always asks</span> : null}
        <span className="harness-card__age">{relativeTime(request.createdAt, now)}</span>
      </div>

      <p className="harness-card__summary">{request.riskSummary}</p>
      <p className="harness-card__outcome">
        <span className="harness-card__outcome-label">If approved</span>
        {request.proposedOutcome}
      </p>

      <dl className="harness-facts">
        <div>
          <dt>Tool</dt>
          <dd>
            <code>{request.tool}</code>
          </dd>
        </div>
        {args.map((arg) => (
          <div key={arg.key}>
            <dt>{arg.key}</dt>
            <dd>
              <code>{arg.value}</code>
            </dd>
          </div>
        ))}
        <div>
          <dt>Waits on</dt>
          <dd>{waitingOn(request)}</dd>
        </div>
        <div>
          <dt>Deadline</dt>
          <dd>{deadlineText(request, now)}</dd>
        </div>
      </dl>

      {escalated ? (
        <p className="harness-card__urgent" role="note">
          Escalated because the first ask went unanswered. Nothing is approved yet.
        </p>
      ) : null}

      {open ? (
        <div className="harness-card__actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={busy || disabled}
            aria-label={`Approve ${request.tool}`}
            onClick={() => onDecide(request, 'approved')}
          >
            <Icon name="check" size={14} />
            Approve
          </button>
          <button
            type="button"
            className="btn btn--glass btn--sm"
            disabled={busy || disabled}
            aria-label={`Reject ${request.tool}`}
            onClick={() => onDecide(request, 'rejected')}
          >
            <Icon name="close" size={14} />
            Reject
          </button>
          {busy ? <span className="harness-card__busy">Saving…</span> : null}
        </div>
      ) : (
        <p className="harness-card__settled" role="status">
          <Icon name={request.status === 'approved' ? 'check' : 'close'} size={14} />
          {statusLabel(request.status)}
          {request.decidedBy === undefined ? '' : ` · ${request.decidedBy}`}
        </p>
      )}
    </li>
  )
}

/**
 * Durable approval queue (HX2/HX4). Rows survive a restart, so the queue is
 * read from the record, not from a live prompt. An escalated row stays open and
 * is styled as urgent, never as approved.
 */
export function ApprovalInbox({
  requests,
  now,
  busyId = null,
  disabled = false,
  error = null,
  onDecide,
}: ApprovalInboxProps) {
  const waiting = requests.filter((request) => isOpen(request)).length

  return (
    <section className="harness-section" aria-labelledby="harness-inbox-title">
      <div className="harness-section__head">
        <h3 id="harness-inbox-title" className="harness-section__title">
          Approval queue
        </h3>
        <span className={`chip chip--sm${waiting > 0 ? ' chip--needs' : ''}`}>
          {waiting === 1 ? '1 waiting' : `${waiting} waiting`}
        </span>
      </div>
      <p className="harness-section__lead">
        Each row is saved on this computer and waits until a person decides. Closing the window does not
        answer it.
      </p>

      {error === null ? null : (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      {requests.length === 0 ? (
        <div className="pane-empty">
          <p className="pane-empty__title">Nothing is waiting</p>
          <p className="pane-empty__text">
            A request appears here when a step needs a person. Auto-approved steps do not.
          </p>
        </div>
      ) : (
        <ul className="harness-list">
          {requests.map((request) => (
            <RequestRow
              key={request.id}
              request={request}
              now={now}
              busy={busyId === request.id}
              disabled={disabled}
              onDecide={onDecide}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
