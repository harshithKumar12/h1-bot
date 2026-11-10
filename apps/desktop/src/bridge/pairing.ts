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
 * The website mints the code; the app redeems it. The desktop therefore has no
 * route that mints a code with a device credential (`/api/pairing-code`
 * answers 409 and points at h1bot.app/device). `createCode` is kept only because
 * the renderer's pre-pairing screen still asks for one; it is wired to the same
 * route and shows the server's message.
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

/** Real pairing state, as the runtime sees it. Never a timer. */
export type PairingState = 'unpaired' | 'paired' | 'offline' | 'revoked'

export interface PairingStatusView {
  readonly state: PairingState
  readonly paired: boolean
  readonly accountId: string | null
  readonly credentialExpiresAt: number | null
  readonly error: { readonly code: string; readonly message: string } | null
}

export interface PairingHandoff {
  readonly code: string
  readonly deviceName?: string
  readonly platform?: 'windows' | 'macos' | 'linux'
}

/**
 * Pairing over the local server. The shell redeems a `h1bot://pair` code through
 * `redeem`; the renderer polls `status`. Neither ever sees the device
 * credential: it stays in the OS credential store behind the runtime.
 */
export class HttpPairingStatusClient {
  private readonly client: LocalApiClient

  constructor(client: LocalApiClient) {
    this.client = client
  }

  status(): Promise<PairingStatusView> {
    return this.client.get<PairingStatusView>('/api/pairing/status')
  }

  redeem(handoff: PairingHandoff): Promise<PairingStatusView> {
    return this.client.post<PairingStatusView>('/api/pairing/redeem', {
      code: handoff.code,
      ...(handoff.deviceName === undefined ? {} : { deviceName: handoff.deviceName }),
      ...(handoff.platform === undefined ? {} : { platform: handoff.platform }),
    })
  }

  retry(): Promise<PairingStatusView> {
    return this.client.post<PairingStatusView>('/api/pairing/retry')
  }
}

/** Non-secret desktop settings, persisted by the runtime in its SQLite database. */
export interface RuntimeSettingsView {
  readonly endpoint: string | null
  readonly model: { readonly provider: string; readonly model: string } | null
  readonly permissionLevel: string | null
}

export class HttpSettingsClient {
  private readonly client: LocalApiClient

  constructor(client: LocalApiClient) {
    this.client = client
  }

  read(): Promise<RuntimeSettingsView> {
    return this.client.get<RuntimeSettingsView>('/api/settings')
  }

  patch(patch: Record<string, unknown>): Promise<RuntimeSettingsView> {
    return this.client.patch<RuntimeSettingsView>('/api/settings', patch)
  }
}
