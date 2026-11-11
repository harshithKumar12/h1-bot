import type {
  NotificationChannel,
  NotificationDelivery,
  NotificationMessage,
} from '@h1bot/contracts'
import type { InboxStore } from './inbox.js'
import { putInboxMessage } from './inbox.js'
import { failureLabel, hmacSha256Hex, newId } from './util.js'

/** Header carrying the HMAC of the exact body a webhook received. */
export const WEBHOOK_SIGNATURE_HEADER = 'x-h1bot-signature'
export const DEFAULT_WEBHOOK_TIMEOUT_MS = 10_000

/**
 * One delivery adapter. `send` resolves with a failure instead of throwing:
 * the service fans out to several channels and one transport must not take the
 * others down.
 */
export interface NotificationChannelAdapter {
  readonly name: NotificationChannel
  send(message: NotificationMessage): Promise<NotificationDelivery>
}

export interface ChannelOptions {
  readonly now?: () => number
  readonly idFactory?: (prefix: string) => string
}

interface DeliveryContext {
  readonly now: () => number
  readonly idFactory: (prefix: string) => string
}

function contextOf(options: ChannelOptions): DeliveryContext {
  return { now: options.now ?? Date.now, idFactory: options.idFactory ?? newId }
}

function delivery(
  context: DeliveryContext,
  channel: NotificationChannel,
  message: NotificationMessage,
  ok: boolean,
  error?: string,
): NotificationDelivery {
  return {
    deliveryId: context.idFactory('del'),
    channel,
    messageId:
      typeof message.id === 'string' && message.id !== '' ? message.id : context.idFactory('ntf'),
    ok,
    at: context.now(),
    ...(error === undefined ? {} : { error }),
  }
}

export interface DesktopChannelOptions extends ChannelOptions {
  /**
   * The app's toast function. The package never imports Electron; the desktop
   * bridge decides how a message becomes a native notification.
   */
  readonly toast: (message: NotificationMessage) => Promise<void> | void
}

/** Native desktop toast, injected by the app. */
export class DesktopChannel implements NotificationChannelAdapter {
  readonly name = 'desktop' as const
  private readonly context: DeliveryContext
  private readonly toast: DesktopChannelOptions['toast']

  constructor(options: DesktopChannelOptions) {
    this.context = contextOf(options)
    this.toast = options.toast
  }

  async send(message: NotificationMessage): Promise<NotificationDelivery> {
    try {
      await this.toast(message)
    } catch (error) {
      return delivery(this.context, this.name, message, false, `desktop_failed:${failureLabel(error)}`)
    }
    return delivery(this.context, this.name, message, true)
  }
}

export interface InboxChannelOptions extends ChannelOptions {
  readonly store: InboxStore
}

/**
 * The in-app queue (write side). The read/decision side is `InboxService`, so
 * one store backs both and the UI never queues a message the desktop did not
 * receive.
 */
export class InboxChannel implements NotificationChannelAdapter {
  readonly name = 'inbox' as const
  private readonly context: DeliveryContext
  private readonly store: InboxStore

  constructor(options: InboxChannelOptions) {
    this.context = contextOf(options)
    this.store = options.store
  }

  async send(message: NotificationMessage): Promise<NotificationDelivery> {
    try {
      await putInboxMessage(this.store, message, this.context.now(), this.context.idFactory)
    } catch (error) {
      return delivery(this.context, this.name, message, false, `inbox_failed:${failureLabel(error)}`)
    }
    return delivery(this.context, this.name, message, true)
  }
}

/** The minimum of `fetch` this channel needs, so tests can pass a stub. */
export interface FetchLikeResponse {
  readonly status: number
  readonly ok?: boolean
}

export type FetchLike = (
  url: string,
  init: {
    readonly method: string
    readonly headers: Record<string, string>
    readonly body: string
    readonly signal?: AbortSignal
  },
) => Promise<FetchLikeResponse>

/** HMAC-SHA256 hex of the exact JSON body, for the receiver to verify. */
export function signWebhookBody(secret: string, rawBody: string): string {
  return hmacSha256Hex(secret, rawBody)
}

export interface WebhookChannelOptions extends ChannelOptions {
  readonly url: string
  /** Shared secret; 32+ random bytes recommended. Never logged or sent. */
  readonly secret: string
  readonly fetch?: FetchLike
  readonly timeoutMs?: number
}

