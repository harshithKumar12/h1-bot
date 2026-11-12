import { formatDuration } from '../../lib/harness'
import { Icon } from '../ui/Icon'

export interface TakeOverBarProps {
  readonly botName: string
  readonly holder: string | null
  /** Name recorded as the human asking to take over. */
  readonly me: string
  readonly now: number
  readonly leaseExpiresAt?: number
  readonly busy?: boolean
  readonly error?: string | null
  readonly onBegin: () => void
  readonly onEnd: () => void
}

/**
 * Take-over bar (HX13). Acquiring the lease pauses a running task: the bot is
 * stopped while a human holds the workspace. Releasing it is the only way back.
 */
export function TakeOverBar({
  botName,
  holder,
  me,
  now,
  leaseExpiresAt,
  busy = false,
  error = null,
  onBegin,
  onEnd,
}: TakeOverBarProps) {
  const mine = holder === me
  const someoneElse = holder !== null && !mine
  const left = leaseExpiresAt === undefined ? null : leaseExpiresAt - now

  return (
    <section className="harness-section" aria-labelledby="harness-takeover-title">
      <div className="harness-section__head">
        <h3 id="harness-takeover-title" className="harness-section__title">
          Workspace take-over
        </h3>
        <span className={`chip chip--sm${holder === null ? '' : ' chip--needs'}`}>
          {holder === null ? 'Free' : mine ? 'You hold it' : 'Held by someone else'}
        </span>
      </div>

      <p className="harness-section__lead">
        {holder === null
          ? `${botName} may run in this workspace. Taking it over pauses the bot so you can work by hand.`
          : `Held by ${holder}. The bot is stopped while the human holds the workspace and will not run a step.`}
      </p>

      <div className={`harness-hold${holder === null ? '' : ' harness-hold--active'}`}>
        <Icon name={holder === null ? 'bot' : 'user'} size={18} />
        <div className="harness-hold__body">
          <p className="harness-hold__title">
            {holder === null ? 'No one holds this workspace' : `${holder} holds this workspace`}
          </p>
          <p className="harness-hold__text">
            While a person holds the workspace, the bot is stopped. It does not run a step until the hold
            ends.
          </p>
          {left === null ? null : (
            <p className="harness-hold__text">
              {left <= 0 ? 'The hold has expired.' : `The hold ends in ${formatDuration(left)}.`}
            </p>
          )}
        </div>
      </div>

      {error === null ? null : (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      <div className="harness-section__actions">
        {holder === null ? (
          <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={onBegin}>
            <Icon name="user" size={14} />
            {busy ? 'Taking over…' : 'Take over workspace'}
          </button>
        ) : mine ? (
          <button type="button" className="btn btn--glass btn--sm" disabled={busy} onClick={onEnd}>
            <Icon name="bot" size={14} />
            {busy ? 'Releasing…' : 'End take-over'}
          </button>
        ) : (
          <span className="harness-section__hint">
            {someoneElse ? `Only ${holder} can release this hold, or it ends when it expires.` : null}
          </span>
        )}
      </div>

      <p className="harness-section__hint">
        A take-over only pauses the task. It never approves an approval.
      </p>
    </section>
  )
}
