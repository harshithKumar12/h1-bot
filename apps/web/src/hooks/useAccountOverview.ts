import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { AccountProfile, Device, Entitlement } from '../api/generated/types'

export interface AccountOverview {
  readonly profile: AccountProfile | null
  readonly entitlement: Entitlement | null
  readonly devices: readonly Device[]
  readonly loading: boolean
  readonly error: string | null
  readonly reload: () => void
}

/**
 * Profile, plan and computer list for the signed-in account. Three contract
 * reads (`GET /account`, `GET /entitlement`, `GET /device`); no task or bot data
 * is requested because the control plane does not hold any.
 */
export function useAccountOverview(enabled: boolean): AccountOverview {
  const [profile, setProfile] = useState<AccountProfile | null>(null)
  const [entitlement, setEntitlement] = useState<Entitlement | null>(null)
  const [devices, setDevices] = useState<readonly Device[]>([])
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  const reload = useCallback(() => setNonce((value) => value + 1), [])

  useEffect(() => {
    if (!enabled) {
      setProfile(null)
      setEntitlement(null)
      setDevices([])
      setLoading(false)
      return
    }

    let active = true
    setLoading(true)
    Promise.all([api.getProfile(), api.getEntitlement(), api.listDevices()])
      .then(([nextProfile, nextEntitlement, nextDevices]) => {
        if (!active) return
        setProfile(nextProfile)
        setEntitlement(nextEntitlement)
        setDevices(nextDevices)
        setError(null)
      })
      .catch(() => {
        if (!active) return
        setError('Your account details could not be loaded.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [enabled, nonce])

  return { profile, entitlement, devices, loading, error, reload }
}

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

export function formatDate(epochMs: number | null | undefined): string {
  if (!epochMs) return '—'
  return DATE_FORMAT.format(new Date(epochMs))
}

export function planLabel(plan: Entitlement['plan']): string {
  switch (plan) {
    case 'trial':
      return 'Trial'
    case 'free':
      return 'Free'
    case 'monthly':
      return 'Monthly'
    case 'yearly':
      return 'Yearly'
  }
}
