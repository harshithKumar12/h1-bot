import { useSyncExternalStore } from 'react'
import type { AuthSession } from './api/generated/types'
import { readStoredSession, storeSession } from './api/token'

/**
 * Session state for the website, held outside React so the header, the account
 * page and the forms all read the same value. Only account session tokens live
 * here — model provider keys are never seen by the website (PRD success criteria).
 */

let current: AuthSession | null = readStoredSession()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): AuthSession | null {
  return current
}

export function setSession(session: AuthSession | null): void {
  current = session
  storeSession(session)
  emit()
}

export function getSession(): AuthSession | null {
  return current
}

export function useSession(): AuthSession | null {
  return useSyncExternalStore(subscribe, getSnapshot, () => null)
}
