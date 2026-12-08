/**
 * FleetSimulator - a coherent physics model of one residential energy site.
 *
 * This stands in for the *backend*: in production these numbers would arrive
 * from real hardware (Modbus registers on the inverter & meter, a vendor cloud
 * API on the EV charger, a BMS on the battery) and be normalised by the
 * integration layer. Here we generate them so the dashboard has something
 * realistic and *internally consistent* to render - surplus solar charges the
 * battery, then exports to grid; a deficit discharges the battery, then imports.
 *
 * The simulator owns no transport concerns; `gateway.ts` wraps it in a
 * stream-like connection. Keeping physics and transport separate keeps each
 * trivially testable.
 */

import type { DeviceInfo, Telemetry } from '../types'

export const SITE = 'Residential Site · #A12'

export const DEVICES: readonly DeviceInfo[] = [
  { id: 'inv-1', kind: 'inverter', name: 'Inverter · Roof South', site: SITE },
  { id: 'bat-1', kind: 'battery', name: 'Home Battery · 10 kWh', site: SITE },
  { id: 'evc-1', kind: 'ev_charger', name: 'EV Charger · Driveway', site: SITE },
  { id: 'mtr-1', kind: 'grid_meter', name: 'Grid Meter · Utility Point', site: SITE },
] as const

// --- Physical constants of the modelled site ---------------------------------
const BATTERY_CAPACITY_KWH = 10
const BATTERY_MAX_POWER_KW = 3.6
const BATTERY_MIN_SOC = 10
const BATTERY_MAX_SOC = 100
const INVERTER_PEAK_KW = 8
const EV_CHARGE_POWER_KW = 7.4
const EV_SESSION_TARGET_KWH = 22
const BASE_HOUSE_LOAD_KW = 0.4
const NOMINAL_GRID_HZ = 50

/** A device id that is currently faulted (for the "inject fault" demo control). */
type FaultSet = ReadonlySet<string>

interface SiteState {
  /** Virtual time of day, hours in [0, 24). */
  hourOfDay: number
  batterySoc: number
  inverterTodayKwh: number
  evSessionKwh: number
  evConnected: boolean
}

/** Gaussian-ish daylight curve: 0 before dawn / after dusk, peak at solar noon. */
function solarFactor(hour: number): number {
  // Production window ~ 6:00–20:00, peak at 13:00.
  const peak = 13
  const halfWidth = 5.5
  const x = (hour - peak) / halfWidth
  const bell = Math.exp(-(x * x))
  return hour < 6 || hour > 20 ? 0 : bell
}