/**
 * POSTs the message with `x-h1bot-signature`. The signature is over the exact
 * body string, so a receiver must verify the raw bytes before parsing. A
 * non-2xx response, a timeout or a transport error is a failed delivery, never
 * a throw and never a logged body.
 */
export class WebhookChannel implements NotificationChannelAdapter {
  readonly name = 'webhook' as const
  private readonly context: DeliveryContext
  private readonly url: string
  private readonly secret: string
  private readonly fetchImpl: FetchLike
  private readonly timeoutMs: number

  constructor(options: WebhookChannelOptions) {
    if (typeof options.url !== 'string' || options.url.trim() === '') {
      throw new TypeError('webhook url is required')
    }
    const parsed = new URL(options.url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new TypeError('webhook url must be http(s)')
    }
    if (typeof options.secret !== 'string' || options.secret === '') {
      throw new TypeError('webhook secret is required')
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError('webhook timeoutMs must be a positive number')
    }
    this.context = contextOf(options)
    this.url = options.url
    this.secret = options.secret
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init))
    this.timeoutMs = timeoutMs
  }

  async send(message: NotificationMessage): Promise<NotificationDelivery> {
    const body = JSON.stringify(message)
    const signature = signWebhookBody(this.secret, body)
    const controller = new AbortController()
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined

    try {
      const response = await new Promise<FetchLikeResponse>((resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort()
          reject(new Error('webhook_timeout'))
        }, this.timeoutMs)
        this.fetchImpl(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [WEBHOOK_SIGNATURE_HEADER]: signature },
          body,
          signal: controller.signal,
        }).then(resolve, reject)
      })
      if (!(response.ok ?? (response.status >= 200 && response.status < 300))) {
        return delivery(this.context, this.name, message, false, `webhook_http_${response.status}`)
      }
    } catch (error) {
      const reason = timedOut ? 'webhook_timeout' : `webhook_failed:${failureLabel(error)}`
      return delivery(this.context, this.name, message, false, reason)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }

    return delivery(this.context, this.name, message, true)
  }
}

export interface EmailMessage {
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html?: string
}

export interface EmailTransport {
  send(message: EmailMessage): Promise<void> | void
}

export interface EmailChannelOptions extends ChannelOptions {
  /** The human's address. A channel is per recipient, not per message. */
  readonly to: string
  readonly transport: EmailTransport
}

/** Plain-text rendering: tool, key arguments, risk, and the decision links. */
export function renderEmailText(message: NotificationMessage): string {
  const lines: string[] = [message.title, '', message.body]

  if (message.tool !== undefined) lines.push('', `Tool: ${message.tool}`)
  const keyArgs = message.keyArgs === undefined ? [] : Object.entries(message.keyArgs)
  if (keyArgs.length > 0) {
    lines.push('', 'Key arguments:')
    for (const [key, value] of keyArgs) lines.push(`  ${key}: ${value}`)
  }
  if (message.riskSummary !== undefined) lines.push('', `Risk: ${message.riskSummary}`)
  if (message.requestId !== undefined) lines.push(`Request: ${message.requestId}`)

  const links = message.actions.filter((action) => action.url !== undefined)
  if (links.length > 0) {
    lines.push('')
    for (const action of links) lines.push(`${action.label}: ${action.url}`)
  }

  lines.push('', `Task: ${message.taskId}`, `Bot: ${message.botId}`)
  return lines.join('\n')
}

/** Email adapter over an injected transport (SMTP, provider API, ...). */
export class EmailChannel implements NotificationChannelAdapter {
  readonly name = 'email' as const
  private readonly context: DeliveryContext
  private readonly to: string
  private readonly transport: EmailTransport

  constructor(options: EmailChannelOptions) {
    if (typeof options.to !== 'string' || options.to.trim() === '') {
      throw new TypeError('email recipient is required')
    }
    this.context = contextOf(options)
    this.to = options.to
    this.transport = options.transport
  }

  async send(message: NotificationMessage): Promise<NotificationDelivery> {
    try {
      await this.transport.send({
        to: this.to,
        subject: message.title,
        text: renderEmailText(message),
      })
    } catch (error) {
      return delivery(this.context, this.name, message, false, `email_failed:${failureLabel(error)}`)
    }
    return delivery(this.context, this.name, message, true)
  }
}
