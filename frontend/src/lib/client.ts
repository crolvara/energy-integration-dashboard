/**
 * Transport selection: one `EnergyClient`, two implementations.
 *
 *  - MockClient  - drives the in-browser FleetSimulator. Zero dependencies,
 *                  always works, used by default so `npm run dev` needs nothing.
 *  - WsClient    - talks to the FastAPI backend: a WebSocket for the live
 *                  stream, REST for the history seed and demo controls.
 *
 * `createClient()` picks one from `VITE_TRANSPORT` at build time. The hook above
 * both is identical either way - swapping the data source is a one-line change.
 */

import { gateway } from '../simulator/gateway'
import { API_URL, TRANSPORT, WS_URL } from './config'
import {
  REFUSAL_MS,
  SIMULATED_OUTAGE_MS,
  type EnergyClient,
  type HistorySeed,
  type StreamCallbacks,
  type StreamHandle,
} from './stream'
import type { DeviceCommand, FleetEvent } from '../types'
import { parseControls, parseDeviceRoster, parseEvent, parseTelemetry } from './validate'

// --- Mock: the in-browser simulator ------------------------------------------

const mockClient: EnergyClient = {
  mode: 'mock',
  connect: (cb) => gateway.connect(cb),
  simulateOutage: () => gateway.triggerOutage(),
  toggleFault: (id) => gateway.injectFault(id),
  sendCommand: (cmd) => gateway.sendCommand(cmd),
}

// --- WebSocket: the real FastAPI backend -------------------------------------

/** Best-effort fetch of recent history so sparklines start populated. */
async function fetchSeed(signal: AbortSignal): Promise<HistorySeed> {
  try {
    const res = await fetch(`${API_URL}/api/telemetry/recent`, { signal })
    if (!res.ok) return {}
    const body: unknown = await res.json()
    if (typeof body !== 'object' || body === null) return {}
    const seed: Record<string, number[]> = {}
    for (const [id, values] of Object.entries(body as Record<string, unknown>)) {
      if (Array.isArray(values)) {
        seed[id] = values.filter((v): v is number => typeof v === 'number')
      }
    }
    return seed
  } catch {
    return {} // network/abort - degrade gracefully to an empty seed
  }
}

/** Best-effort fetch of the persisted event backlog for the events panel. */
async function fetchEvents(signal: AbortSignal): Promise<readonly FleetEvent[]> {
  try {
    const res = await fetch(`${API_URL}/api/events?limit=60`, { signal })
    if (!res.ok) return []
    const body: unknown = await res.json()
    if (!Array.isArray(body)) return []
    const events: FleetEvent[] = []
    for (const item of body) {
      const event = parseEvent(item)
      if (event) events.push(event)
    }
    return events
  } catch {
    return [] // network/abort - the panel just starts empty
  }
}

class WsClient implements EnergyClient {
  readonly mode = 'ws' as const
  private socket: WebSocket | null = null
  /** Epoch ms until which `connect()` pretends the backend is unreachable. */
  private outageUntil = 0

  connect(cb: StreamCallbacks): StreamHandle {
    // Inside a simulated outage the connection is "refused" after a beat -
    // the reconnect/backoff machinery above reacts exactly as it would to a
    // real dead backend; it cannot tell the difference.
    if (Date.now() < this.outageUntil) {
      const refusal = setTimeout(() => cb.onClose('connection refused'), REFUSAL_MS)
      return { close: () => clearTimeout(refusal) }
    }

    const abort = new AbortController()
    let closed = false

    // Bootstrap data (sparkline seed + event backlog) fetched in parallel with
    // the socket handshake. `onOpen` waits for both fetches and the roster, so
    // the UI opens fully populated regardless of which finishes first. Both
    // fetches swallow their errors, so this promise never rejects.
    const bootstrap = Promise.all([
      fetchSeed(abort.signal),
      fetchEvents(abort.signal),
    ])

    const socket = new WebSocket(WS_URL)
    this.socket = socket

    socket.addEventListener('message', (ev) => {
      let msg: unknown
      try {
        msg = JSON.parse(ev.data as string)
      } catch {
        return // ignore non-JSON payloads
      }
      if (typeof msg !== 'object' || msg === null) return
      const m = msg as Record<string, unknown>

      if (m.type === 'roster') {
        const devices = parseDeviceRoster(m.devices)
        if (!devices) return
        const controls = parseControls(m.controls)
        void bootstrap.then(([seed, events]) => {
          if (!closed) cb.onOpen(devices, { seed, events, controls })
        })
        return
      }
      if (m.type === 'frame') {
        const frame = parseTelemetry(m.frame)
        if (frame) cb.onFrame(frame)
        else if (import.meta.env.DEV) console.warn('dropped malformed frame', m.frame)
        return
      }
      if (m.type === 'event') {
        const event = parseEvent(m.event)
        if (event) cb.onEvent(event)
        return
      }
    })

    socket.addEventListener('close', () => {
      if (closed) return
      cb.onClose('connection lost')
    })
    socket.addEventListener('error', () => {
      // `error` is always followed by `close`; let close() report the drop.
    })

    return {
      close: () => {
        closed = true
        abort.abort()
        if (this.socket === socket) this.socket = null
        socket.close()
      },
    }
  }

  simulateOutage(): void {
    this.outageUntil = Date.now() + SIMULATED_OUTAGE_MS
    this.socket?.close()
  }

  toggleFault(deviceId: string): void {
    void fetch(`${API_URL}/api/controls/fault/${encodeURIComponent(deviceId)}`, {
      method: 'POST',
    }).catch(() => {
      /* best-effort demo control */
    })
  }

  sendCommand({ deviceId, command, value }: DeviceCommand): void {
    void fetch(`${API_URL}/api/controls/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId, command, value }),
    }).catch(() => {
      /* best-effort demo control */
    })
  }
}

/** Resolve the active client from the build-time transport flag. */
export function createClient(): EnergyClient {
  return TRANSPORT === 'ws' ? new WsClient() : mockClient
}

/** One shared client for the app. */
export const client = createClient()
