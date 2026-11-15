import type { ModelRef, PairingCode } from '@h1bot/contracts'
import type {
  ApprovalEmailClient,
  ApprovalEmailTestResult,
  ApprovalEmailView,
  ConnectionTestResult,
  ModelSettingsView,
  SettingsPatch,
} from '../renderer/data/types.js'
import type {
  PairingClient,
  PairingStatus,
} from '../renderer/data/pairing-client.js'
import type { LocalApiClient } from './http.js'

/** `GET /api/pairing`: whether this computer has an account at all. */
export interface PairingSummaryView {
  readonly paired: boolean
  readonly accountId: string | null
  readonly controlPlaneConfigured: boolean
}

/** Re-exported for the bridge barrel; the shape is the runtime's own status. */
export type PairingStatusView = PairingStatus

export interface PairingHandoff {
  readonly code: string
  readonly deviceName?: string
  readonly platform?: 'windows' | 'macos' | 'linux'
}

/**
 * Pairing over the local server. The website mints the code; the app redeems it
 * (`POST /api/pairing/redeem`) and re-validates a stored credential at launch
 * (`POST /api/pairing/retry`). Neither the renderer nor this client ever sees the
 * device credential: it stays in the OS credential store behind the runtime.
 *
 * `createCode` is kept for the screen that displays a code, but the runtime
 * answers 409 for a device (the website owns minting); the message it returns is
 * what the UI shows.
 */
export class HttpPairingClient implements PairingClient {
  private readonly client: LocalApiClient

  constructor(client: LocalApiClient) {
    this.client = client
  }

  createCode(): Promise<PairingCode> {
    return this.client.post<PairingCode>('/api/pairing-code')
  }

  summary(): Promise<PairingSummaryView> {
    return this.client.get<PairingSummaryView>('/api/pairing')
  }

  status(): Promise<PairingStatus> {
    return this.client.get<PairingStatus>('/api/pairing/status')
  }

  redeem(code: string): Promise<PairingStatus> {
    return this.client.post<PairingStatus>('/api/pairing/redeem', { code })
  }

  retry(): Promise<PairingStatus> {
    return this.client.post<PairingStatus>('/api/pairing/retry')
  }

  check(): Promise<PairingStatus> {
    return this.retry()
  }
}

/** Standalone status client for callers that only poll or redeem a handoff. */
export class HttpPairingStatusClient {
  private readonly client: LocalApiClient

  constructor(client: LocalApiClient) {
    this.client = client
  }

  status(): Promise<PairingStatus> {
    return this.client.get<PairingStatus>('/api/pairing/status')
  }

  redeem(handoff: PairingHandoff): Promise<PairingStatus> {
    return this.client.post<PairingStatus>('/api/pairing/redeem', {
      code: handoff.code,
      ...(handoff.deviceName === undefined ? {} : { deviceName: handoff.deviceName }),
      ...(handoff.platform === undefined ? {} : { platform: handoff.platform }),
    })
  }

  retry(): Promise<PairingStatus> {
    return this.client.post<PairingStatus>('/api/pairing/retry')
  }
}

/** `GET /api/settings`: non-secret settings plus "is a model key saved". */
export interface RuntimeSettingsView extends ModelSettingsView {
  readonly endpoint: string | null
  readonly permissionLevel: string | null
}

/**
 * Settings round-trip. The endpoint and model name are stored by the runtime in
 * its SQLite database, so they survive a relaunch; the key never travels back.
 */
export class HttpSettingsClient {
  private readonly client: LocalApiClient

  constructor(client: LocalApiClient) {
    this.client = client
  }

  read(): Promise<RuntimeSettingsView> {
    return this.client.get<RuntimeSettingsView>('/api/settings')
  }

  /**
   * Approval email (A1). These three calls are device-authenticated by the
   * local server; the renderer never holds the device credential itself.
   */
  readonly approvalEmail: ApprovalEmailClient = {
    read: () => this.client.get<ApprovalEmailView>('/api/approval-email'),
    save: (address: string) => this.client.put<ApprovalEmailView>('/api/approval-email', { address }),
    test: () => this.client.post<ApprovalEmailTestResult>('/api/approval-email/test'),
  }

  save(patch: SettingsPatch): Promise<RuntimeSettingsView> {
    // Built field by field: only what the caller set is sent, so an unset
    // `modelEndpoint` is not mistakenly cleared on the runtime side.
    const body: Record<string, unknown> = {}
    if (patch.modelEndpoint !== undefined) body.modelEndpoint = patch.modelEndpoint
    if (patch.model !== undefined) body.model = patch.model
    if (patch.permissionLevel !== undefined) body.permissionLevel = patch.permissionLevel
    return this.client.patch<RuntimeSettingsView>('/api/settings', body)
  }

  /** Unsaved values may be tested by passing them; nothing is written. */
  test(values: { readonly modelEndpoint?: string; readonly model?: ModelRef } = {}): Promise<ConnectionTestResult> {
    return this.client.post<ConnectionTestResult>('/api/settings/test', values)
  }
}
