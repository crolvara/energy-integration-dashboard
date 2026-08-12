/**
 * DeviceCard — full detail for a single device: identity, live status,
 * a sparkline of its primary metric, its individual readings, and when it was
 * last seen. The "fault" toggle is a demo control that makes the device stop
 * reporting so the stale → offline handling can be shown deliberately.
 */

import { deviceReadings, formatAgo, kindLabel } from '../lib/format'
import { kindColor, kindSigned } from '../lib/deviceViz'
import type { DeviceView } from '../hooks/useDeviceStream'
import { DeviceStatusBadge } from './StatusBadges'
import { Sparkline } from './Sparkline'

export interface DeviceControl {
  readonly active: boolean
  readonly labelOn: string
  readonly labelOff: string
  readonly onToggle: () => void
}

interface DeviceCardProps {
  readonly device: DeviceView
  readonly now: number
  readonly faulted: boolean
  readonly control?: DeviceControl | undefined
  readonly onToggleFault: (deviceId: string) => void
  readonly onOpenDetail: (deviceId: string) => void
}

export function DeviceCard({
  device,
  now,
  faulted,
  control,
  onToggleFault,
  onOpenDetail,
}: DeviceCardProps) {
  const { info, latest, history, status, stale, lastSeen } = device
  const color = kindColor[info.kind]
  const readings = latest ? deviceReadings(latest) : []

  return (
    <article className={`card ${stale ? 'card--stale' : ''}`} style={{ ['--accent' as string]: color }}>
      <header className="card__head">
        <div className="card__ident">
          <span className="card__kind">{kindLabel(info.kind)}</span>
          <h3 className="card__name">{info.name}</h3>
          <span className="card__site">{info.site}</span>
        </div>
        <DeviceStatusBadge status={status} />
      </header>

      <button
        type="button"
        className="card__spark card__spark--btn"
        onClick={() => onOpenDetail(info.id)}
        title="Open history"
        aria-label={`Open history for ${info.name}`}
      >
        <Sparkline
          values={history}
          color={color}
          signed={kindSigned[info.kind]}
          width={320}
          height={48}
          ariaLabel={`${info.name} recent trend`}
        />
      </button>

      <dl className="card__readings">
        {readings.length > 0 ? (
          readings.map((r) => (
            <div className="reading" key={r.label}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))
        ) : (
          <div className="reading reading--empty">
            <dt>Awaiting telemetry…</dt>
            <dd>—</dd>
          </div>
        )}
      </dl>

      <footer className="card__foot">
        <span className="card__seen">
          {lastSeen > 0 ? `Updated ${formatAgo(lastSeen, now)}` : 'No data yet'}
        </span>
        <div className="card__actions">
          {control && (
            <button
              type="button"
              className={`ghost-btn ${control.active ? 'ghost-btn--active' : ''}`}
              onClick={control.onToggle}
            >
              {control.active ? control.labelOn : control.labelOff}
            </button>
          )}
          <button type="button" className="ghost-btn" onClick={() => onOpenDetail(info.id)}>
            History
          </button>
          <button
            type="button"
            className={`ghost-btn ${faulted ? 'ghost-btn--active' : ''}`}
            onClick={() => onToggleFault(info.id)}
            title="Simulate a device fault: it stops reporting and goes offline"
          >
            {faulted ? 'Clear fault' : 'Inject fault'}
          </button>
        </div>
      </footer>
    </article>
  )
}
