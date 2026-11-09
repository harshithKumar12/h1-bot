import type { PairingCode } from '@h1bot/contracts'
import type { PairingClient } from '../renderer/data/pairing-client.js'
import type { LocalApiClient } from './http.js'

/** Whether this computer is paired and whether a control plane is configured. */
export interface PairingStatusView {
  readonly paired: boolean
  readonly accountId: string | null
  readonly controlPlaneConfigured: boolean
}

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

  status(): Promise<PairingStatusView> {
    return this.client.get<PairingStatusView>('/api/pairing')
  }
}
