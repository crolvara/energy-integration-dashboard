# Wire protocol

The contract between the dashboard and its data source. It is implemented
twice - by the FastAPI backend (`ws` mode) and by the in-browser mock gateway -
and is **identical in both**, so everything above the transport is shared code.

Two channels:

- **WebSocket** - the live push stream: roster once, then telemetry frames and
  operational events as they happen.
- **REST** - everything that reaches back in time (history, backlog) plus the
  demo control endpoints.

All payload keys are **camelCase on both sides** - Python emits the exact field
names the TypeScript client expects, so messages cross the wire without any
translation layer.

## WebSocket `ws://<host>:8000/ws`

The client only receives; the server only pushes. (The client's `receive` loop
exists purely to detect disconnect.)

### `roster` - once, immediately after connect

```json
{
  "type": "roster",
  "devices": [
    { "id": "inv-1", "kind": "inverter",   "name": "Inverter · Roof South",     "site": "Residential Site · #A12" },
    { "id": "bat-1", "kind": "battery",    "name": "Home Battery · 10 kWh",     "site": "Residential Site · #A12" },
    { "id": "evc-1", "kind": "ev_charger", "name": "EV Charger · Driveway",     "site": "Residential Site · #A12" },
    { "id": "mtr-1", "kind": "grid_meter", "name": "Grid Meter · Utility Point","site": "Residential Site · #A12" }
  ],
  "controls": { "evPaused": false, "batteryHold": false, "faulted": [] }
}
```

`controls` is a **state snapshot** of the control/fault positions at connect
time. It exists so the UI's toggles reflect reality after a page reload or a
reconnect instead of assuming everything starts in the default position. The
mock gateway sends the same shape (from its own simulator state).

### `frame` - telemetry, 1 Hz per device

One message per device per tick. The `kind` field discriminates the payload:

```json
{ "type": "frame", "frame": { "kind": "inverter",   "deviceId": "inv-1", "timestamp": 1784747803635, "status": "online", "acPowerKw": 4.31, "dcVoltage": 383, "todayKwh": 21.7 } }
{ "type": "frame", "frame": { "kind": "battery",    "deviceId": "bat-1", "timestamp": 1784747803635, "status": "online", "soc": 76.4, "powerKw": 2.1, "temperatureC": 27.2 } }
{ "type": "frame", "frame": { "kind": "ev_charger", "deviceId": "evc-1", "timestamp": 1784747803635, "status": "online", "powerKw": 7.4, "sessionKwh": 12.5, "vehicleConnected": true } }
{ "type": "frame", "frame": { "kind": "grid_meter", "deviceId": "mtr-1", "timestamp": 1784747803635, "status": "online", "powerKw": -1.25, "frequencyHz": 50.02 } }
```

Conventions:

- `timestamp` - epoch **milliseconds**, producer clock. The client does *not*
  use it for staleness (see below); it is informational.
- `status` - `online | degraded | error`. **`offline` is never sent**: the
  client derives it from silence (no frame for > 5 s on its own wall clock).
- Sign conventions: battery `powerKw` + = charging, − = discharging; grid
  `powerKw` + = import, − = export.
- A **faulted device sends no frames at all** - its absence, not a message, is
  what the client notices. This mirrors how a dead Modbus link actually fails.

### `event` - edge-triggered operational events

```json
{ "type": "event", "event": {
  "id": "db-81", "ts": 1784747763914, "deviceId": "bat-1",
  "severity": "warning", "code": "battery_low", "message": "Battery low (12%)"
} }
```

- `severity` - `info | warning | critical`.
- Events are **edge-triggered**: one threshold crossing produces exactly one
  event, no repeats while the condition holds (see `simulator.md` for rules).
- **Stable identity:** the backend persists the event first and broadcasts it
  with the database row id (`db-<row>`), the same id `GET /api/events` returns.
  This lets the client dedupe when it merges the persisted backlog with the
  live stream after a (re)connect. If persistence fails, the broadcast falls
  back to the in-memory id (`evt-<n>`), and the event is simply not part of
  the durable backlog. The mock always uses `evt-<n>` (it has no store).

## REST

Base URL `http://<host>:8000`. CORS is restricted to the frontend origin
(`CORS_ORIGINS` env, default `http://localhost:5173`).

| Method & path | Purpose | Response |
| --- | --- | --- |
| `GET /health` | liveness | `{"status": "ok"}` |
| `GET /api/devices` | device registry | `DeviceInfo[]` (same shape as roster) |
| `GET /api/telemetry/recent` | sparkline seed: last 120 s of the primary metric, ascending | `{ "<deviceId>": number[] }` |
| `GET /api/devices/{id}/history?limit=N` | drill-down series, newest first (N clamped 1–500) | `[{ ts, status, metric, readings }]` |
| `GET /api/events?limit=N` | persisted event backlog, newest first (N clamped 1–200) | `FleetEvent[]` (ids `db-<row>`) |
| `POST /api/controls/fault/{id}` | toggle a simulated device fault | `{ deviceId, faulted }` |
| `POST /api/controls/command` | control command, body `{ deviceId, command, value }` | `{ "ok": true }` |

Supported commands: `ev_pause` (pause/resume EV charging) and `battery_hold`
(hold the battery idle / return to automatic orchestration). Command names are
also used as the `code` of the confirmation event the backend emits.

## Connect sequence (what the WS client actually does)

```
connect()
 ├─ start Promise.all([ GET /api/telemetry/recent, GET /api/events ])   (in parallel)
 ├─ open WebSocket
 ├─ receive {type:'roster', devices, controls}
 └─ await the bootstrap fetches, then onOpen(devices, { seed, events, controls })
```

`onOpen` deliberately waits for **both** the roster and the bootstrap fetches,
so the UI opens fully populated (sparklines pre-filled, event log back-filled)
regardless of which finishes first - there is no race. Both fetches are
best-effort: on failure they resolve to empty collections and the dashboard
still opens.

Frames that arrive between the socket opening and `onOpen` are dropped by the
reducer (unknown device ids on first load) or applied to existing state (on
reconnect) - both are safe.

## Validation

Nothing downstream trusts the wire. Every inbound message passes through
hand-written guards in `frontend/src/lib/validate.ts` (`parseTelemetry`,
`parseEvent`, `parseDeviceRoster`, `parseControls`): wrong type, missing field,
non-finite number, unknown `kind`/`status`/`severity` → the message is dropped
(and logged in dev builds). A malformed frame can never reach a component.
