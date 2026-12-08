/**
 * DeviceDetail - a drill-down dialog for one device: its live readings plus a
 * historical chart. With the backend, the chart is served from PostgreSQL over
 * REST with a selectable time window; in mock mode it falls back to the
 * in-memory ring buffer from the live stream.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useDeviceHistory } from '../hooks/useDeviceHistory'
import { deviceReadings, kindLabel } from '../lib/format'
import { kindColor, kindSigned, kindValueFormatter } from '../lib/deviceViz'
import type { DeviceView } from '../hooks/useDeviceStream'
import { DeviceStatusBadge } from './StatusBadges'
import { HistoryChart } from './HistoryChart'

const WINDOWS = [
  { label: '1 min', limit: 60 },
  { label: '3 min', limit: 180 },
  { label: '8 min', limit: 480 },
] as const

interface DeviceDetailProps {
  readonly device: DeviceView
  readonly onClose: () => void
}

export function DeviceDetail({ device, onClose }: DeviceDetailProps) {
  const { info, latest, history: liveHistory, status } = device
  const [limit, setLimit] = useState<number>(180)
  const closeRef = useRef<HTMLButtonElement>(null)

  const remote = useDeviceHistory(info.id, limit)
  const color = kindColor[info.kind]
  const signed = kindSigned[info.kind]
  const formatValue = useMemo(() => kindValueFormatter(info.kind), [info.kind])
  const readings = latest ? deviceReadings(latest) : []

  // Choose the data source: backend history when available, else the live ring.
  const usingRemote = remote.status === 'success'
  const chartValues = usingRemote ? remote.points.map((p) => p.value) : liveHistory

  // Close on Escape; focus the close button on open.
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal" role="presentation" onClick={onClose}>
      <div
        className="modal__panel"
        role="dialog"
        aria-modal="true"
        aria-label={`${info.name} details`}
        onClick={(e) => e.stopPropagation()}
        style={{ ['--accent' as string]: color }}
      >
        <header className="modal__head">
          <div className="card__ident">
            <span className="card__kind">{kindLabel(info.kind)}</span>
            <h2 className="modal__name">{info.name}</h2>
            <span className="card__site">{info.site}</span>
          </div>
          <div className="modal__head-right">
            <DeviceStatusBadge status={status} />
            <button ref={closeRef} type="button" className="ghost-btn" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
        </header>

        {readings.length > 0 && (
          <dl className="modal__readings">
            {readings.map((r) => (
              <div className="reading" key={r.label}>
                <dt>{r.label}</dt>
                <dd>{r.value}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="modal__chart-head">
          <span className="tile__label">History</span>
          {remote.status !== 'unavailable' && (
            <div className="seg" role="group" aria-label="Time window">
              {WINDOWS.map((w) => (
                <button
                  key={w.limit}
                  type="button"
                  className={`seg__btn ${limit === w.limit ? 'seg__btn--on' : ''}`}
                  onClick={() => setLimit(w.limit)}
                  aria-pressed={limit === w.limit}
                >
                  {w.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="modal__chart">
          {remote.status === 'loading' && chartValues.length < 2 ? (
            <div className="chart chart--empty">
              <span className="banner__spinner" aria-hidden="true" /> Loading history…
            </div>
          ) : remote.status === 'error' ? (
            <div className="chart chart--empty">Couldn’t load history: {remote.error}</div>
          ) : (
            <HistoryChart values={chartValues} color={color} signed={signed} formatValue={formatValue} />
          )}
        </div>

        <footer className="modal__foot">
          {remote.status === 'unavailable'
            ? 'In-browser history (last ~48s). Run the backend for the full time series.'
            : usingRemote
              ? `${remote.points.length} samples from PostgreSQL via REST`
              : 'Live buffer'}
        </footer>
      </div>
    </div>
  )
}
