import { SECRET_KEYS, type PairingCode, type SecretsPort } from '@h1bot/contracts'
import type { ServerConfig } from './config.js'
import {
  ControlPlaneClient,
  ControlPlaneError,
  type ControlPlanePairedDevice,
} from './control-plane.js'
import type { EntitlementService } from './entitlement.js'
import { conflict, LocalServerError } from './errors.js'
import type { SettingsStore } from './settings.js'

/**
 * Device pairing (K3 / D11) for the local runtime.
 *
 * The website mints a one-time code and opens `h1bot://pair?code=…`. The shell
 * posts that code to this service, which redeems it against the control plane
 * and stores the returned **device credential** through `SecretsPort` only
 * (Windows Credential Manager / macOS Keychain), key `device.token`.
 *
 * The credential is never written to a file, an environment variable, a log
 * line, a diagnostic bundle or the renderer. It is held in memory by the
 * `ControlPlaneClient` that this service installs on the entitlement service.
 */
export type PairingState = 'unpaired' | 'paired' | 'offline' | 'revoked'

export interface PairingStatus {
  /** `paired` = credential usable and the control plane answered. */
  readonly state: PairingState
  readonly paired: boolean
  readonly accountId: string | null
  /** Epoch ms from the pair response; `null` when unknown (after a restart). */
  readonly credentialExpiresAt: number | null
  /** Safe, code-like reason for the last failed probe. Never a secret. */
  readonly error: { readonly code: string; readonly message: string } | null
}

export interface PairDeviceInput {
  readonly code: string
  readonly deviceName: string
  readonly platform?: 'windows' | 'macos' | 'linux'
}

export interface PairingServiceOptions {
  readonly config: ServerConfig
  readonly secrets: SecretsPort
  readonly settings: SettingsStore
  readonly entitlement: EntitlementService
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
  readonly logger?: (line: string) => void
}

export class DevicePairingService {
  private readonly config: ServerConfig
  private readonly secrets: SecretsPort
  private readonly settings: SettingsStore
  private readonly entitlement: EntitlementService
  private readonly fetchImpl: typeof fetch | undefined
  private readonly now: () => number
  private readonly logger: (line: string) => void

  /** In-memory copy of the credential lifetime; the secret store keeps only the token. */
  private credentialExpiresAt: number | null = null
  /** True after the control plane rejected the credential (401). */
  private revoked = false

  constructor(options: PairingServiceOptions) {
    this.config = options.config
    this.secrets = options.secrets
    this.settings = options.settings
    this.entitlement = options.entitlement
    this.fetchImpl = options.fetchImpl
    this.now = options.now ?? Date.now
    this.logger = options.logger ?? (() => undefined)
    this.entitlement.setUnauthorizedHandler(() => {
      void this.forget()
    })
  }

  /** Reads the stored credential at boot and wires it into the entitlement service. */
  async load(): Promise<PairingStatus> {
    const credential = await this.secrets.get(SECRET_KEYS.deviceToken)
    if (credential === null) {
      this.credentialExpiresAt = null
      this.settings.writeCredentialExpiresAt(null)
      this.entitlement.setClient(null)
      return this.status()
    }
    // The token itself lives in the credential store; its lifetime is
    // non-secret, so it is remembered here and survives a relaunch (F2/F3).
    this.credentialExpiresAt = this.settings.readCredentialExpiresAt()
    this.attach(credential)
    return this.status()
  }

  /** `GET /api/pairing/status` — real state, not a timer. */
  async status(): Promise<PairingStatus> {
    const credential = await this.secrets.get(SECRET_KEYS.deviceToken)
    if (credential === null) {
      return {
        state: this.revoked ? 'revoked' : 'unpaired',
        paired: false,
        accountId: this.entitlement.accountId,
        credentialExpiresAt: null,
        error: this.revoked
          ? {
              code: 'device_revoked',
              message: 'This computer is no longer authorized. Pair it again.',
            }
          : null,
      }
    }
    const snapshot = await this.entitlement.snapshot()
    return {
      state: snapshot.online ? 'paired' : 'offline',
      paired: true,
      accountId: snapshot.accountId,
      credentialExpiresAt: this.credentialExpiresAt,
      error: snapshot.error,
    }
  }

