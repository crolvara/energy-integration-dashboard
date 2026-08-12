/**
 * EnergyGateway — a mock streaming transport that behaves like the real thing.
 *
 * The production dashboard would connect to a WebSocket (or SSE) endpoint
 * exposed by the integration layer. We don't have that backend here, so this
 * class emulates the same *contract*: you `connect()` with callbacks, receive an
 * `onOpen` with the device roster, then a stream of `onFrame` telemetry, and an
 * `onClose` when the link drops. The `useDeviceStream` hook is written against
 * this contract and would need only its transport swapped to talk to a real
 * `new WebSocket(url)` — the reconnect/staleness logic above it stays identical.
 *
 * It also exposes two *demo controls* — `triggerOutage()` and `injectFault()` —
 * so the connection-loss and device-fault edge states can be shown deliberately
 * during a walkthrough instead of waited for.
 */

import { DEVICES, FleetSimulator } from './fleet'
import { EventEvaluator, commandEvent, faultEvent } from '../lib/events'
import {
  REFUSAL_MS,
  SIMULATED_OUTAGE_MS,
  type StreamCallbacks,
  type StreamHandle,
} from '../lib/stream'
import type { DeviceCommand, FleetEvent } from '../types'

const TICK_MS = 1000 // 1 Hz telemetry — realistic for energy metering
const HANDSHAKE_MS = 350 // simulated connection setup latency

interface Connection {
  cb: StreamCallbacks
  open: boolean
}

export class EnergyGateway {
  private readonly sim = new FleetSimulator()
  private readonly evaluator = new EventEvaluator()
  private connections = new Set<Connection>()
  private readonly faults = new Set<string>()
  private timer: ReturnType<typeof setInterval> | null = null
  /** Epoch ms until which `connect()` pretends the gateway is unreachable. */
  private outageUntil = 0

  connect(cb: StreamCallbacks): StreamHandle {
    // Inside a simulated outage every attempt is "refused" after a beat, so
    // the client's reconnect/backoff path runs for real (mirrors WsClient).
    if (Date.now() < this.outageUntil) {
      const refusal = setTimeout(() => cb.onClose('connection refused'), REFUSAL_MS)
      return { close: () => clearTimeout(refusal) }
    }

    const conn: Connection = { cb, open: false }
    this.connections.add(conn)

    // Emulate async handshake latency before the stream opens.
    const handshake = setTimeout(() => {
      conn.open = true
      // No backing store in the mock: empty seed/backlog, but real control
      // positions so UI toggles stay in sync across reconnects.
      cb.onOpen(DEVICES, {
        seed: {},
        events: [],
        controls: { ...this.sim.getControls(), faulted: [...this.faults] },
      })
      this.ensureLoop()
    }, HANDSHAKE_MS)

    return {
      close: () => {
        clearTimeout(handshake)
        this.drop(conn, 'client closed')
      },
    }
  }

  /**
   * Simulate a network/backend outage: every open connection is dropped and
   * reconnects are refused for `SIMULATED_OUTAGE_MS`.
   */
  triggerOutage(): void {
    this.outageUntil = Date.now() + SIMULATED_OUTAGE_MS
    for (const conn of [...this.connections]) {
      this.drop(conn, 'connection lost')
    }
  }

  /** Toggle a device fault: it stops reporting and (when seen) reports `error`. */
  injectFault(deviceId: string): void {
    const faulted = !this.faults.has(deviceId)
    if (faulted) this.faults.add(deviceId)
    else this.faults.delete(deviceId)
    this.broadcastEvent(faultEvent(deviceId, faulted))
  }

  /** Apply a control command to the simulator and announce it as an event. */
  sendCommand({ deviceId, command, value }: DeviceCommand): void {
    this.sim.setControl(command, value)
    this.broadcastEvent(commandEvent(deviceId, command, value))
  }

  private drop(conn: Connection, reason: string): void {
    if (!this.connections.has(conn)) return
    this.connections.delete(conn)
    if (conn.open) conn.cb.onClose(reason)
    if (this.connections.size === 0) this.stopLoop()
  }

  private ensureLoop(): void {
    if (this.timer !== null) return
    this.timer = setInterval(() => {
      const frames = this.sim.tick(TICK_MS / 1000, this.faults)
      for (const conn of this.connections) {
        if (!conn.open) continue
        for (const frame of frames) conn.cb.onFrame(frame)
      }
      // Derive events from the same frames and fan them out.
      for (const frame of frames) {
        for (const event of this.evaluator.process(frame)) this.broadcastEvent(event)
      }
    }, TICK_MS)
  }

  private broadcastEvent(event: FleetEvent): void {
    for (const conn of this.connections) {
      if (conn.open) conn.cb.onEvent(event)
    }
  }

  private stopLoop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
}

/**
 * One shared gateway for the app, mirroring how a single WebSocket connection
 * would be shared. Exported so demo controls (outage/fault) can reach it.
 */
export const gateway = new EnergyGateway()
