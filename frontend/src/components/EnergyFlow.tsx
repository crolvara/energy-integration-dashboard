/**
 * EnergyFlow - the at-a-glance site summary. Four headline tiles derived from
 * the live telemetry: solar production, battery state, grid exchange, EV load.
 * The detail (voltage, temperature, faults, last-seen) lives in the cards below.
 */

import { findByKind, telemetryOf } from '../lib/selectors'
import {
  formatEnergy,
  formatPercent,
  formatPower,
} from '../lib/format'
import type { DeviceView } from '../hooks/useDeviceStream'
import { StatTile } from './StatTile'

const PLACEHOLDER = '-'

export function EnergyFlow({ devices }: { devices: readonly DeviceView[] }) {
  const inverterView = findByKind(devices, 'inverter')
  const batteryView = findByKind(devices, 'battery')
  const gridView = findByKind(devices, 'grid_meter')
  const evView = findByKind(devices, 'ev_charger')

  const inverter = telemetryOf(inverterView, 'inverter')
  const battery = telemetryOf(batteryView, 'battery')
  const grid = telemetryOf(gridView, 'grid_meter')
  const ev = telemetryOf(evView, 'ev_charger')

  // Solar --------------------------------------------------------------------
  const solarOffline = inverterView?.stale ?? true
  const solarValue = inverter && !solarOffline ? formatPower(inverter.acPowerKw) : PLACEHOLDER
  const solarSub = inverter ? `Today ${formatEnergy(inverter.todayKwh)}` : 'No data'

  // Battery ------------------------------------------------------------------
  const batteryOffline = batteryView?.stale ?? true
  const batteryValue = battery && !batteryOffline ? formatPercent(battery.soc) : PLACEHOLDER
  const batterySub = battery
    ? battery.powerKw > 0.05
      ? `Charging ${formatPower(battery.powerKw)}`
      : battery.powerKw < -0.05
        ? `Discharging ${formatPower(Math.abs(battery.powerKw))}`
        : 'Idle'
    : 'No data'

  // Grid ---------------------------------------------------------------------
  const gridOffline = gridView?.stale ?? true
  const gridValue = grid && !gridOffline ? formatPower(grid.powerKw, { signed: true }) : PLACEHOLDER
  const gridSub = grid
    ? grid.powerKw > 0.05
      ? 'Importing from grid'
      : grid.powerKw < -0.05
        ? 'Exporting to grid'
        : 'Balanced'
    : 'No data'

  // EV -----------------------------------------------------------------------
  const evOffline = evView?.stale ?? true
  const evValue =
    ev && !evOffline ? (ev.vehicleConnected ? formatPower(ev.powerKw) : 'Idle') : PLACEHOLDER
  const evSub = ev
    ? ev.vehicleConnected
      ? `Session ${formatEnergy(ev.sessionKwh)}`
      : 'No vehicle connected'
    : 'No data'

  return (
    <section className="flow" aria-label="Site energy summary">
      <StatTile
        label="Solar Production"
        value={solarValue}
        sub={solarSub}
        color="var(--c-solar)"
        history={inverterView?.history}
        dimmed={solarOffline}
      />
      <StatTile
        label="Home Battery"
        value={batteryValue}
        sub={batterySub}
        color="var(--c-battery)"
        history={batteryView?.history}
        dimmed={batteryOffline}
      />
      <StatTile
        label="Grid Exchange"
        value={gridValue}
        sub={gridSub}
        color="var(--c-grid)"
        history={gridView?.history}
        signed
        dimmed={gridOffline}
      />
      <StatTile
        label="EV Charger"
        value={evValue}
        sub={evSub}
        color="var(--c-ev)"
        history={evView?.history}
        dimmed={evOffline}
      />
    </section>
  )
}
