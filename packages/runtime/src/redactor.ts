import type { SecretsPort } from '@h1bot/contracts'

const REDACTED = '[redacted]'
const MIN_REDACT_LENGTH = 8

/**
 * Removes known secret values from anything the runtime persists or emits
 * (events, errors, diagnostics). Values come only from SecretsPort and are held
 * in memory; they are never written back to SQLite.
 */
export class SecretRedactor {
  private readonly secrets?: SecretsPort
  private values: string[] = []

  constructor(secrets?: SecretsPort) {
    this.secrets = secrets
  }

  async refresh(): Promise<void> {
    if (!this.secrets) return
    const names = await this.secrets.list()
    const values: string[] = []
    for (const name of names) {
      const value = await this.secrets.get(name)
      if (typeof value === 'string' && value.length >= MIN_REDACT_LENGTH) values.push(value)
    }
    values.sort((left, right) => right.length - left.length)
    this.values = values
  }

  redactString(value: string): string {
    let result = value
    for (const secret of this.values) {
      if (result.includes(secret)) result = result.split(secret).join(REDACTED)
    }
    return result
  }

  redact<T>(value: T): T {
    if (this.values.length === 0) return value
    if (typeof value === 'string') return this.redactString(value) as T
    if (Array.isArray(value)) return value.map((item) => this.redact(item)) as T
    if (value !== null && typeof value === 'object') {
      const output: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        output[key] = this.redact(item)
      }
      return output as T
    }
    return value
  }
}
