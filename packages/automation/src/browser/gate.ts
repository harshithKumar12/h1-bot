import type {
  BrowserAction,
  BrowserElement,
  PermissionContext,
  PermissionPort,
  RiskTier,
  ToolCall,
} from '@h1bot/contracts'
import { BrowserError } from './errors.js'

/**
 * The browser risk classifier (X4, HX15).
 *
 * The coarse policy table treats the `browser` tool as tier3 because an
 * unstructured browser call can do anything. This classifier is the
 * action-aware refinement: it looks at *which* action on *which* element of the
 * current snapshot. Reading and scrolling stay inside autonomy; a click is an
 * ask; a login, purchase or form submission is an ask-always tier3. A deny from
 * the permission port is never overridden.
 */

export type BrowserActor = 'agent' | 'user'

export interface BrowserClassification {
  readonly tier: RiskTier
  readonly category: string
  readonly reason: string
  readonly summary: string
  readonly proposedOutcome: string
  /** True for tier3/4: a standing approval can never cover it. */
  readonly mandatory: boolean
}

export interface BrowserActionContext {
  /** The page the action runs against, when there is one. */
  readonly url?: string
  /** Elements from the most recent snapshot; refs resolve against these. */
  readonly elements?: readonly BrowserElement[]
  /**
   * When set and non-empty, this is a hard boundary: a navigation outside it is
   * refused before any approval is requested.
   */
  readonly allowedHosts?: readonly string[]
}

export interface BrowserPolicyRecord {
  readonly at: number
  readonly actor: BrowserActor
  readonly action: string
  readonly tier: RiskTier
  readonly decision: 'allow' | 'ask' | 'block'
  readonly reason: string
}

export interface BrowserGateOptions {
  readonly context: () => PermissionContext
  readonly permission?: PermissionPort
  readonly onDecision?: (record: BrowserPolicyRecord) => void
  readonly now?: () => number
}

