/**
 * Runtime validation at the network boundary.
 *
 * Data arriving over the wire is `unknown` until proven otherwise - the server
 * could send a malformed frame, a schema could drift, a proxy could truncate a
 * message. These guards turn untrusted JSON into a typed `Telemetry` (or `null`)
 * so nothing downstream has to trust the network. Hand-written rather than via a
 * schema library, to keep the demo dependency-free and the checks explicit.
 */

import type {
  ControlSnapshot,
  DeviceInfo,
  DeviceKind,
  DeviceStatus,
  FleetEvent,
  Severity,
  Telemetry,
} from '../types'

type Rec = Record<string, unknown>

function isRecord(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null
}

function num(o: Rec, k: string): number | null {
  const v = o[k]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function str(o: Rec, k: string): string | null {
  const v = o[k]
  return typeof v === 'string' ? v : null
}

function bool(o: Rec, k: string): boolean | null {
  const v = o[k]
  return typeof v === 'boolean' ? v : null
}

const STATUSES: readonly DeviceStatus[] = [
  'online',
  'degraded',
  'error',
  'offline',
]
const KINDS: readonly DeviceKind[] = [
  'inverter',
  'battery',
  'ev_charger',
  'grid_meter',
]
const SEVERITIES: readonly Severity[] = ['info', 'warning', 'critical']

function asSeverity(v: string | null): Severity | null {
  return v !== null && (SEVERITIES as readonly string[]).includes(v)
    ? (v as Severity)
    : null
}

function asStatus(v: string | null): DeviceStatus | null {
  return v !== null && (STATUSES as readonly string[]).includes(v)
    ? (v as DeviceStatus)
    : null
}

function asKind(v: string | null): DeviceKind | null {
  return v !== null && (KINDS as readonly string[]).includes(v)
    ? (v as DeviceKind)
    : null
}

export function parseDeviceInfo(u: unknown): DeviceInfo | null {
  if (!isRecord(u)) return null
  const id = str(u, 'id')
  const kind = asKind(str(u, 'kind'))
  const name = str(u, 'name')
  const site = str(u, 'site')
  if (id === null || kind === null || name === null || site === null) return null
  return { id, kind, name, site }
}

export function parseEvent(u: unknown): FleetEvent | null {
  if (!isRecord(u)) return null
  const id = str(u, 'id')
  const ts = num(u, 'ts')
  const deviceId = str(u, 'deviceId')
  const severity = asSeverity(str(u, 'severity'))
  const code = str(u, 'code')
  const message = str(u, 'message')
  if (
    id === null ||
    ts === null ||
    deviceId === null ||
    severity === null ||
    code === null ||
    message === null
  ) {
    return null
  }
  return { id, ts, deviceId, severity, code, message }
}

/** Control/fault positions sent alongside the roster. Null on any mismatch. */
export function parseControls(u: unknown): ControlSnapshot | null {
  if (!isRecord(u)) return null
  const evPaused = bool(u, 'evPaused')
  const batteryHold = bool(u, 'batteryHold')
  const rawFaulted = u.faulted
  if (evPaused === null || batteryHold === null || !Array.isArray(rawFaulted)) {
    return null
  }
  const faulted = rawFaulted.filter((v): v is string => typeof v === 'string')
  return { evPaused, batteryHold, faulted }
}

export function parseDeviceRoster(u: unknown): DeviceInfo[] | null {
  if (!Array.isArray(u)) return null
  const out: DeviceInfo[] = []
  for (const item of u) {
    const info = parseDeviceInfo(item)
    if (info === null) return null
    out.push(info)
  }
  return out
}

/**
 * Parse one telemetry frame. Returns `null` on any shape mismatch; the caller
 * decides how to react (we simply drop the frame and log in dev).
 */
export function parseTelemetry(u: unknown): Telemetry | null {
  if (!isRecord(u)) return null
  const deviceId = str(u, 'deviceId')
  const timestamp = num(u, 'timestamp')
  const status = asStatus(str(u, 'status'))
  const kind = asKind(str(u, 'kind'))
  if (deviceId === null || timestamp === null || status === null || kind === null) {
    return null
  }
  const base = { deviceId, timestamp, status } as const

  switch (kind) {
    case 'inverter': {
      const acPowerKw = num(u, 'acPowerKw')
      const dcVoltage = num(u, 'dcVoltage')
      const todayKwh = num(u, 'todayKwh')
      if (acPowerKw === null || dcVoltage === null || todayKwh === null) return null
      return { kind, ...base, acPowerKw, dcVoltage, todayKwh }
    }
    case 'battery': {
      const soc = num(u, 'soc')
      const powerKw = num(u, 'powerKw')
      const temperatureC = num(u, 'temperatureC')
      if (soc === null || powerKw === null || temperatureC === null) return null
      return { kind, ...base, soc, powerKw, temperatureC }
    }
    case 'ev_charger': {
      const powerKw = num(u, 'powerKw')
      const sessionKwh = num(u, 'sessionKwh')
      const vehicleConnected = bool(u, 'vehicleConnected')
      if (powerKw === null || sessionKwh === null || vehicleConnected === null) {
        return null
      }
      return { kind, ...base, powerKw, sessionKwh, vehicleConnected }
    }
    case 'grid_meter': {
      const powerKw = num(u, 'powerKw')
      const frequencyHz = num(u, 'frequencyHz')
      if (powerKw === null || frequencyHz === null) return null
      return { kind, ...base, powerKw, frequencyHz }
    }
  }
}
