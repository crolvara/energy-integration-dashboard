/** Per-kind visual settings shared by the device card and the drill-down. */

import { formatPercent, formatPower } from './format'
import type { DeviceKind } from '../types'

export const kindColor: Record<DeviceKind, string> = {
  inverter: 'var(--c-solar)',
  battery: 'var(--c-battery)',
  grid_meter: 'var(--c-grid)',
  ev_charger: 'var(--c-ev)',
}

/** Metrics that swing negative want a zero baseline in charts. */
export const kindSigned: Record<DeviceKind, boolean> = {
  inverter: false,
  battery: false,
  grid_meter: true,
  ev_charger: false,
}

/** Formatter for a device's primary metric (matches `primaryMetric`). */
export function kindValueFormatter(kind: DeviceKind): (v: number) => string {
  switch (kind) {
    case 'inverter':
    case 'ev_charger':
      return (v) => formatPower(v)
    case 'battery':
      return (v) => formatPercent(v)
    case 'grid_meter':
      return (v) => formatPower(v, { signed: true })
  }
}
