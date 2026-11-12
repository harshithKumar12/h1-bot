import type { SignInState } from '../components/signin/SignInPage'
import type { DesktopDepsOptions } from '../data/mock-workspace'
import { previewEntitlement } from '../data/mock-workspace'
import type { Screen } from '../App'

export interface Preview {
  readonly screen: Screen
  readonly signInState?: SignInState
  readonly deps: DesktopDepsOptions
}

const SIGN_IN_STATES: readonly SignInState[] = [
  'idle',
  'waiting_for_browser',
  'email_unverified',
  'pairing',
  'success',
  'browser_failed',
  'timed_out',
  'device_limit',
  'trial_unavailable',
  'offline',
]

const HOUR = 3_600_000

/**
 * Dev-only screenshot switch (`?preview=…`). It needs an explicit value; an
 * unknown or missing value returns null so the renderer still talks to the real
 * local service. Production builds never import this module.
 */
export function readPreview(search: string, now: number): Preview | null {
  const value = new URLSearchParams(search).get('preview')
  if (value === null || value === '') return null

  if (value === 'device') return { screen: 'device', deps: { now } }

  if (value === 'signed-out') return { screen: 'signin', deps: { now } }

  if (value.startsWith('signin:')) {
    const state = value.slice('signin:'.length)
    if ((SIGN_IN_STATES as readonly string[]).includes(state)) {
      return { screen: 'signin', signInState: state as SignInState, deps: { now } }
    }
  }

  if (value === 'empty') return { screen: 'workspace', deps: { now, includeBots: false } }
  if (value === 'trial') {
    return { screen: 'workspace', deps: { now, entitlement: previewEntitlement('trial', now) } }
  }
  if (value === 'trial-ended' || value === 'expired') {
    return { screen: 'workspace', deps: { now, entitlement: previewEntitlement('trial-ended', now) } }
  }
  if (value === 'free') {
    return { screen: 'workspace', deps: { now, entitlement: previewEntitlement('free', now) } }
  }
  if (value === 'limited' || value === 'free-over-limit') {
    return {
      screen: 'workspace',
      deps: { now, entitlement: previewEntitlement('free-over-limit', now) },
    }
  }
  if (value === 'expired') {
    return { screen: 'workspace', deps: { now, entitlement: previewEntitlement('expired', now) } }
  }
  if (value === 'offline') {
    return {
      screen: 'workspace',
      deps: { now, connectivity: { online: false, leaseExpiresAt: now + HOUR } },
    }
  }
  if (value === 'lease-expired') {
    return {
      screen: 'workspace',
      deps: { now, connectivity: { online: false, leaseExpiresAt: now - HOUR } },
    }
  }
  if (value === 'workspace' || value === 'approval') return { screen: 'workspace', deps: { now } }
  // Dev-only: workspace with a fixture backend so the wired work panel shows rows.
  if (value === 'panel') return { screen: 'workspace', deps: { now, panelData: true } }
  // Dev-only: the approvals and safety panel over a populated, empty or failing
  // harness client, so its screenshots are real renders rather than mocks.
  if (value === 'harness') {
    return { screen: 'workspace', deps: { now, harnessPreview: 'rows' } }
  }
  if (value === 'harness-empty') {
    return { screen: 'workspace', deps: { now, harnessPreview: 'empty' } }
  }
  if (value === 'harness-error') {
    return { screen: 'workspace', deps: { now, harnessPreview: 'error' } }
  }

  return null
}
