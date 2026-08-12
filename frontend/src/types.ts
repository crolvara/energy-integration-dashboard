/**
 * Domain model for the energy device fleet.
 *
 * Every physical asset (inverter, battery, EV charger, grid meter) is an
 * "external system" that, in production, speaks its own dialect — Modbus TCP
 * registers for inverters/meters, vendor REST/cloud APIs for chargers, etc.
 * The integration layer normalises all of that into the single `Telemetry`
 * shape below, which is what the UI consumes.
 *
 * We model telemetry as a discriminated union on `kind`, so the compiler
 * forces every consumer to handle each device type exhaustively.
 */

export type DeviceKind = 'inverter' | 'battery' | 'ev_charger' | 'grid_meter'

/**
 * Operational health of a device, independent of its live readings.
 * - online:   reporting normally
 * - degraded: reporting, but a value is out of expected range
 * - error:    device reported a fault
 * - offline:  no telemetry (derived by the client from staleness)
 */
export type DeviceStatus = 'online' | 'degraded' | 'error' | 'offline'

/** Fields every telemetry frame carries, regardless of device kind. */
interface TelemetryBase {
  readonly deviceId: string
  /** Epoch milliseconds when the device produced this frame. */
  readonly timestamp: number
  readonly status: DeviceStatus
}

/** Solar inverter: converts DC from the panels into AC production. */
export interface InverterTelemetry extends TelemetryBase {
  readonly kind: 'inverter'
  /** Instantaneous AC production, kW (>= 0). */
  readonly acPowerKw: number
  /** DC string voltage, V. */
  readonly dcVoltage: number
  /** Energy produced since local midnight, kWh. */
  readonly todayKwh: number
}

/** Home battery: stores surplus, discharges on deficit. */
export interface BatteryTelemetry extends TelemetryBase {
  readonly kind: 'battery'
  /** State of charge, 0–100 %. */
  readonly soc: number
  /** Power flow, kW. Positive = charging, negative = discharging. */
  readonly powerKw: number
  /** Cell temperature, °C. */
  readonly temperatureC: number
}

/** EV charger: draws power when a vehicle is plugged in. */
export interface EvChargerTelemetry extends TelemetryBase {
  readonly kind: 'ev_charger'
  /** Charging power, kW (>= 0). */
  readonly powerKw: number
  /** Energy delivered in the current session, kWh. */
  readonly sessionKwh: number
  /** Whether a vehicle is currently connected. */
  readonly vehicleConnected: boolean
}

/** Grid meter: the connection point to the utility. */
export interface GridMeterTelemetry extends TelemetryBase {
  readonly kind: 'grid_meter'
  /** Power at the grid point, kW. Positive = import, negative = export. */
  readonly powerKw: number
  /** Grid frequency, Hz. */
  readonly frequencyHz: number
}

export type Telemetry =
  | InverterTelemetry
  | BatteryTelemetry
  | EvChargerTelemetry
  | GridMeterTelemetry

/** Narrow a telemetry union member by kind (small ergonomic helper). */
export type TelemetryOf<K extends DeviceKind> = Extract<Telemetry, { kind: K }>

/** Static metadata about a device, sent once when the fleet is described. */
export interface DeviceInfo {
  readonly id: string
  readonly kind: DeviceKind
  /** Human-friendly label, e.g. "Inverter · Roof South". */
  readonly name: string
  /** Site the device belongs to, e.g. "Residential Site · #A12". */
  readonly site: string
}

/**
 * Connection lifecycle of the live stream, mirroring how a real WebSocket /
 * SSE client behaves. `reconnecting` is our own state while backoff is ticking.
 */
export type ConnectionState =
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'closed'

export type Severity = 'info' | 'warning' | 'critical'

/**
 * An operational event raised by the automation layer — a device fault, a
 * threshold breach, or a lifecycle change (EV connected, battery full, …).
 * Edge-triggered, so one crossing produces exactly one event.
 */
export interface FleetEvent {
  readonly id: string
  readonly ts: number
  readonly deviceId: string
  readonly severity: Severity
  readonly code: string
  readonly message: string
}

/** A control command sent from the UI back down to a device. */
export interface DeviceCommand {
  readonly deviceId: string
  readonly command: 'ev_pause' | 'battery_hold'
  readonly value: boolean
}

/**
 * Current control/fault state of the fleet, delivered with the roster when a
 * stream opens. Lets the UI's toggles reflect reality after a reload or a
 * reconnect instead of assuming everything starts in the default position.
 */
export interface ControlSnapshot {
  readonly evPaused: boolean
  readonly batteryHold: boolean
  /** Device ids currently faulted (demo control). */
  readonly faulted: readonly string[]
}
