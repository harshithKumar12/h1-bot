import type { PairingCode } from '@h1bot/contracts'
import type { PairingClient } from '../renderer/data/pairing-client.js'
import type { LocalApiClient } from './http.js'

/**
 * Pairing codes come from the control plane through the local server:
 * `POST /api/pairing-code` returns the single-use code and its `expiresAt`.
 * The renderer never invents a code or a timer.
 */
export class HttpPairingClient implements PairingClient {
  private readonly client: LocalApiClient

  constructor(client: LocalApiClient) {
    this.client = client
  }

  createCode(): Promise<PairingCode> {
    return this.client.post<PairingCode>('/api/pairing-code')
  }
}
