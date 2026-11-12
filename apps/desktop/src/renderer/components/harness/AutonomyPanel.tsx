import { useEffect, useState } from 'react'
import type { AutonomyLevel } from '@h1bot/contracts'
import type { HarnessAutonomyEntry } from '../../data/harness'
import { AUTONOMY_OPTIONS, autonomyOption } from '../../lib/harness'
import { Icon } from '../ui/Icon'

export interface AutonomyPanelProps {
  readonly botName: string
  readonly current: AutonomyLevel | null
  readonly entries: readonly HarnessAutonomyEntry[]
  readonly saving?: boolean
  readonly disabled?: boolean
  readonly error?: string | null
  readonly onSave: (level: AutonomyLevel) => void
}

/**
 * The four-rung autonomy ladder (HX15). The consequence text says what the bot
 * will actually do; tier 3 and above still ask at every level.
 */
export function AutonomyPanel({
  botName,
  current,
  entries,
  saving = false,
  disabled = false,
  error = null,
  onSave,
}: AutonomyPanelProps) {
  const [draft, setDraft] = useState<AutonomyLevel>(current ?? 'act_within_limits')

  useEffect(() => {
    if (current !== null) setDraft(current)
  }, [current])

  const changed = current === null ? true : draft !== current

  return (
    <section className="harness-section" aria-labelledby="harness-autonomy-title">
      <div className="harness-section__head">
        <h3 id="harness-autonomy-title" className="harness-section__title">
          Autonomy
        </h3>
        {current === null ? null : (
          <span className="chip chip--sm">{autonomyOption(current).label}</span>
        )}
      </div>

      <p className="harness-section__lead">
        How far {botName} may go before it asks. Tier 3 actions — payments, credentials, deleting outside a
        checkpoint — always ask, whatever this level says.
      </p>

      {error === null ? null : (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      <fieldset className="harness-ladder" disabled={disabled || saving}>
        <legend className="visually-hidden">Choose how far this bot may act on its own</legend>
        {AUTONOMY_OPTIONS.map((option) => (
          <label
            key={option.level}
            className={`harness-ladder__row${draft === option.level ? ' harness-ladder__row--active' : ''}`}
          >
            <input
              type="radio"
              name="autonomy-level"
              value={option.level}
              checked={draft === option.level}
              onChange={() => setDraft(option.level)}
            />
            <span className="harness-ladder__body">
              <span className="harness-ladder__label">{option.label}</span>
              <span className="harness-ladder__text">{option.consequence}</span>
            </span>
            {current === option.level ? <span className="chip chip--sm chip--live">Current</span> : null}
          </label>
        ))}
      </fieldset>

      <div className="harness-section__actions">
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={!changed || saving || disabled}
          onClick={() => onSave(draft)}
        >
          <Icon name="check" size={14} />
          {saving ? 'Saving…' : 'Save level'}
        </button>
      </div>

      <div className="harness-section">
        <h4 className="harness-section__subtitle">Current level per bot</h4>
        {entries.length === 0 ? (
          <p className="harness-section__lead">No bot autonomy has been read yet.</p>
        ) : (
          <ul className="harness-levels">
            {entries.map((entry) => (
              <li key={entry.botId} className="harness-levels__row">
                <span className="harness-levels__name">{entry.botName}</span>
                <span className="harness-levels__value">{autonomyOption(entry.autonomy).label}</span>
                <span className="harness-levels__text">{autonomyOption(entry.autonomy).consequence}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
