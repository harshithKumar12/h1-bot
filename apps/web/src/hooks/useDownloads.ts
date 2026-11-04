import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { Downloads } from '../api/generated/types'

export interface DownloadsState {
  readonly downloads: Downloads | null
  readonly loading: boolean
  readonly error: string | null
  readonly reload: () => void
}

/** Signed installer links from the control plane. Empty until a release exists. */
export function useDownloads(): DownloadsState {
  const [downloads, setDownloads] = useState<Downloads | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  const reload = useCallback(() => setNonce((value) => value + 1), [])

  useEffect(() => {
    let active = true
    setLoading(true)
    api
      .getDownloads()
      .then((result) => {
        if (!active) return
        setDownloads(result)
        setError(null)
      })
      .catch(() => {
        if (!active) return
        setDownloads(null)
        setError('Download links are unavailable right now.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [nonce])

  return { downloads, loading, error, reload }
}
