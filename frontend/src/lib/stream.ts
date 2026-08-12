/**
 * The streaming contract shared by every transport.
 *
 * Both the in-browser mock and the real WebSocket client implement
 * `EnergyClient`, so the `useDeviceStream` hook is written once against this
 * interface and never knows (or cares) which one is behind it.
 */

import type {
  ControlSnapshot,
  DeviceCommand,
  DeviceInfo,
  FleetEvent,
  Telemetry,
} from '../types'

/** Recent primary-metric values per device id, used to pre-fill sparklines. */
export type HistorySeed = Readonly<Record<string, readonly number[]>>

/**
 * Initial state delivered together with the roster when a stream opens, so the
 * UI starts (and re-syncs after a reconnect) from what the backend knows:
 * sparkline history, the persisted event backlog, and the control positions.
 * Transports without a backing store simply pass empty collections.
 */
export interface StreamSnapshot {
  readonly seed: HistorySeed
  /** Persisted recent events, any order (the consumer sorts and dedupes). */
  readonly events: readonly FleetEvent[]
  /** Control/fault positions, or null when the transport can't report them. */
  readonly controls: ControlSnapshot | null
}

export interface StreamCallbacks {
  /**
   * Fired once when the stream opens, with the device roster and the initial
   * snapshot (history seed, event backlog, control state).
   */
  onOpen: (devices: readonly DeviceInfo[], snapshot: StreamSnapshot) => void
  /** Fired for every telemetry frame. */
  onFrame: (frame: Telemetry) => void
  /** Fired for every operational event raised by the automation layer. */
  onEvent: (event: FleetEvent) => void
  /** Fired when the link drops, with a human-readable reason. */
  onClose: (reason: string) => void
}

export interface StreamHandle {
  /** Tear down this subscription. Idempotent. */
  close: () => void
}

/**
 * How long `simulateOutage()` keeps the backend "unreachable". Both transports
 * refuse (re)connections inside this window, so the demo exercises the real
 * client paths: growing backoff (attempts at ~1s/3s/7s), the staleness flip to
 * Offline at 5s, and — with the backend — the event backlog back-fill on
 * recovery. 7s is tuned so the third retry is the one that succeeds.
 */
export const SIMULATED_OUTAGE_MS = 7_000
/** Latency of a refused connection attempt (a beat, like a real TCP refusal). */
export const REFUSAL_MS = 300

/**
 * A live connection to the energy fleet plus the demo controls used to show
 * edge states on demand. One implementation talks to the FastAPI backend over
 * WebSocket/REST; the other simulates everything in the browser.
 */
export interface EnergyClient {
  readonly mode: 'mock' | 'ws'
  connect: (cb: StreamCallbacks) => StreamHandle
  /**
   * Demo control: drop the current connection and refuse reconnects for
   * `SIMULATED_OUTAGE_MS`, as if the backend went away for a few seconds.
   */
  simulateOutage: () => void
  /** Toggle a device fault (to demonstrate the stale/offline UI). */
  toggleFault: (deviceId: string) => void
  /** Send a control command back down to a device. */
  sendCommand: (command: DeviceCommand) => void
}
