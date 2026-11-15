import type { ApprovalOutcome } from '@h1bot/contracts'
import type { ApprovalRow } from '../../data/types'
import { formatTime } from '../../lib/format'
import { Icon } from '../ui/Icon'

export interface Props {
  readonly row: ApprovalRow
  readonly busy: boolean
  readonly onDecision: (row: ApprovalRow, outcome: ApprovalOutcome) => void
}

export function ApprovalCard({ row, busy, onDecision }: Props) {
  if (row.outcome === undefined && row.expired === true) {
    return (
      <div className="approval approval--settled approval--rejected" role="status">
        <Icon name="close" size={15} />
        <p>Expired at {formatTime(row.decidedAt ?? row.expiresAt ?? row.ts)}</p>
      </div>
    )
  }

  if (row.outcome !== undefined) {
    const approved = row.outcome === 'approved'
    return (
      <div className={`approval approval--settled${approved ? '' : ' approval--rejected'}`} role="status">
        <Icon name={approved ? 'check' : 'close'} size={15} />
        <p>
          {approved ? 'Approved' : 'Rejected'} at {formatTime(row.decidedAt ?? row.ts)}
        </p>
      </div>
    )
  }

  return (
    <section className="approval" aria-label="Approval needed">
      <header className="approval__head">
        <Icon name="alert" size={16} />
        <span>Approval needed</span>
        <span className="approval__time">{formatTime(row.ts)}</span>
      </header>

      <p className="approval__lead">This step needs your decision before it runs.</p>
      <pre className="code" aria-label="Exact operation">
        <code>{row.operation}</code>
      </pre>

      <dl className="approval__facts">
        <div>
          <dt>Runs in</dt>
          <dd className="mono">{row.workspaceDir}</dd>
        </div>
        <div>
          <dt>Why it needs approval</dt>
          <dd>{row.reason}</dd>
        </div>
      </dl>

      <div className="approval__actions">
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={busy}
          onClick={() => onDecision(row, 'approved')}
        >
          <Icon name="check" size={15} />
          Approve
        </button>
        <button
          type="button"
          className="btn btn--glass btn--sm"
          disabled={busy}
          onClick={() => onDecision(row, 'rejected')}
        >
          <Icon name="close" size={15} />
          Reject
        </button>
      </div>
    </section>
  )
}