/** Small bounded noise in [-amp, amp]. */
function jitter(amp: number): number {
  return (Math.random() * 2 - 1) * amp
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function round(v: number, dp = 2): number {
  const f = 10 ** dp
  return Math.round(v * f) / f
}

export class FleetSimulator {
  private state: SiteState = {
    hourOfDay: 11.3, // start late morning so there's immediate production
    batterySoc: 64,
    inverterTodayKwh: 18.4,
    evSessionKwh: 0,
    evConnected: false,
  }

  /** Control overrides set from the UI (the "automation layer" being steered). */
  private evPaused = false
  private batteryHold = false

  setControl(command: 'ev_pause' | 'battery_hold', value: boolean): void {
    if (command === 'ev_pause') this.evPaused = value
    else this.batteryHold = value
  }

  /** Current control positions, reported in the roster snapshot on connect. */
  getControls(): { evPaused: boolean; batteryHold: boolean } {
    return { evPaused: this.evPaused, batteryHold: this.batteryHold }
  }

  /** Advance the model by `dtSeconds` of real time and emit a frame per device. */
  tick(dtSeconds: number, faults: FaultSet): Telemetry[] {
    const s = this.state

    // Virtual clock: ~10 real seconds per virtual hour → a full day in ~4 min,
    // fast enough to watch the solar curve move during a demo.
    const virtualHours = dtSeconds * 0.1
    s.hourOfDay = (s.hourOfDay + virtualHours) % 24
    const dtHours = virtualHours

    // --- Solar production (inverter) ---
    const solar = clamp(
      INVERTER_PEAK_KW * solarFactor(s.hourOfDay) + jitter(0.15),
      0,
      INVERTER_PEAK_KW,
    )
    s.inverterTodayKwh += solar * dtHours

    // --- EV charger: vehicles connect/disconnect stochastically ---
    if (!s.evConnected && Math.random() < 0.02) {
      s.evConnected = true
      s.evSessionKwh = 0
    }
    let evPower = 0
    if (s.evConnected && !this.evPaused) {
      evPower = EV_CHARGE_POWER_KW
      s.evSessionKwh += evPower * dtHours
      if (s.evSessionKwh >= EV_SESSION_TARGET_KWH) {
        s.evConnected = false // session complete, unplug
      }
    }

    // --- House load (baseline + appliances + EV) ---
    const houseLoad = BASE_HOUSE_LOAD_KW + Math.max(0, jitter(0.6)) + evPower

    // --- Battery orchestration: the "automation layer" in miniature ---
    // Surplus charges the battery first; deficit discharges it first. Whatever
    // the battery cannot absorb/supply spills over to the grid meter.
    const surplus = solar - houseLoad
    let batteryPower = 0 // + charging, - discharging
    if (this.batteryHold) {
      batteryPower = 0 // held: all surplus/deficit goes to the grid
    } else if (surplus > 0 && s.batterySoc < BATTERY_MAX_SOC) {
      batteryPower = Math.min(surplus, BATTERY_MAX_POWER_KW)
    } else if (surplus < 0 && s.batterySoc > BATTERY_MIN_SOC) {
      batteryPower = Math.max(surplus, -BATTERY_MAX_POWER_KW)
    }
    s.batterySoc = clamp(
      s.batterySoc + (batteryPower * dtHours) / BATTERY_CAPACITY_KWH * 100,
      BATTERY_MIN_SOC,
      BATTERY_MAX_SOC,
    )

    // --- Grid meter closes the energy balance ---
    // load + battery_charge - solar; positive = import, negative = export.
    const gridPower = houseLoad + batteryPower - solar

    const now = Date.now()

    const frames: Telemetry[] = [
      {
        kind: 'inverter',
        deviceId: 'inv-1',
        timestamp: now,
        status: faults.has('inv-1') ? 'error' : 'online',
        acPowerKw: round(solar),
        dcVoltage: round(solar > 0.1 ? 380 + jitter(12) : 0, 0),
        todayKwh: round(s.inverterTodayKwh, 1),
      },
      {
        kind: 'battery',
        deviceId: 'bat-1',
        timestamp: now,
        status: faults.has('bat-1')
          ? 'error'
          : s.batterySoc <= BATTERY_MIN_SOC + 0.5
            ? 'degraded'
            : 'online',
        soc: round(s.batterySoc, 1),
        powerKw: round(batteryPower),
        temperatureC: round(24 + Math.abs(batteryPower) * 1.5 + jitter(0.4), 1),
      },
      {
        kind: 'ev_charger',
        deviceId: 'evc-1',
        timestamp: now,
        status: faults.has('evc-1') ? 'error' : 'online',
        powerKw: round(evPower),
        sessionKwh: round(s.evSessionKwh, 1),
        vehicleConnected: s.evConnected,
      },
      {
        kind: 'grid_meter',
        deviceId: 'mtr-1',
        timestamp: now,
        status: faults.has('mtr-1') ? 'error' : 'online',
        powerKw: round(gridPower),
        frequencyHz: round(NOMINAL_GRID_HZ + jitter(0.05), 2),
      },
    ]

    // A faulted device stops reporting fresh values; drop its frame entirely so
    // the client's staleness detection is what surfaces the problem.
    return frames.filter((f) => !faults.has(f.deviceId))
  }
}
