import { PageShell } from '../components/PageShell'
import { ArrowUpRight, SpinnerIcon } from '../components/icons'
import { formatDate, planLabel, useAccountOverview } from '../hooks/useAccountOverview'
import { FREE_PLAN, PAID_PLANS, TRIAL_DAYS, formatBots, formatPeriod, formatPrice } from '../content/plans'
import { hrefFor } from '../router'
import { useSession } from '../session'
import { PLANS } from '../content/plans.generated'

/**
 * W5: the billing page. It shows the entitlement the control plane reports and
 * the plans on offer. It takes no card details itself.
 *
 * The frozen contract has no checkout-session operation (only the provider's
 * `billing-webhook`), so the plan buttons stay disabled and say why until S2
 * adds one. The request is filed in docs/CONTRACT-REQUESTS.md.
 */
export function BillingPage() {
  const session = useSession()
  const { entitlement, loading } = useAccountOverview(session !== null)

  if (!session) {
    return (
      <PageShell>
        <div className="page__head">
          <h1 className="page__title">Billing.</h1>
          <p className="page__lede">
            Sign in to see the current plan, the trial dates and the renewal date.
          </p>
          <div className="page__actions">
            <a className="button button--primary" href={hrefFor('signin')}>
              Sign in
              <ArrowUpRight size={18} />
            </a>
            <a className="button button--ghost" href={hrefFor('pricing')}>
              See the plans
            </a>
          </div>
        </div>
      </PageShell>
    )
  }

  const currentPlanId = entitlement?.plan ?? null

  return (
    <PageShell>
      <div className="page__head">
        <h1 className="page__title">Billing.</h1>
        <p className="page__lede">
          Change the plan for this account. Payment is handled by the billing provider; H1Bot never
          stores card details.
        </p>
      </div>

      <section className="panel glass glass--text" aria-labelledby="current-plan">
        <h2 className="panel__title" id="current-plan">
          Current plan
        </h2>
        {loading || !entitlement ? (
          <p className="panel__text">
            <SpinnerIcon size={16} className="spin" /> Loading…
          </p>
        ) : (
          <>
            <div className="stat">
              <span className="stat__label">Plan</span>
              <span className="stat__value">{planLabel(entitlement.plan)}</span>
            </div>
            <div className="stat">
              <span className="stat__label">
                {entitlement.status === 'trial' ? 'Trial ends' : 'Renews on'}
              </span>
              <span className="stat__value">
                {entitlement.status === 'trial'
                  ? formatDate(entitlement.trialEndsAt)
                  : formatDate(entitlement.periodEndsAt)}
              </span>
            </div>
            <div className="stat">
              <span className="stat__label">Allowance</span>
              <span className="stat__value">
                {entitlement.botLimit} bots · {entitlement.deviceLimit} computers
              </span>
            </div>
            <div className="stat">
              <span className="stat__label">Automation and integrations</span>
              <span className="stat__value">
                {entitlement.features.automation && entitlement.features.integrations
                  ? 'Included'
                  : 'Not included'}
              </span>
            </div>
          </>
        )}
      </section>

      <div className="plan-grid" style={{ marginTop: '20px' }}>
        {PLANS.map((plan) => {
          const isCurrent = plan.id === currentPlanId
          const priceLabel = formatPrice(plan)
          return (
            <article className="plan-card glass glass--text" key={plan.id}>
              <h2 className="plan-card__name">
                {plan.name}
                {isCurrent ? ' · current' : ''}
              </h2>
              <p className="plan-card__price tabular">
                {priceLabel}
                {plan.period ? <span className="plan-card__period">{formatPeriod(plan)}</span> : null}
              </p>
              <p className="plan-card__limit">{formatBots(plan)}</p>
              <p className="plan-card__notes">{plan.notes}.</p>
              <div className="plan-card__cta">
                <button
                  className={isCurrent ? 'button button--ghost' : 'button button--primary'}
                  type="button"
                  disabled
                  title="Checkout is not connected in this build."
                >
                  {isCurrent
                    ? 'Current plan'
                    : plan.price === 0
                      ? 'Switch to Free'
                      : 'Choose this plan'}
                </button>
              </div>
            </article>
          )
        })}
      </div>

      <p className="notice notice--info" style={{ marginTop: '20px' }}>
        Checkout is not connected in this build. The account API exposes the billing webhook that
        the payment provider calls, but no operation yet for starting a checkout session, so these
        buttons are disabled instead of pretending to charge you. The trial runs for{' '}
        {TRIAL_DAYS} days either way.
      </p>

      <p className="plan-note">
        The Free plan is {formatPrice(FREE_PLAN)} with {formatBots(FREE_PLAN).toLowerCase()}. Paid
        plans: {PAID_PLANS.map((plan) => `${plan.name} ${formatPrice(plan)} ${formatPeriod(plan)}`).join(', ')}.
        When a plan expires, new bots and tasks stop and the history stays readable.
      </p>

      <div className="inline-actions" style={{ marginTop: '26px' }}>
        <a className="button button--quiet" href={hrefFor('account')}>
          Back to account
        </a>
        <a className="button button--quiet" href={hrefFor('pricing')}>
          Compare plans
        </a>
      </div>
    </PageShell>
  )
}
