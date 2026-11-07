import { PageShell } from '../components/PageShell'
import { ArrowUpRight, CheckIcon } from '../components/icons'
import { hrefFor } from '../router'
import {
  FREE_PLAN,
  MONTHLY_PLAN,
  PAID_PLANS,
  TRIAL_DAYS,
  formatBots,
  formatPeriod,
  formatPrice,
} from '../content/plans'
import { useSession } from '../session'
import { CURRENCY, CURRENCY_UNSET } from '../config/billing'

const INCLUDED = [
  'Persistent tasks with a readable todo list',
  'Checkpoints and restart recovery',
  'Approval before consequential steps',
  'Full step history and revert',
  'Your own model key, stored on your computer',
]

/**
 * W6: the pricing page. Free 2 bots, Monthly 299 for 10 bots, Yearly 2599 for 50
 * bots — every value is read from the generated plan table, so nothing here can
 * drift from the PRD.
 */
export function PricingPage() {
  const session = useSession()
  const ctaHref = hrefFor(session ? 'account' : 'signup')

  return (
    <PageShell active="pricing">
      <div className="page__head">
        <h1 className="page__title">Simple plans, your own model key.</h1>
        <p className="page__lede">
          Every plan runs on your own computer with your own provider key. You pay H1Bot for the
          app; model usage is billed by your provider directly.
        </p>
      </div>

      <section className="panel glass glass--text" aria-labelledby="trial-title">
        <h2 className="panel__title" id="trial-title">
          Try it for {TRIAL_DAYS} days
        </h2>
        <p className="panel__text">
          The trial starts when you create an account. No card needed, and you can stop at any
          time. If you do not pick a paid plan when it ends, the account keeps its history and
          drops to the Free allowance.
        </p>
      </section>

      <div className="plan-grid" style={{ marginTop: '20px' }}>
        <article className="plan-card glass glass--text">
          <h2 className="plan-card__name">{FREE_PLAN.name}</h2>
          <p className="plan-card__price tabular">{formatPrice(FREE_PLAN)}</p>
          <span className="plan-card__period">No card, no expiry</span>
          <p className="plan-card__limit">{formatBots(FREE_PLAN)}</p>
          <p className="plan-card__notes">
            Everything H1Bot does, on a small allowance. Good for trying a durable task before
            paying.
          </p>
          <div className="plan-card__cta">
            <a className="button button--ghost" href={ctaHref}>
              {session ? 'Your account' : 'Create an account'}
            </a>
          </div>
        </article>

        {PAID_PLANS.map((plan) => {
          const featured = plan.id === MONTHLY_PLAN.id
          return (
            <article
              className={
                featured ? 'plan-card plan-card--featured glass glass--text' : 'plan-card glass glass--text'
              }
              key={plan.id}
            >
              <h2 className="plan-card__name">{plan.name}</h2>
              <p className="plan-card__price tabular">
                {formatPrice(plan)}
                <span className="plan-card__period">{formatPeriod(plan)}</span>
              </p>
              <p className="plan-card__limit">{formatBots(plan)}</p>
              <p className="plan-card__notes">{plan.notes}.</p>
              <ul className="plan-card__notes" style={{ listStyle: 'none', padding: 0 }}>
                {INCLUDED.map((item) => (
                  <li key={item} style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                    <CheckIcon size={14} className="auth__list-icon" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              <div className="plan-card__cta">
                <a
                  className={featured ? 'button button--primary' : 'button button--ghost'}
                  href={session ? hrefFor('billing') : hrefFor('signup')}
                >
                  Start free trial
                  <ArrowUpRight size={18} />
                </a>
              </div>
            </article>
          )
        })}
      </div>

      <p className="plan-note">
        {CURRENCY_UNSET
          ? 'The currency is not configured in this build; the billing provider confirms it at checkout. '
          : `Prices are shown in ${CURRENCY}. `}
        Yearly is billed once for the year; Monthly renews each month. When a trial or paid plan ends,
        the account falls back to Free: the earliest bots within the allowance stay usable, any bot
        beyond it becomes read-only, new bots cannot be added, and every history stays readable.
        Limits shown here come from the plan table in the product requirement document, and this page
        is built from that table rather than typed by hand.
      </p>

      <section className="panel glass glass--text" style={{ marginTop: '24px' }}>
        <h2 className="panel__title">What you need</h2>
        <p className="panel__text">
          A computer that stays on while a task runs, and a model API key from a supported
          provider. The key is stored in your operating system credential store and never sent to
          the H1Bot account server.
        </p>
      </section>
    </PageShell>
  )
}
