import type { EmailMessage, EmailProviderPort, EmailSendReceipt } from '../../ports/email-provider.js'

/**
 * In-process provider for tests and local runs. It keeps every message it was
 * given so a test can assert what the recipient would have seen; nothing leaves
 * the process.
 */
export class FakeEmailProvider implements EmailProviderPort {
  readonly name = 'fake'
  readonly outbox: EmailMessage[] = []

  async send(message: EmailMessage): Promise<EmailSendReceipt> {
    this.outbox.push(message)
    return { id: `fake-${this.outbox.length}` }
  }

  /** Latest message for an address, or the most recent one overall. */
  last(recipient?: string): EmailMessage | undefined {
    if (recipient === undefined) return this.outbox[this.outbox.length - 1]
    for (let index = this.outbox.length - 1; index >= 0; index -= 1) {
      const message = this.outbox[index]
      if (message !== undefined && message.to === recipient) return message
    }
    return undefined
  }

  clear(): void {
    this.outbox.length = 0
  }
}
