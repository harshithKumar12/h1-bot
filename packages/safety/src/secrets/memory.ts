import type { SecretsPort } from '@h1bot/contracts'
import { validateSecretKey, validateSecretValue } from './keys.js'

/**
 * Test double. It never serialises values: `list()` returns names, `toJSON()`
 * returns names, and there is no API that dumps the map. Prefer this over the
 * contracts mock when a test also checks for leaks.
 */
export class InMemorySecretStore implements SecretsPort {
  readonly backend = 'memory'
  private readonly store = new Map<string, string>()

  async set(key: string, value: string): Promise<void> {
    validateSecretKey(key)
    validateSecretValue(value)
    this.store.set(key, value)
  }

  async get(key: string): Promise<string | null> {
    validateSecretKey(key)
    return this.store.get(key) ?? null
  }

  async has(key: string): Promise<boolean> {
    validateSecretKey(key)
    return this.store.has(key)
  }

  async delete(key: string): Promise<void> {
    validateSecretKey(key)
    this.store.delete(key)
  }

  async list(): Promise<string[]> {
    return [...this.store.keys()].toSorted()
  }

  /** Names only, for debugging. Never values. */
  toJSON(): { backend: string; names: string[] } {
    return { backend: this.backend, names: [...this.store.keys()].toSorted() }
  }

  toString(): string {
    return `InMemorySecretStore(${this.store.size} names)`
  }
}
