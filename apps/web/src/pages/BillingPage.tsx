import { useState } from 'react'
import { PageShell } from '../components/PageShell'
import { ArrowUpRight, SpinnerIcon } from '../components/icons'
import { formatDate, planLabel, useAccountOverview } from '../hooks/useAccountOverview'
import { FREE_PLAN, PAID_PLANS, TRIAL_DAYS, formatBots, formatPeriod, formatPrice } from '../content/plans'
import { CURRENCY_UNSET } from '../config/billing'
import { hrefFor, navigate } from '../router'
import { useSession } from '../session'
import { api, ApiError, usingMockApi } from '../api'
import { PLANS } from '../content/plans.generated'

type Plan = (typeof PLANS)[number]

/**
 * W5: the billing page. It shows the entitlement the control plane reports and
 * the plans on offer, and starts a hosted checkout through
 * `POST /billing/checkout-sessions`. It takes no card details itself — the
 * provider's page does that.
 *
 * There is no downgrade operation in the contract, so the Free card sends the
 * account to the cancel-and-change page, which opens the provider's portal
 * through `POST /billing/portal-sessions` (see DECISIONS 1).
 */
export function BillingPage() {
  const session = useSession()
  const { entitlement, loading } = useAccountOverview(session !== null)
  const [busyPlan, setBusyPlan] = useState<string | null>(null)
  const [checkoutError, setCheckoutError] = useState<string | null>(null)
  const [mockNotice, setMockNotice] = useState<string | null>(null)

  async function handleChoosePlan(plan: Plan): Promise<void> {
    if (plan.id !== 'monthly' && plan.id !== 'yearly') return
    setBusyPlan(plan.id)
    setCheckoutError(null)
    setMockNotice(null)
    try {
      const checkout = await api.createCheckoutSession({ plan: plan.id })
      if (usingMockApi) {
        setMockNotice(
          `Checkout is simulated in this preview. A running control plane returns a hosted page; this build minted ${checkout.url} and would have sent you there.`,
        )
        return
      }
      window.location.assign(checkout.url)
    } catch (caught) {
      setCheckoutError(
        caught instanceof ApiError ? caught.message : 'Checkout could not be started. Try again.',
      )
    } finally {
      setBusyPlan(null)
    }
  }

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
            <div className="inline-actions" style={{ marginTop: '16px' }}>
              <a className="button button--ghost" href={hrefFor('change-plan')}>
                Cancel or change plan
              </a>
            </div>
          </>
        )}
      </section>

      <div className="plan-grid" style={{ marginTop: '20px' }}>
        {PLANS.map((plan) => {
          const isCurrent = plan.id === currentPlanId
          const isFree = plan.price === 0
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
                  className={isCurrent || isFree ? 'button button--ghost' : 'button button--primary'}
                  type="button"
                  disabled={isCurrent || busyPlan !== null}
                  onClick={() => {
                    if (isFree) {
                      navigate(hrefFor('change-plan'))
                      return
                    }
                    void handleChoosePlan(plan)
                  }}
                >
                  {busyPlan === plan.id
                    ? 'Opening checkout…'
                    : isCurrent
                      ? 'Current plan'
                      : isFree
                        ? 'Change in the billing portal'
                        : 'Choose this plan'}
                </button>
              </div>
            </article>
          )
        })}
      </div>

      {checkoutError ? (
        <p className="notice notice--error" role="alert" style={{ marginTop: '20px' }}>
          {checkoutError}
        </p>
      ) : null}

      {mockNotice ? (
        <p className="notice notice--info" role="status" style={{ marginTop: '20px' }}>
          {mockNotice}
        </p>
      ) : null}

      <p className="notice notice--info" style={{ marginTop: '20px' }}>
        Payment is handled by the billing provider; H1Bot never stores card details. Choosing a
        plan opens the provider&apos;s hosted page
        {usingMockApi ? ', which this preview build simulates without charging anyone' : ''}. The
        trial runs for {TRIAL_DAYS} days either way.
        {CURRENCY_UNSET
          ? ' The currency is not configured in this build; the provider confirms it at checkout.'
          : ''}
      </p>

      <p className="plan-note">
        The Free plan is {formatPrice(FREE_PLAN)} with {formatBots(FREE_PLAN).toLowerCase()}. Paid
        plans: {PAID_PLANS.map((plan) => `${plan.name} ${formatPrice(plan)} ${formatPeriod(plan)}`).join(', ')}.
        When a trial or paid plan ends, the account falls back to Free: the earliest bots within
        the allowance stay usable, any bot beyond it becomes read-only, new bots cannot be added,
        and every history stays readable.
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
