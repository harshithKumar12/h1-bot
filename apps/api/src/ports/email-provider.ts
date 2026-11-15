/**
 * Email delivery for the approval-link relay.
 *
 * A provider is an adapter, not a vendor: `adapters/email` picks one by name
 * from configuration, and the fake keeps an outbox so tests never touch the
 * network. The message is plain text and already redacted by the caller; a
 * provider never sees a token beyond the URL it is asked to deliver, and never
 * sees a capability.
 */
export interface EmailMessage {
  readonly to: string
  readonly subject: string
  readonly text: string
}

export interface EmailSendReceipt {
  /** Provider-side id for the audit trail; never a secret. */
  readonly id: string
}

export interface EmailProviderPort {
  /** Adapter name, e.g. `fake` or `http`; safe to log. */
  readonly name: string
  send(message: EmailMessage): Promise<EmailSendReceipt>
}
