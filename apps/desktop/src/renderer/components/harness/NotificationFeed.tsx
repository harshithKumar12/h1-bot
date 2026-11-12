import type { NotificationChannel } from '@h1bot/contracts'
import type { HarnessNotice } from '../../data/harness'
import { relativeTime } from '../../lib/format'
import { NOTICE_LABELS } from '../../lib/harness'
import { Icon } from '../ui/Icon'

export interface NotificationFeedProps {
  readonly rows: readonly HarnessNotice[]
  readonly now: number
  readonly checking?: boolean
  readonly error?: string | null
  readonly onCheck?: () => void
}

const CHANNEL_LABELS: Readonly<Record<NotificationChannel, string>> = {
  desktop: 'Desktop',
  inbox: 'Inbox',
  webhook: 'Webhook',
  email: 'Email',
}

const STATUS_LABELS: Readonly<Record<HarnessNotice['status'], string>> = {
  sent: 'Sent',
  waiting: 'In inbox',
  failed: 'Failed',
}

function statusClass(status: HarnessNotice['status']): string {
  if (status === 'failed') return 'chip--danger'
  if (status === 'sent') return 'chip--live'
  return ''
}

/**
 * Notification feed (HX3). One row per message: what it was, which channel
 * carried it, when, and whether it was delivered. A reminder and an escalation
 * are different kinds, so they never share a row.
 */
export function NotificationFeed({
  rows,
  now,
  checking = false,
  error = null,
  onCheck,
}: NotificationFeedProps) {
  return (
    <section className="harness-section" aria-labelledby="harness-notifications-title">
      <div className="harness-section__head">
        <h3 id="harness-notifications-title" className="harness-section__title">
          Notifications
        </h3>
        <span className="chip chip--sm">{rows.length === 1 ? '1 message' : `${rows.length} messages`}</span>
      </div>
      <p className="harness-section__lead">
        What was sent to the local inbox, and what the last notification check delivered. A reminder and
        an escalation are listed separately.
      </p>

      {error === null ? null : (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      {onCheck === undefined ? null : (
        <div className="harness-section__actions">
          <button
            type="button"
            className="btn btn--glass btn--sm"
            disabled={checking}
            onClick={onCheck}
          >
            <Icon name="refresh" size={14} />
            {checking ? 'Checking…' : 'Check now'}
          </button>
          <span className="harness-section__hint">
            Sends any due reminders and escalations. It never approves anything.
          </span>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="pane-empty">
          <p className="pane-empty__title">Nothing sent yet</p>
          <p className="pane-empty__text">
            Messages appear here when an approval is requested, reminded or escalated.
          </p>
        </div>
      ) : (
        <ul className="harness-list">
          {rows.map((row) => (
            <li key={row.id} className="harness-card harness-card--compact">
              <div className="harness-card__top">
                <span className={`chip chip--sm${row.kind === 'approval.escalation' ? ' chip--needs' : ''}`}>
                  {NOTICE_LABELS[row.kind]}
                </span>
                <span className="harness-card__name">{row.title}</span>
                <span className="harness-card__age">{relativeTime(row.at, now)}</span>
              </div>
              {row.detail === undefined ? null : <p className="harness-card__summary">{row.detail}</p>}
              <div className="harness-card__meta">
                <span className="chip chip--sm">{CHANNEL_LABELS[row.channel]}</span>
                <span className={`chip chip--sm ${statusClass(row.status)}`}>{STATUS_LABELS[row.status]}</span>
                {row.requestId === undefined ? null : (
                  <span className="harness-card__age">
                    Request <code className="harness-hash">{row.requestId}</code>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
