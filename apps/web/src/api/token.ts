import type { AuthSession } from './generated/types'

/**
 * The website keeps the session tokens for the tab only. Model provider keys are
 * never handled here: they are entered in the desktop app and written to the OS
 * credential store by the desktop's SecretsPort.
 */
const STORAGE_KEY = 'h1bot.web.session'

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null
    return window.sessionStorage
  } catch {
    return null
  }
}

export function readStoredSession(): AuthSession | null {
  const store = storage()
  if (!store) return null
  const raw = store.getItem(STORAGE_KEY)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isAuthSession(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

export function storeSession(session: AuthSession | null): void {
  const store = storage()
  if (!store) return
  if (!session) {
    store.removeItem(STORAGE_KEY)
    return
  }
  store.setItem(STORAGE_KEY, JSON.stringify(session))
}

export function getAccessToken(): string | null {
  return readStoredSession()?.accessToken ?? null
}

function isAuthSession(value: unknown): value is AuthSession {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.accountId === 'string' &&
    typeof candidate.accessToken === 'string' &&
    typeof candidate.refreshToken === 'string'
  )
}
