import type { BudgetLimits, BudgetUsage } from '@h1bot/contracts'
import { budgetExhausted, budgetRows } from '../../lib/harness'
import { Icon } from '../ui/Icon'

export interface BudgetMeterProps {
  readonly usage: BudgetUsage
  readonly limits: BudgetLimits
  readonly error?: string | null
}

/**
 * Budget meter (HX12). Counters are read from the durable ledger on the local
 * runtime. Exhausted means `used >= limit`, which is the same test the runtime's
 * step guard uses: the next step fails closed instead of spending again.
 */
export function BudgetMeter({ usage, limits, error = null }: BudgetMeterProps) {
  const rows = budgetRows(usage, limits)
  const exhausted = budgetExhausted(rows)

  return (
    <section className="harness-section" aria-labelledby="harness-budget-title">
      <div className="harness-section__head">
        <h3 id="harness-budget-title" className="harness-section__title">
          Budget
        </h3>
        <span className={`chip chip--sm${exhausted ? ' chip--danger' : ''}`}>
          {exhausted ? 'Exhausted' : 'Within limits'}
        </span>
      </div>
      <p className="harness-section__lead">
        Limits are checked before every step and kept on disk, so a restart does not reset the counters.
      </p>

      {error === null ? null : (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}

      {exhausted ? (
        <div className="harness-stop" role="alert">
          <Icon name="alert" size={16} />
          <div>
            <p className="harness-stop__title">Budget exhausted — the task is stopped</p>
            <p className="harness-stop__text">
              The runtime fails the next step closed. Nothing else runs until the limits change.
            </p>
          </div>
        </div>
      ) : null}

      <ul className="harness-meters">
        {rows.map((row) => {
          const percent = Math.round(row.ratio * 100)
          return (
            <li
              key={row.key}
              className={`harness-meter${row.exhausted ? ' harness-meter--exhausted' : ''}`}
            >
              <div className="harness-meter__top">
                <span className="harness-meter__label">{row.label}</span>
                <span className="harness-meter__value">
                  {row.usedLabel}
                  <span className="harness-meter__limit">
                    {row.limit === undefined ? ' · no limit' : ` of ${row.limitLabel}`}
                  </span>
                </span>
              </div>
              {row.limit === undefined ? null : (
                <div
                  className="harness-meter__track"
                  role="progressbar"
                  aria-label={`${row.label} used`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  aria-valuetext={`${row.usedLabel} of ${row.limitLabel}`}
                >
                  <span
                    className={`harness-meter__fill${row.exhausted ? ' harness-meter__fill--stop' : ''}`}
                    style={{ width: `${percent}%` }}
                  />
                </div>
              )}
              {row.exhausted ? (
                <p className="harness-meter__stop">Limit reached. The next step will not run.</p>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
