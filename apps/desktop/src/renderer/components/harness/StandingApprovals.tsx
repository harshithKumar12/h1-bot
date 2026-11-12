import type { StandingApprovalRef } from '@h1bot/contracts'
import { formatDuration, TIER_LABELS, tierNumber } from '../../lib/harness'
import { Icon } from '../ui/Icon'

export interface StandingApprovalsProps {
  readonly approvals: readonly StandingApprovalRef[]
  readonly now: number
  readonly busyId?: string | null
  readonly disabled?: boolean
  readonly error?: string | null
  readonly onRevoke: (approval: StandingApprovalRef) => void
}

/**
 * Standing approvals (HX15). They cover one tool with one exact arguments hash,
 * expire and run out of uses. Only the hash is shown; a covered secret is never
 * part of the record the UI receives.
 */
export function StandingApprovals({
  approvals,
  now,
  busyId = null,
  disabled = false,
  error = null,
  onRevoke,
}: StandingApprovalsProps) {
  return (
    <section className="harness-section" aria-labelledby="harness-standing-title">
      <div className="harness-section__head">
        <h3 id="harness-standing-title" className="harness-section__title">
          Standing approvals
        </h3>
        <span className="chip chip--sm">
          {approvals.length === 1 ? '1 approval' : `${approvals.length} approvals`}
        </span>
      </div>
      <p className="harness-section__lead">
        A standing approval covers one tool with one exact set of arguments. Revoking it makes the next
        matching call ask again.
      </p>

      {error === null ? null : (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      {approvals.length === 0 ? (
        <div className="pane-empty">
          <p className="pane-empty__title">No standing approvals</p>
          <p className="pane-empty__text">Every matching call asks a person until one is granted.</p>
        </div>
      ) : (
        <ul className="harness-list">
          {approvals.map((approval) => {
            const usesLeft = Math.max(0, approval.maxUses - approval.uses)
            const left = approval.expiresAt - now
            const expired = left <= 0
            const busy = busyId === approval.id
            return (
              <li key={approval.id} className="harness-card harness-card--compact" aria-busy={busy || undefined}>
                <div className="harness-card__top">
                  <span className="harness-card__name">
                    <code>{approval.tool}</code>
                  </span>
                  <span className={`chip chip--sm${tierNumber(approval.tier) >= 2 ? ' chip--needs' : ''}`}>
                    {`Tier ${tierNumber(approval.tier)} · ${TIER_LABELS[approval.tier]}`}
                  </span>
                  <span className={`chip chip--sm${expired || usesLeft === 0 ? '' : ' chip--live'}`}>
                    {expired ? 'Expired' : usesLeft === 0 ? 'No uses left' : 'Active'}
                  </span>
                </div>

                <dl className="harness-facts">
                  <div>
                    <dt>Arguments hash</dt>
                    <dd>
                      <code className="harness-hash">{approval.argsHash}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Uses left</dt>
                    <dd>
                      {usesLeft} of {approval.maxUses}
                    </dd>
                  </div>
                  <div>
                    <dt>Expiry</dt>
                    <dd>{expired ? 'Expired' : `Expires in ${formatDuration(left)}`}</dd>
                  </div>
                </dl>

                <div className="harness-card__actions">
                  <button
                    type="button"
                    className="btn btn--danger-quiet btn--sm"
                    disabled={busy || disabled}
                    aria-label={`Revoke standing approval for ${approval.tool}`}
                    onClick={() => onRevoke(approval)}
                  >
                    <Icon name="trash" size={14} />
                    {busy ? 'Revoking…' : 'Revoke'}
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
