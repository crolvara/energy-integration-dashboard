/**
 * useDeviceHistory - fetch a device's historical series from the backend for
 * the drill-down chart. Only meaningful with the WebSocket/REST backend; in
 * mock mode it reports `unavailable` so the caller falls back to the in-memory
 * ring buffer it already has from the live stream.
 */

import { useEffect, useState } from 'react'
import { fetchDeviceHistory, type HistoryPoint } from '../lib/api'
import { TRANSPORT } from '../lib/config'

export type HistoryStatus = 'idle' | 'loading' | 'success' | 'error' | 'unavailable'

export interface HistoryResult {
  readonly status: HistoryStatus
  readonly points: readonly HistoryPoint[]
  readonly error: string | null
}

const EMPTY: readonly HistoryPoint[] = []

export function useDeviceHistory(deviceId: string | null, limit: number): HistoryResult {
  const [state, setState] = useState<HistoryResult>({
    status: 'idle',
    points: EMPTY,
    error: null,
  })

  useEffect(() => {
    if (deviceId === null) {
      setState({ status: 'idle', points: EMPTY, error: null })
      return
    }
    if (TRANSPORT !== 'ws') {
      setState({ status: 'unavailable', points: EMPTY, error: null })
      return
    }

    const ac = new AbortController()
    let alive = true
    setState((prev) => ({ ...prev, status: 'loading', error: null }))

    fetchDeviceHistory(deviceId, limit, ac.signal)
      .then((points) => {
        if (alive) setState({ status: 'success', points, error: null })
      })
      .catch((err: unknown) => {
        if (!alive) return
        if (err instanceof DOMException && err.name === 'AbortError') return
        const message = err instanceof Error ? err.message : String(err)
        setState({ status: 'error', points: EMPTY, error: message })
      })

    return () => {
      alive = false
      ac.abort()
    }
  }, [deviceId, limit])

  return state
}
