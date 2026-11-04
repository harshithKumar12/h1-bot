import type { SecretsPort } from '../ports/secrets.js'

/** In-memory SecretsPort double. Values never leave the process. */
export class InMemorySecrets implements SecretsPort {
  private readonly store = new Map<string, string>()

  async set(key: string, value: string): Promise<void> {
    this.store.set(key, value)
  }

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null
  }

  async has(key: string): Promise<boolean> {
    return this.store.has(key)
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key)
  }

  async list(): Promise<string[]> {
    return [...this.store.keys()]
  }
}
