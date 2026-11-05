import type { SecretsPort } from '@h1bot/contracts'
import { LocalApiError, type LocalApiClient } from './http.js'

/**
 * `SecretsPort` over the loopback API. The server owns the credential store
 * (Windows Credential Manager / macOS Keychain). Values go in through `set` and
 * are never readable back over HTTP, which is why `get` fails loudly instead of
 * pretending the secret is absent.
 */
export class HttpSecretsPort implements SecretsPort {
  private readonly client: LocalApiClient

  constructor(client: LocalApiClient) {
    this.client = client
  }

  async set(key: string, value: string): Promise<void> {
    await this.client.post('/api/secrets', { key, value })
  }

  async get(_key: string): Promise<string | null> {
    throw new LocalApiError(
      405,
      'secret_values_unavailable',
      'Secret values stay in the credential store and are never sent to the renderer.',
    )
  }

  async has(key: string): Promise<boolean> {
    return (await this.list()).includes(key)
  }

  async delete(key: string): Promise<void> {
    await this.client.post('/api/secrets/delete', { key })
  }

  async list(): Promise<string[]> {
    return this.client.get<string[]>('/api/secrets')
  }
}