const SENSITIVE_URL =
  /(?:^|[/.])(?:login|log-in|signin|sign-in|auth|oauth|sso|checkout|payment|pay|billing|purchase|cart|order|subscribe|account\/security)(?:[/.?#]|$)/i
const SENSITIVE_ELEMENT =
  /(?:log\s?in|sign\s?in|sign\s?up|register|checkout|payment|pay\b|purchase|\bbuy\b|\border\b|subscribe|delete|remove|confirm|transfer|withdraw|send\b|submit)/i
const SECRET_FIELD = /(?:password|passcode|\bcard\b|cvv|cvc|ssn|social security|iban|routing|account number|secret|token|api key)/i

export function classifyBrowserAction(
  action: BrowserAction,
  context: BrowserActionContext = {},
): BrowserClassification {
  switch (action.kind) {
    case 'wait':
      return tier0('Waiting on the page')
    case 'scroll':
      return tier1('Scrolling the current page')
    case 'navigate':
      return classifyNavigate(action.url, context.allowedHosts)
    case 'click': {
      const element = findElement(context.elements, action.ref)
      if (element === undefined) {
        return tier3(
          'Clicking an element the last snapshot did not describe',
          'browser element',
          'The target is not part of the last snapshot, so the effect is unknown.',
        )
      }
      const label = describeElement(element)
      if (element.role === 'password' || element.role === 'submit') {
        return tier3(`Clicking ${label}`, 'browser form', 'The element submits a form or asks for a secret.')
      }
      if (SENSITIVE_ELEMENT.test(element.name ?? '')) {
        return tier3(`Clicking ${label}`, 'browser form', 'The element looks like a login, purchase or destructive action.')
      }
      return tier2(`Clicking ${label}`)
    }
    case 'type': {
      const element = findElement(context.elements, action.ref)
      if (element === undefined) {
        return tier3(
          'Typing into an element the last snapshot did not describe',
          'browser form',
          'The target is not part of the last snapshot, so the effect is unknown.',
        )
      }
      const label = describeElement(element)
      if (element.role === 'password' || SECRET_FIELD.test(`${element.name ?? ''} ${element.role}`)) {
        return tier3(`Typing into ${label}`, 'browser credential', 'The field looks like a password, card or other secret.')
      }
      return tier2(`Typing into ${label}`)
    }
    case 'press':
      if (action.key === 'Enter') {
        return tier3('Pressing Enter', 'browser form', 'Enter usually submits the focused form.')
      }
      return tier2(`Pressing ${action.key}`)
    default:
      return tier3('An unrecognised browser action', 'browser', 'The action is not part of the known vocabulary.')
  }
}

function classifyNavigate(url: string, allowedHosts: readonly string[] | undefined): BrowserClassification {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return tier4('Navigating to an invalid URL', 'browser', 'The URL could not be parsed.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return tier4('Navigating to a non-web URL', 'browser', 'Only http and https are allowed.')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return tier4('Navigating to a URL with embedded credentials', 'browser', 'Credentials in a URL are refused.')
  }
  if (SENSITIVE_URL.test(parsed.pathname)) {
    return tier3(`Opening ${parsed.host}${parsed.pathname}`, 'browser login', 'The page looks like a login, checkout or payment page.')
  }
  if (allowedHosts !== undefined && allowedHosts.length > 0) {
    if (hostAllowed(parsed.hostname, allowedHosts)) return tier1(`Opening ${parsed.host}`)
    // The hard boundary is enforced in `authorize`; this keeps the tier honest.
    return tier2(`Opening ${parsed.host}`, 'browser network', 'The host is outside the session allow-list.')
  }
  return tier2(`Opening ${parsed.host}`, 'browser network', 'The host has no allow-list entry for this session.')
}

function findElement(elements: readonly BrowserElement[] | undefined, ref: string): BrowserElement | undefined {
  return elements?.find((element) => element.ref === ref)
}

function describeElement(element: BrowserElement): string {
  const name = element.name === undefined || element.name === '' ? element.role : element.name
  return `${element.role} "${name.slice(0, 80)}"`
}

function tier0(summary: string): BrowserClassification {
  return build('tier0', summary, 'browser read', 'Reading the page changes nothing outside the browser.', false)
}

function tier1(summary: string): BrowserClassification {
  return build('tier1', summary, 'browser read', 'This runs now and is recorded in the audit trail.', false)
}

function tier2(summary: string, category = 'browser action', reason = 'This acts on a page and is recorded.'): BrowserClassification {
  return build('tier2', summary, category, reason, false)
}

function tier3(summary: string, category = 'browser action', reason = 'This is an ask-always browser action.'): BrowserClassification {
  return build('tier3', summary, category, reason, true)
}

function tier4(summary: string, category: string, reason: string): BrowserClassification {
  return build('tier4', summary, category, reason, true)
}

function build(
  tier: RiskTier,
  summary: string,
  category: string,
  reason: string,
  mandatory: boolean,
): BrowserClassification {
  const proposedOutcome =
    tier === 'tier0' || tier === 'tier1'
      ? 'The browser performs this now and the decision is recorded.'
      : 'The browser performs this once, against this exact page state, and the decision is recorded.'
  return { tier, category, reason, summary, proposedOutcome, mandatory }
}

export function hostAllowed(host: string, allowedHosts: readonly string[]): boolean {
  const hostname = host.toLowerCase()
  return allowedHosts.some((entry) => {
    const allowed = entry.trim().toLowerCase()
    if (allowed === '') return false
    if (allowed.startsWith('*.')) {
      const suffix = allowed.slice(1)
      return hostname.endsWith(suffix) && hostname.length > suffix.length
    }
    return hostname === allowed
  })
}

/** The gate that turns a classification into an allow / ask / block decision. */
export class BrowserGate {
  private readonly context: () => PermissionContext
  private readonly permission: PermissionPort | undefined
  private readonly onDecision: ((record: BrowserPolicyRecord) => void) | undefined
  private readonly now: () => number

  constructor(options: BrowserGateOptions) {
    this.context = options.context
    this.permission = options.permission
    this.onDecision = options.onDecision
    this.now = options.now ?? Date.now
  }

  classify(action: BrowserAction, context: BrowserActionContext = {}): BrowserClassification {
    return classifyBrowserAction(action, context)
  }

  /**
   * Resolve one action for one actor. A human using the browser during
   * take-over is consent in person: an ask-tier action is allowed, a hard
   * block is still refused, and everything is recorded.
   */
  async authorize(
    action: BrowserAction,
    context: BrowserActionContext,
    actor: BrowserActor = 'agent',
  ): Promise<BrowserClassification> {
    const classification = this.classify(action, context)
    if (classification.tier === 'tier4') {
      this.record(actor, action, classification, 'block')
      throw new BrowserError('browser_action_blocked', classification.reason)
    }
    if (
      action.kind === 'navigate' &&
      context.allowedHosts !== undefined &&
      context.allowedHosts.length > 0
    ) {
      const host = safeHost(action.url)
      if (host === null || !hostAllowed(host, context.allowedHosts)) {
        this.record(actor, action, classification, 'block')
        throw new BrowserError('browser_host_not_allowed', 'This browser session may not reach that host')
      }
    }
    const call = toolCallFor(action)
    if (this.permission !== undefined) {
      let decision: 'allow' | 'deny' | 'ask'
      try {
        decision = await this.permission.check(this.context(), call)
      } catch (error) {
        this.record(actor, action, classification, 'block')
        throw error
      }
      if (decision === 'deny') {
        this.record(actor, action, classification, 'block')
        throw new BrowserError('browser_action_blocked', 'The permission engine denied this browser action')
      }
    }
    const asks = classification.tier === 'tier2' || classification.tier === 'tier3'
    if (asks && actor === 'agent') {
      this.record(actor, action, classification, 'ask')
      if (this.permission === undefined) {
        throw new BrowserError('browser_action_denied', 'No human approval channel is available for this browser action')
      }
      const result = await this.permission.requestApproval(this.context(), call, classification.reason)
      if (result.outcome !== 'approved') {
        throw new BrowserError('browser_action_denied', 'The browser action was not approved')
      }
      return classification
    }
    this.record(actor, action, classification, 'allow')
    return classification
  }

  private record(
    actor: BrowserActor,
    action: BrowserAction,
    classification: BrowserClassification,
    decision: 'allow' | 'ask' | 'block',
  ): void {
    this.onDecision?.({
      at: this.now(),
      actor,
      action: action.kind,
      tier: classification.tier,
      decision,
      reason: classification.reason,
    })
  }
}

function toolCallFor(action: BrowserAction): ToolCall {
  // Never include typed text or a URL's query string in the audit record.
  const input: Record<string, unknown> = { action: `browser.${action.kind}` }
  if (action.kind === 'navigate') input.url = stripQuery(action.url)
  if (action.kind === 'click' || action.kind === 'type') input.ref = action.ref
  if (action.kind === 'press') input.key = action.key
  return { name: 'browser', input }
}

function stripQuery(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return 'invalid-url'
  }
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).hostname
  } catch {
    return null
  }
}