  /**
   * `POST /api/pairing/redeem` — the app, not the website, exchanges the code.
   * On success the credential is stored before the plan is refreshed, so a
   * failed refresh still leaves the computer paired and merely offline.
   */
  async redeem(input: PairDeviceInput): Promise<PairingStatus> {
    const paired = await this.client(null)
      .pairDevice({
        code: input.code,
        deviceName: input.deviceName,
        ...(input.platform === undefined ? {} : { platform: input.platform }),
      })
      .catch((error: unknown) => {
        throw translate(error)
      })
    await this.storeCredential(paired)
    await this.entitlement.refresh()
    return this.status()
  }

  /** `POST /api/pairing/retry` — re-probe the control plane without re-pairing. */
  async retry(): Promise<PairingStatus> {
    const credential = await this.secrets.get(SECRET_KEYS.deviceToken)
    if (credential === null) return this.status()
    this.attach(credential)
    await this.entitlement.refresh()
    return this.status()
  }

  /**
   * `POST /api/pairing-code` — legacy route kept for the renderer. A device
   * credential cannot mint codes (the contract reserves that for a browser
   * session), so an unpaired or paired desktop is told to use the website.
   */
  async createPairingCode(): Promise<PairingCode> {
    if ((await this.secrets.get(SECRET_KEYS.deviceToken)) === null) {
      throw conflict(
        'control_plane_unconfigured',
        'This computer is not connected to an account yet. Open the account page to sign in.',
      )
    }
    throw conflict(
      'pairing_code_requires_website',
      'Open h1bot.app/device in your browser to get a one-time pairing code.',
    )
  }

  /** Removes the credential after a revocation or an explicit sign-out. */
  async forget(): Promise<void> {
    this.revoked = true
    this.credentialExpiresAt = null
    this.settings.writeCredentialExpiresAt(null)
    await this.secrets.delete(SECRET_KEYS.deviceToken).catch((error: unknown) => {
      this.logger(`could not remove the device credential: ${safeCode(error)}`)
    })
    this.entitlement.setClient(null)
    this.entitlement.forgetAccount()
  }

  private attach(credential: string): void {
    this.revoked = false
    this.entitlement.setClient(this.client(credential))
  }

  private async storeCredential(paired: ControlPlanePairedDevice): Promise<void> {
    await this.secrets.set(SECRET_KEYS.deviceToken, paired.credential)
    this.credentialExpiresAt = paired.credentialExpiresAt
    this.settings.writeCredentialExpiresAt(paired.credentialExpiresAt)
    this.revoked = false
    this.attach(paired.credential)
  }

  /** A fresh client per call so an endpoint change in settings takes effect. */
  private client(token: string | null): ControlPlaneClient {
    return new ControlPlaneClient({
      baseUrl: this.endpoint(),
      token,
      timeoutMs: this.config.controlPlaneTimeoutMs,
      ...(this.fetchImpl === undefined ? {} : { fetchImpl: this.fetchImpl }),
      now: this.now,
    })
  }

  private endpoint(): string {
    return this.settings.readAll().endpoint ?? this.config.apiBaseUrl
  }
}

function safeCode(error: unknown): string {
  if (error instanceof ControlPlaneError) return error.code
  return 'credential_store_error'
}

/**
 * Maps a control-plane refusal onto a local status the UI can act on:
 * a rejected code is the user's mistake (400), an exhausted plan or duplicate
 * device is a conflict (409), and anything else stays a bad gateway (502).
 */
function translate(error: unknown): unknown {
  if (!(error instanceof ControlPlaneError)) return error
  if (error.status !== null && error.status >= 400 && error.status < 500) {
    return error.status === 409
      ? new LocalServerError(409, error.code, error.message)
      : new LocalServerError(400, error.code, error.message)
  }
  return error
}
