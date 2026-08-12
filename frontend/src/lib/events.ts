/**
 * Client-side event evaluator, used by the in-browser mock. It turns the raw
 * telemetry stream into edge-triggered operational events (one crossing → one
 * event). The FastAPI backend has an equivalent evaluator in Python; in `ws`
 * mode the events arrive from there instead. Both share the exact event shape.
 */

import { DEVICES } from '../simulator/fleet'
import { formatEnergy, formatFrequency, formatPercent, formatTemp } from './format'
import type { FleetEvent, Severity, Telemetry } from '../types'

const SOC_LOW = 15
const TEMP_HIGH = 34
const SOC_FULL = 99.5
const FREQ_MIN = 49.8
const FREQ_MAX = 50.2

const NAME = new Map(DEVICES.map((d) => [d.id, d.name]))

let seq = 0
function makeEvent(
  deviceId: string,
  severity: Severity,
  code: string,
  message: string,
): FleetEvent {
  return { id: `evt-${++seq}`, ts: Date.now(), deviceId, severity, code, message }
}

function label(deviceId: string): string {
  return NAME.get(deviceId) ?? deviceId
}

interface DevFlags {
  socLow: boolean
  tempHigh: boolean
  full: boolean
  freqBad: boolean
  evConn: boolean
  lastSession: number
}

function emptyFlags(): DevFlags {
  return { socLow: false, tempHigh: false, full: false, freqBad: false, evConn: false, lastSession: 0 }
}

export class EventEvaluator {
  private state = new Map<string, DevFlags>()

  /** Process one telemetry frame, returning any events its transitions raise. */
  process(frame: Telemetry): FleetEvent[] {
    const flags = this.state.get(frame.deviceId) ?? emptyFlags()
    const events: FleetEvent[] = []

    switch (frame.kind) {
      case 'battery': {
        const low = frame.soc < SOC_LOW
        if (low && !flags.socLow) {
          events.push(makeEvent(frame.deviceId, 'warning', 'battery_low', `Battery low (${formatPercent(frame.soc)})`))
        }
        flags.socLow = low

        const hot = frame.temperatureC > TEMP_HIGH
        if (hot && !flags.tempHigh) {
          events.push(makeEvent(frame.deviceId, 'warning', 'battery_hot', `Battery temperature high (${formatTemp(frame.temperatureC)})`))
        }
        flags.tempHigh = hot

        const full = frame.soc >= SOC_FULL
        if (full && !flags.full) {
          events.push(makeEvent(frame.deviceId, 'info', 'battery_full', 'Battery fully charged'))
        }
        flags.full = full
        break
      }
      case 'grid_meter': {
        const bad = frame.frequencyHz < FREQ_MIN || frame.frequencyHz > FREQ_MAX
        if (bad && !flags.freqBad) {
          events.push(makeEvent(frame.deviceId, 'warning', 'grid_freq', `Grid frequency out of range (${formatFrequency(frame.frequencyHz)})`))
        }
        flags.freqBad = bad
        break
      }
      case 'ev_charger': {
        if (frame.vehicleConnected && !flags.evConn) {
          events.push(makeEvent(frame.deviceId, 'info', 'ev_connected', 'EV connected — charging started'))
        }
        if (!frame.vehicleConnected && flags.evConn) {
          events.push(makeEvent(frame.deviceId, 'info', 'ev_complete', `EV charging complete (${formatEnergy(flags.lastSession)})`))
        }
        flags.evConn = frame.vehicleConnected
        flags.lastSession = frame.sessionKwh
        break
      }
      case 'inverter':
        break
    }

    this.state.set(frame.deviceId, flags)
    return events
  }
}

/** A fault inject/clear event (raised from the control path, not the stream). */
export function faultEvent(deviceId: string, faulted: boolean): FleetEvent {
  return faulted
    ? makeEvent(deviceId, 'critical', 'fault_injected', `${label(deviceId)} reported a fault`)
    : makeEvent(deviceId, 'info', 'fault_cleared', `${label(deviceId)} fault cleared`)
}

/** A control-command event (EV pause/resume, battery hold/auto). */
export function commandEvent(deviceId: string, command: string, value: boolean): FleetEvent {
  const messages: Record<string, [string, string]> = {
    ev_pause: ['EV charging paused', 'EV charging resumed'],
    battery_hold: ['Battery set to hold', 'Battery set to auto'],
  }
  const pair = messages[command]
  const message = pair ? (value ? pair[0] : pair[1]) : `${command} = ${value}`
  return makeEvent(deviceId, 'info', command, message)
}
