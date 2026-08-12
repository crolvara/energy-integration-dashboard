/**
 * Presentation helpers. Kept in one place so units and formatting stay
 * consistent across the UI (per the project convention: no inline formatting).
 */

import type { DeviceKind, Telemetry } from '../types'

/** Power with an explicit sign and unit, e.g. "+3.42 kW" / "−1.10 kW". */
export function formatPower(kw: number, { signed = false } = {}): string {
  const sign = signed ? (kw > 0 ? '+' : kw < 0 ? '−' : '') : ''
  return `${sign}${Math.abs(kw).toFixed(2)} kW`
}

export function formatEnergy(kwh: number): string {
  return `${kwh.toFixed(1)} kWh`
}

export function formatPercent(pct: number): string {
  return `${pct.toFixed(0)}%`
}

export function formatVoltage(v: number): string {
  return `${v.toFixed(0)} V`
}

export function formatTemp(c: number): string {
  return `${c.toFixed(1)} °C`
}

export function formatFrequency(hz: number): string {
  return `${hz.toFixed(2)} Hz`
}

/** Compact "3s ago" style relative time for a last-seen timestamp. */
export function formatAgo(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 1) return 'just now'
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  return `${m}m ${s % 60}s ago`
}

/** Human label for a device kind. */
export function kindLabel(kind: DeviceKind): string {
  switch (kind) {
    case 'inverter':
      return 'Solar Inverter'
    case 'battery':
      return 'Home Battery'
    case 'ev_charger':
      return 'EV Charger'
    case 'grid_meter':
      return 'Grid Meter'
  }
}

/**
 * The single most representative numeric reading for a device, used to drive
 * the sparkline history. Exhaustive over the telemetry union — adding a device
 * kind is a compile error until it's handled here.
 */
export function primaryMetric(t: Telemetry): number {
  switch (t.kind) {
    case 'inverter':
      return t.acPowerKw
    case 'battery':
      return t.soc
    case 'ev_charger':
      return t.powerKw
    case 'grid_meter':
      return t.powerKw
  }
}

export interface Reading {
  readonly label: string
  readonly value: string
}

/** The detailed, human-readable readings shown on a device card. Exhaustive. */
export function deviceReadings(t: Telemetry): readonly Reading[] {
  switch (t.kind) {
    case 'inverter':
      return [
        { label: 'AC Power', value: formatPower(t.acPowerKw) },
        { label: 'DC Voltage', value: formatVoltage(t.dcVoltage) },
        { label: 'Produced today', value: formatEnergy(t.todayKwh) },
      ]
    case 'battery':
      return [
        { label: 'State of charge', value: formatPercent(t.soc) },
        { label: 'Power', value: formatPower(t.powerKw, { signed: true }) },
        { label: 'Temperature', value: formatTemp(t.temperatureC) },
      ]
    case 'ev_charger':
      return [
        { label: 'Power', value: formatPower(t.powerKw) },
        { label: 'Session', value: formatEnergy(t.sessionKwh) },
        { label: 'Vehicle', value: t.vehicleConnected ? 'Connected' : 'Not connected' },
      ]
    case 'grid_meter':
      return [
        { label: 'Power', value: formatPower(t.powerKw, { signed: true }) },
        {
          label: 'Direction',
          value: t.powerKw > 0.05 ? 'Import' : t.powerKw < -0.05 ? 'Export' : 'Balanced',
        },
        { label: 'Frequency', value: formatFrequency(t.frequencyHz) },
      ]
  }
}
