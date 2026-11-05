import type { SecretsPort } from '@h1bot/contracts'
import { Redactor } from '../redaction/redactor.js'

/**
 * Decorator that teaches a redactor every secret it sees, so the same value can
 * never appear in a log line, event payload or error later (checklist P15).
 */
export class RedactingSecrets implements SecretsPort {
  readonly backend: string
  private readonly inner: SecretsPort
  private readonly redactor: Redactor

  constructor(inner: SecretsPort, redactor: Redactor, backend?: string) {
    this.inner = inner
    this.redactor = redactor
    const candidate = inner as { backend?: unknown }
    this.backend = backend ?? (typeof candidate.backend === 'string' ? candidate.backend : 'wrapped')
  }

  async set(key: string, value: string): Promise<void> {
    this.redactor.registerSecret(key, value)
    await this.inner.set(key, value)
  }

  async get(key: string): Promise<string | null> {
    const value = await this.inner.get(key)
    if (value !== null) this.redactor.registerSecret(key, value)
    return value
  }

  async has(key: string): Promise<boolean> {
    return this.inner.has(key)
  }

  async delete(key: string): Promise<void> {
    await this.inner.delete(key)
  }

  async list(): Promise<string[]> {
    return this.inner.list()
  }

  toJSON(): { backend: string } {
    return { backend: this.backend }
  }
}
