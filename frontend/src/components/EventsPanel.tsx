/**
 * EventsPanel — a live log of operational events raised by the automation
 * layer (faults, threshold breaches, EV/battery lifecycle, control actions).
 * Newest first, severity colour-coded and labelled.
 */

import { formatAgo } from '../lib/format'
import type { FleetEvent, Severity } from '../types'

const TONE: Record<Severity, string> = {
  info: 'muted',
  warning: 'warn',
  critical: 'error',
}

interface EventsPanelProps {
  readonly events: readonly FleetEvent[]
  readonly now: number
}

export function EventsPanel({ events, now }: EventsPanelProps) {
  return (
    <section className="events" aria-label="Recent events">
      <header className="events__head">
        <span className="tile__label">Events</span>
        {events.length > 0 && <span className="events__count">{events.length}</span>}
      </header>

      {events.length === 0 ? (
        <p className="events__empty">
          No events yet. Inject a fault, pause the EV, or wait for the next charging session.
        </p>
      ) : (
        <ul className="events__list">
          {events.map((e) => (
            <li className="event" key={e.id}>
              <span className={`badge badge--${TONE[e.severity]} event__sev`}>
                <span className="badge__dot" aria-hidden="true" />
                {e.severity}
              </span>
              <span className="event__msg">{e.message}</span>
              <time className="event__time">{formatAgo(e.ts, now)}</time>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
