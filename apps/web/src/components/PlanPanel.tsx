import './PlanPanel.css'
import { ArrowUpRight } from './icons'
import { hrefFor } from '../router'
import {
  FREE_PLAN,
  PAID_PLANS,
  TRIAL_DAYS,
  formatBots,
  formatPeriod,
  formatPrice,
} from '../content/plans'

export interface Props {
  /** Where the primary button goes. Defaults to sign-up. */
  readonly ctaHref?: string
}

/**
 * The single centred plan panel under the recover band (design.md §7.3).
 *
 * Every number comes from `plans.generated.ts`, which is written from the plan
 * table in docs/PRD.md at build time. The trial length here is the PRD's 10 days;
 * design.md's "7 days / 10 bots" copy predates the PRD (see docs/PROGRESS.md).
 */
export function PlanPanel({ ctaHref = hrefFor('signup') }: Props) {
  return (
    <section className="section plans" aria-labelledby="plans-title">
      <div className="plans__panel glass glass--text">
        <div className="plans__intro">
          <h2 className="section__title" id="plans-title">
            {TRIAL_DAYS} days free.
          </h2>
          <p className="plans__text">
            No card to start. When the trial ends, keep working on a paid plan or drop to the Free
            plan and keep the history you already have.
          </p>
          <a className="plans__all" href={hrefFor('pricing')}>
            Compare all plans
            <ArrowUpRight size={16} />
          </a>
        </div>

        <div className="plans__body">
          <ul className="plans__list">
            {PAID_PLANS.map((plan) => (
              <li className="plans__row" key={plan.id}>
                <span className="plans__name">{plan.name}</span>
                <span className="plans__price tabular">
                  {formatPrice(plan)}
                  <span className="plans__period"> {formatPeriod(plan)}</span>
                </span>
                <span className="plans__limit">{formatBots(plan)}</span>
              </li>
            ))}
            <li className="plans__row plans__row--free">
              <span className="plans__name">{FREE_PLAN.name}</span>
              <span className="plans__price tabular">{formatPrice(FREE_PLAN)}</span>
              <span className="plans__limit">{formatBots(FREE_PLAN)}</span>
            </li>
          </ul>

          <a className="button button--primary plans__cta" href={ctaHref}>
            Start free trial
            <ArrowUpRight size={18} />
          </a>
          <p className="plans__note">
            You use your own model API key. Model usage is billed by your provider, not by H1Bot.
          </p>
        </div>
      </div>
    </section>
  )
}
