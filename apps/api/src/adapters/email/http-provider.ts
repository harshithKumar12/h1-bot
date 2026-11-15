import type { EmailMessage, EmailProviderPort, EmailSendReceipt } from '../../ports/email-provider.js'

/**
 * Generic HTTP mail adapter.
 *
 * The wire format is deliberately small and vendor-neutral: a JSON POST with
 * `from`, `to`, `subject` and `text`, authenticated with a bearer key. Anything
 * that accepts that shape (a transactional email API, an internal mail relay)
 * works without a new adapter; a provider with a different shape gets its own
 * adapter in this directory.
 *
 * The key is only ever placed in the request header. Errors carry the status
 * code, never the request body, the key or the message text.
 */
export interface HttpEmailProviderOptions {
  readonly endpoint: string
  readonly apiKey: string
  readonly fromAddress: string
  readonly timeoutMs: number
  readonly fetchImpl?: typeof fetch
}

interface HttpResponseLike {
  ok: boolean
  status: number
  text(): Promise<string>
}

function readId(raw: string, fallback: string): string {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const id = (parsed as Record<string, unknown>).id
      if (typeof id === 'string' && id.trim() !== '') return id.trim()
    }
  } catch {
    // A provider that answers with plain text is fine; the id is advisory.
  }
  return fallback
}

export class HttpEmailProvider implements EmailProviderPort {
  readonly name = 'http'
  private readonly options: HttpEmailProviderOptions
  private readonly fetchImpl: typeof fetch
  private sent = 0

  constructor(options: HttpEmailProviderOptions) {
    if (options.endpoint.trim() === '') {
      throw new Error('H1BOT_EMAIL_API_BASE_URL is required when H1BOT_EMAIL_PROVIDER=http')
    }
    this.options = options
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  async send(message: EmailMessage): Promise<EmailSendReceipt> {
    const response = (await this.fetchImpl(this.options.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.options.apiKey}`,
      },
      body: JSON.stringify({
        from: this.options.fromAddress,
        to: message.to,
        subject: message.subject,
        text: message.text,
      }),
      signal: AbortSignal.timeout(this.options.timeoutMs),
    })) as unknown as HttpResponseLike

    if (!response.ok) {
      throw new Error(`Email provider rejected the message (status ${response.status})`)
    }

    this.sent += 1
    return { id: readId(await response.text(), `http-${this.sent}`) }
  }
}
