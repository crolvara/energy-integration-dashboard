/**
 * Small status indicators. Status is always conveyed by text as well as colour
 * (never colour alone) so the UI stays legible for colour-blind users.
 */

import type { ConnectionState, DeviceStatus } from '../types'

const DEVICE_STATUS: Record<DeviceStatus, { label: string; tone: string }> = {
  online: { label: 'Online', tone: 'ok' },
  degraded: { label: 'Degraded', tone: 'warn' },
  error: { label: 'Error', tone: 'error' },
  offline: { label: 'Offline', tone: 'muted' },
}

export function DeviceStatusBadge({ status }: { status: DeviceStatus }) {
  const { label, tone } = DEVICE_STATUS[status]
  return (
    <span className={`badge badge--${tone}`}>
      <span className="badge__dot" aria-hidden="true" />
      {label}
    </span>
  )
}

const CONNECTION: Record<ConnectionState, { label: string; tone: string }> = {
  connecting: { label: 'Connecting…', tone: 'warn' },
  open: { label: 'Live', tone: 'ok' },
  reconnecting: { label: 'Reconnecting', tone: 'warn' },
  closed: { label: 'Disconnected', tone: 'error' },
}

interface ConnectionBadgeProps {
  readonly state: ConnectionState
  readonly countdownS: number | null
}

export function ConnectionBadge({ state, countdownS }: ConnectionBadgeProps) {
  const { label, tone } = CONNECTION[state]
  const live = state === 'open'
  return (
    <span
      className={`badge badge--${tone} ${live ? 'badge--pulse' : ''}`}
      role="status"
      aria-live="polite"
    >
      <span className="badge__dot" aria-hidden="true" />
      {label}
      {state === 'reconnecting' && countdownS !== null && countdownS > 0
        ? ` in ${countdownS}s`
        : ''}
    </span>
  )
}
