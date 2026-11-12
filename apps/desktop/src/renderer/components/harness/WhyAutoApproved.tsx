import type { PolicyDecisionRecord } from '@h1bot/contracts'
import type { HarnessAuditRecord } from '../../data/harness'
import { formatDateTime } from '../../lib/format'
import { auditFacts, decisionSummary, TIER_LABELS, tierNumber } from '../../lib/harness'
import { Icon } from '../ui/Icon'

export interface WhyAutoApprovedProps {
  readonly call: { readonly tool: string; readonly argsHash?: string } | null
  readonly record: PolicyDecisionRecord | null
  readonly audit: readonly HarnessAuditRecord[]
  readonly emptyText?: string
}

function verdictTone(record: PolicyDecisionRecord): string {
  if (record.decision === 'block') return 'chip--danger'
  if (record.decision === 'ask') return 'chip--needs'
  return 'chip--live'
}

function explanation(record: PolicyDecisionRecord): string {
  if (record.decision === 'allow') {
    return record.autoApproved
      ? 'Nothing asked because the policy allowed this call automatically.'
      : 'The policy allowed this call. A standing approval or a person covered it.'
  }
  if (record.decision === 'ask') {
    return record.outcome === undefined
      ? 'This call was sent to a person and is waiting for an answer.'
      : `This call asked a person and was ${record.outcome}.`
  }
  return 'The policy blocked this call, so it never ran.'
}

/**
 * "Why was this auto-approved?" (HX10). One tool call, its verdict and tier,
 * the reason the policy recorded, and the audit rows that back it up.
 */
export function WhyAutoApproved({
  call,
  record,
  audit,
  emptyText = 'No policy decision is recorded for this task yet.',
}: WhyAutoApprovedProps) {
  return (
    <section className="harness-section" aria-labelledby="harness-why-title">
      <div className="harness-section__head">
        <h3 id="harness-why-title" className="harness-section__title">
          Why nothing asked
        </h3>
      </div>

      {call === null ? (
        <p className="harness-section__lead">Pick a recorded tool call to see its verdict.</p>
      ) : (
        <dl className="harness-facts">
          <div>
            <dt>Tool</dt>
            <dd>
              <code>{call.tool}</code>
            </dd>
          </div>
          {call.argsHash === undefined ? null : (
            <div>
              <dt>Arguments hash</dt>
              <dd>
                <code className="harness-hash">{call.argsHash}</code>
              </dd>
            </div>
          )}
        </dl>
      )}

      {record === null ? (
        <div className="pane-empty">
          <p className="pane-empty__title">No verdict to show</p>
          <p className="pane-empty__text">{emptyText}</p>
        </div>
      ) : (
        <>
          <div className="harness-verdict">
            <span className={`chip chip--sm ${verdictTone(record)}`}>
              <Icon
                name={record.decision === 'block' ? 'lock' : record.decision === 'ask' ? 'alert' : 'check'}
                size={12}
              />
              {decisionSummary(record)}
            </span>
            <span className="chip chip--sm">
              {`Tier ${tierNumber(record.tier)} · ${TIER_LABELS[record.tier]}`}
            </span>
            {record.autoApproved ? <span className="chip chip--sm chip--live">No ask</span> : null}
          </div>

          <p className="harness-section__lead">{explanation(record)}</p>

          <dl className="harness-facts">
            <div>
              <dt>Reason</dt>
              <dd>{record.reason}</dd>
            </div>
            <div>
              <dt>Recorded</dt>
              <dd>{formatDateTime(record.at)}</dd>
            </div>
            {record.approvalId === undefined ? null : (
              <div>
                <dt>Approval</dt>
                <dd>
                  <code className="harness-hash">{record.approvalId}</code>
                </dd>
              </div>
            )}
          </dl>

          <h4 className="harness-section__subtitle">Audit trail</h4>
          {audit.length === 0 ? (
            <p className="harness-section__lead">The runtime recorded no audit rows for this task.</p>
          ) : (
            <ol className="harness-audit">
              {audit.map((row) => {
                const facts = auditFacts(row)
                return (
                  <li key={row.id} className="harness-audit__row">
                    <div className="harness-audit__head">
                      <span className="mono">{row.kind}</span>
                      <span className="harness-audit__time">{formatDateTime(row.at)}</span>
                    </div>
                    {facts.length === 0 ? null : (
                      <p className="harness-audit__facts">
                        {facts.map((fact) => `${fact.label}: ${fact.value}`).join(' · ')}
                      </p>
                    )}
                  </li>
                )
              })}
            </ol>
          )}
        </>
      )}
    </section>
  )
}
