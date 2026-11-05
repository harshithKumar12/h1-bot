import {
  isEntitlementExpired,
  type Entitlement,
  type EntitlementPort,
} from '@h1bot/contracts'
import { AutomationError } from './errors.js'

/**
 * Plan gating for every paid automation operation (X6).
 *
 * `EntitlementPort` is owned by S2/S7; this gate only reads it. A missing port,
 * a missing entitlement, an expired plan and a plan without the feature all
 * fail closed. History that was already produced stays readable: nothing here
 * deletes runs.
 */
export class AutomationGate {
  private readonly entitlement: EntitlementPort | undefined
  private readonly now: () => number

  constructor(entitlement: EntitlementPort | undefined, now: () => number = Date.now) {
    this.entitlement = entitlement
    this.now = now
  }

  async requireAutomation(accountId: string): Promise<Entitlement> {
    const entitlement = await this.read(accountId)
    if (isEntitlementExpired(entitlement, this.now())) {
      throw new AutomationError('plan_expired', 'The plan has expired; automation is blocked for new runs', {
        plan: entitlement.plan,
      })
    }
    if (!entitlement.features.automation) {
      throw new AutomationError(
        'automation_not_entitled',
        'Automation is available on the Monthly and Yearly plans only',
        { plan: entitlement.plan },
      )
    }
    return entitlement
  }

  async requireIntegrations(accountId: string): Promise<Entitlement> {
    const entitlement = await this.read(accountId)
    if (isEntitlementExpired(entitlement, this.now())) {
      throw new AutomationError('plan_expired', 'The plan has expired; integrations are blocked', {
        plan: entitlement.plan,
      })
    }
    if (!entitlement.features.integrations) {
      throw new AutomationError(
        'integrations_not_entitled',
        'Integrations are available on the Monthly and Yearly plans only',
        { plan: entitlement.plan },
      )
    }
    return entitlement
  }

  /** New automation work also honours the shared task-start rule (A7). */
  async requireRun(accountId: string): Promise<Entitlement> {
    const entitlement = await this.requireAutomation(accountId)
    const allowed = await this.canStartTask(accountId)
    if (!allowed) {
      throw new AutomationError('plan_expired', 'The plan cannot start new tasks', {
        plan: entitlement.plan,
      })
    }
    return entitlement
  }

  private async canStartTask(accountId: string): Promise<boolean> {
    if (!this.entitlement) return false
    try {
      return await this.entitlement.canStartTask(accountId)
    } catch {
      return false
    }
  }

  private async read(accountId: string): Promise<Entitlement> {
    if (!this.entitlement) {
      throw new AutomationError(
        'entitlement_missing',
        'No EntitlementPort is configured, so automation cannot be authorised',
      )
    }
    const entitlement = await this.entitlement.get(accountId)
    if (!entitlement) {
      throw new AutomationError('entitlement_missing', 'No entitlement is available for this account', {
        accountId,
      })
    }
    if (entitlement.accountId !== accountId) {
      throw new AutomationError('entitlement_missing', 'Entitlement does not belong to this account')
    }
    return entitlement
  }
}
