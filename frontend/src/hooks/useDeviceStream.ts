/**
 * useDeviceStream - the single source of live fleet state for the UI.
 *
 * Responsibilities, all the things a real streaming client has to get right:
 *   1. Own the connection lifecycle (connecting → open → reconnecting → …).
 *   2. Reconnect automatically with capped exponential backoff after a drop.
 *   3. Fold the telemetry stream into a per-device view + a short history ring
 *      for sparklines.
 *   4. Detect staleness on a wall clock: a device that stops reporting is shown
 *      as `offline` even though no "offline" frame ever arrives - this is how
 *      you notice a dead Modbus link in the field.
 *
 * It talks only to the `EnergyClient` interface, so it's identical whether the
 * data comes from the WebSocket backend or the in-browser mock.
 */

import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { client } from '../lib/client'
import { primaryMetric } from '../lib/format'
import type { StreamHandle, StreamSnapshot } from '../lib/stream'
import type {
  ConnectionState,
  ControlSnapshot,
  DeviceCommand,
  DeviceInfo,
  DeviceStatus,
  FleetEvent,
  Telemetry,
} from '../types'

const HISTORY_LEN = 48 // ~48s of 1 Hz samples in the sparkline ring
const STALE_MS = 5_000 // no frame for this long ⇒ treat device as offline
const MAX_BACKOFF_MS = 10_000
const EVENT_CAP = 60 // keep the most recent N events

// --- Reducer state -----------------------------------------------------------

interface DeviceRuntime {
  readonly info: DeviceInfo
  readonly latest: Telemetry | null
  readonly history: readonly number[]
  /**
   * Epoch ms (client clock) when the last frame *arrived*; 0 = not seen yet.
   * Receive time, not the frame's own timestamp - staleness must not depend
   * on the device/server clock agreeing with ours.
   */
  readonly lastSeen: number
}

interface ReconnectInfo {
  readonly attempt: number
  /** Epoch ms at which the next retry fires (for the countdown UI). */
  readonly nextRetryAt: number
}

interface StreamState {
  readonly connectionState: ConnectionState
  readonly order: readonly string[]
  readonly devices: Readonly<Record<string, DeviceRuntime>>
  readonly events: readonly FleetEvent[]
  /** Control/fault positions as of the last (re)connect; null before that. */
  readonly controls: ControlSnapshot | null
  readonly reconnect: ReconnectInfo | null
  readonly lastReason: string | null
}

type Action =
  | { type: 'connecting' }
  | { type: 'open'; devices: readonly DeviceInfo[]; snapshot: StreamSnapshot }
  | { type: 'frame'; frame: Telemetry }
  | { type: 'event'; event: FleetEvent }
  | { type: 'closed'; reason: string }
  | { type: 'reconnecting'; attempt: number; nextRetryAt: number }

const initialState: StreamState = {
  connectionState: 'connecting',
  order: [],
  devices: {},
  events: [],
  controls: null,
  reconnect: null,
  lastReason: null,
}

function ring(prev: readonly number[], value: number): number[] {
  const next = prev.length >= HISTORY_LEN ? prev.slice(1) : prev.slice()
  next.push(value)
  return next
}

function reducer(state: StreamState, action: Action): StreamState {
  switch (action.type) {
    case 'connecting':
      return { ...state, connectionState: 'connecting' }

    case 'open': {
      // Preserve any history we already had (reconnect), else use the seed.
      const devices: Record<string, DeviceRuntime> = {}
      for (const info of action.devices) {
        const existing = state.devices[info.id]
        const seeded = action.snapshot.seed[info.id]
        devices[info.id] = existing ?? {
          info,
          latest: null,
          history: seeded ? seeded.slice(-HISTORY_LEN) : [],
          lastSeen: 0,
        }
      }
      // Merge the persisted backlog with whatever is already on screen. Event
      // ids are stable across REST and the stream (`db-<row>` from the
      // backend), so a Map keyed by id dedupes the overlap.
      const byId = new Map<string, FleetEvent>()
      for (const e of [...state.events, ...action.snapshot.events]) {
        byId.set(e.id, e)
      }
      const events = [...byId.values()]
        .sort((a, b) => b.ts - a.ts)
        .slice(0, EVENT_CAP)
      return {
        ...state,
        connectionState: 'open',
        order: action.devices.map((d) => d.id),
        devices,
        events,
        controls: action.snapshot.controls ?? state.controls,
        reconnect: null,
        lastReason: null,
      }
    }

    case 'frame': {
      const { frame } = action
      const rt = state.devices[frame.deviceId]
      if (!rt) return state // frame for an unknown device - ignore
      return {
        ...state,
        devices: {
          ...state.devices,
          [frame.deviceId]: {
            ...rt,
            latest: frame,
            history: ring(rt.history, primaryMetric(frame)),
            lastSeen: Date.now(),
          },
        },
      }
    }

    case 'event':
      return {
        ...state,
        events: [action.event, ...state.events].slice(0, EVENT_CAP),
      }

    case 'closed':
      return { ...state, connectionState: 'closed', lastReason: action.reason }

    case 'reconnecting':
      return {
        ...state,
        connectionState: 'reconnecting',
        reconnect: { attempt: action.attempt, nextRetryAt: action.nextRetryAt },
      }
  }
}

