/**
 * SecretsPort: the ONLY way to read or write secrets (checklist P14/P15).
 * Backed by Windows Credential Manager / macOS Keychain in production and an
 * in-memory double in tests. Implementations must never log values.
 */
export interface SecretsPort {
  /** Store/replace a secret. Value must never be echoed back by any API. */
  set(key: string, value: string): Promise<void>
  /** Read a secret, or null when absent. */
  get(key: string): Promise<string | null>
  has(key: string): Promise<boolean>
  /** Remove a secret. Idempotent. */
  delete(key: string): Promise<void>
  /** List secret NAMES only (never values) — for settings UIs. */
  list(): Promise<string[]>
}

/** Canonical secret keys. Keep provider/model keys namespaced. */
export const SECRET_KEYS = {
  modelApiKey: (provider: string) => `model.${provider}.apiKey`,
  accountRefreshToken: 'account.refreshToken',
  deviceToken: 'device.token',
} as const
