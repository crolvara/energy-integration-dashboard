/**
 * REST client for the backend's historical endpoints. Live telemetry comes over
 * the WebSocket; anything that reaches back in time (the drill-down chart) is a
 * plain REST read from the PostgreSQL time series.
 */

import { API_URL } from './config'

export interface HistoryPoint {
  /** Epoch ms. */
  readonly t: number
  readonly value: number
}

/**
 * Fetch a device's recent primary-metric series from Postgres, oldest-first.
 * The backend returns newest-first; we sort ascending for charting.
 */
export async function fetchDeviceHistory(
  deviceId: string,
  limit: number,
  signal?: AbortSignal,
): Promise<HistoryPoint[]> {
  const url = `${API_URL}/api/devices/${encodeURIComponent(deviceId)}/history?limit=${limit}`
  const res = await fetch(url, signal ? { signal } : {})
  if (!res.ok) throw new Error(`History request failed (${res.status})`)

  const body: unknown = await res.json()
  if (!Array.isArray(body)) return []

  const points: HistoryPoint[] = []
  for (const row of body) {
    if (row && typeof row === 'object') {
      const r = row as Record<string, unknown>
      const t = typeof r.ts === 'string' ? Date.parse(r.ts) : NaN
      const value = typeof r.metric === 'number' ? r.metric : NaN
      if (!Number.isNaN(t) && !Number.isNaN(value)) points.push({ t, value })
    }
  }
  points.sort((a, b) => a.t - b.t)
  return points
}