// --- Public view -------------------------------------------------------------

export interface DeviceView {
  readonly info: DeviceInfo
  readonly latest: Telemetry | null
  readonly history: readonly number[]
  readonly lastSeen: number
  readonly stale: boolean
  /** Effective status, with staleness collapsed to `offline`. */
  readonly status: DeviceStatus
}

export interface DeviceStreamResult {
  readonly mode: 'mock' | 'ws'
  readonly connectionState: ConnectionState
  readonly devices: readonly DeviceView[]
  readonly events: readonly FleetEvent[]
  /** Control/fault positions from the last (re)connect, for UI toggle sync. */
  readonly controls: ControlSnapshot | null
  readonly reconnect: ReconnectInfo | null
  readonly lastReason: string | null
  /** Wall-clock now, ticking each second - exported so views can format "ago". */
  readonly now: number
  readonly simulateOutage: () => void
  readonly toggleFault: (deviceId: string) => void
  readonly sendCommand: (command: DeviceCommand) => void
}

export function useDeviceStream(): DeviceStreamResult {
  const [state, dispatch] = useReducer(reducer, initialState)
  const [now, setNow] = useState<number>(() => Date.now())

  // Keep a stable dispatch reference for the connection effect.
  const dispatchRef = useRef(dispatch)
  dispatchRef.current = dispatch

  // Connection + reconnect lifecycle. Runs once; fully self-cleaning.
  useEffect(() => {
    let handle: StreamHandle | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0
    let disposed = false

    const open = (): void => {
      handle = client.connect({
        onOpen: (devices, snapshot) => {
          attempt = 0
          dispatchRef.current({ type: 'open', devices, snapshot })
        },
        onFrame: (frame) => dispatchRef.current({ type: 'frame', frame }),
        onEvent: (event) => dispatchRef.current({ type: 'event', event }),
        onClose: (reason) => {
          if (disposed) return
          dispatchRef.current({ type: 'closed', reason })
          scheduleReconnect()
        },
      })
    }

    const scheduleReconnect = (): void => {
      attempt += 1
      const delay = Math.min(1000 * 2 ** (attempt - 1), MAX_BACKOFF_MS)
      dispatchRef.current({
        type: 'reconnecting',
        attempt,
        nextRetryAt: Date.now() + delay,
      })
      retryTimer = setTimeout(() => {
        if (disposed) return
        open()
      }, delay)
    }

    dispatchRef.current({ type: 'connecting' })
    open()

    return () => {
      disposed = true
      if (retryTimer !== null) clearTimeout(retryTimer)
      handle?.close()
    }
  }, [])

  // Wall clock for staleness + relative-time formatting.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  // Stable, correctly-bound control callbacks (client may be a class instance).
  const controls = useMemo(
    () => ({
      simulateOutage: () => client.simulateOutage(),
      toggleFault: (deviceId: string) => client.toggleFault(deviceId),
      sendCommand: (command: DeviceCommand) => client.sendCommand(command),
    }),
    [],
  )

  const devices = useMemo<readonly DeviceView[]>(() => {
    return state.order.map((id) => {
      const rt = state.devices[id]!
      const stale = rt.lastSeen > 0 && now - rt.lastSeen > STALE_MS
      const status: DeviceStatus = stale
        ? 'offline'
        : (rt.latest?.status ?? 'online')
      return {
        info: rt.info,
        latest: rt.latest,
        history: rt.history,
        lastSeen: rt.lastSeen,
        stale,
        status,
      }
    })
  }, [state.order, state.devices, now])

  return {
    mode: client.mode,
    connectionState: state.connectionState,
    devices,
    events: state.events,
    controls: state.controls,
    reconnect: state.reconnect,
    lastReason: state.lastReason,
    now,
    simulateOutage: controls.simulateOutage,
    toggleFault: controls.toggleFault,
    sendCommand: controls.sendCommand,
  }
}
