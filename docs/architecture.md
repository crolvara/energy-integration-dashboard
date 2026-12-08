# Architecture

## What this system is

A compact but honest model of an **integration and automation layer** for
residential energy: four field devices (solar inverter, home battery, EV
charger, grid meter) that in production would speak different protocols
(Modbus TCP registers, a BMS, a vendor cloud API) are normalised into a single
telemetry model, persisted as a time series, evaluated for operational events,
and streamed live to an operator dashboard - which can also send control
commands back down.

```
 React 19 + Vite (:5173)
        │   WebSocket (live telemetry + events)
        │   REST      (roster, history seed, event backlog, history, controls)
        ▼
 FastAPI  (:8000)  ──── 1 Hz simulator ──▶ normalise ──▶ persist + broadcast
        │   asyncpg                                       │
        ▼                                                 ▼
 PostgreSQL 17 (:5432)                          all connected WS clients
   devices registry · telemetry time series · events log
```

## Repo layout

```
frontend/                  React 19 + Vite + strict TypeScript
  src/
    types.ts               Domain model (telemetry as a discriminated union)
    lib/
      stream.ts            EnergyClient contract + StreamSnapshot + demo constants
      client.ts            Transport selection: WsClient vs mock
      validate.ts          Runtime guards at the network boundary
      events.ts            Client-side event evaluator (mock mode)
      format.ts            All units/formatting (single source)
      selectors.ts         Typed device-by-kind access
      deviceViz.ts         Per-kind colors / chart settings
      api.ts               REST reads (history drill-down)
      config.ts            Build-time env (VITE_TRANSPORT, URLs)
    simulator/
      fleet.ts             Browser physics model  ← twin of backend/app/fleet.py
      gateway.ts           Mock transport (emulates the WS contract)
    hooks/
      useDeviceStream.ts   Connection lifecycle, reconnect, staleness, history
      useDeviceHistory.ts  REST fetch for the drill-down chart
    components/            Presentational only (Dashboard, DeviceCard, …)
backend/
  app/
    main.py                FastAPI: WS stream, REST, 1 Hz loop, logging
    fleet.py               Server physics model  ← twin of simulator/fleet.ts
    events.py              Server event evaluator ← twin of lib/events.ts
    db.py                  asyncpg pool, idempotent schema, queries
docker-compose.yml         PostgreSQL 17 + backend
docs/                      You are here
```

## Data flow

One direction for telemetry, the other for control:

```
telemetry:  simulator ─▶ EnergyClient (ws|mock) ─▶ useDeviceStream ─▶ components
controls:   components ─▶ useDeviceStream ─▶ EnergyClient ─▶ backend/gateway ─▶ simulator
```

- **Components are presentational.** They receive `DeviceView` objects and
  callbacks; no component talks to a socket or fetch directly (the drill-down
  chart uses its own small REST hook, `useDeviceHistory`).
- **All live-stream logic lives in one hook** (`useDeviceStream`): connection
  lifecycle, exponential backoff, per-device state folding, sparkline ring
  buffers, staleness detection, event log merging.
- **The hook talks only to the `EnergyClient` interface** - it cannot tell
  whether frames come from the FastAPI backend or the in-browser simulator.

## Run modes

| Mode | Command | Transport | Data source |
| --- | --- | --- | --- |
| Full stack | `npm run dev` (root) | `ws` | FastAPI + PostgreSQL via Docker |
| Mock | `npm run dev:mock` (root) | `mock` | In-browser `FleetSimulator` |

The transport is fixed at build time by `VITE_TRANSPORT` (see
`frontend/.env.example` and `.env.ws`; `vite --mode ws` loads the latter).
Everything above the transport - hook, components, formatting - is byte-for-byte
the same code in both modes.

## The dual-port rule

The simulator physics and the event rules exist **twice**, deliberately:

| Logic | TypeScript (mock) | Python (backend) |
| --- | --- | --- |
| Fleet physics | `frontend/src/simulator/fleet.ts` | `backend/app/fleet.py` |
| Event rules | `frontend/src/lib/events.ts` | `backend/app/events.py` |

Any behavioural change **must land in both twins in the same change set**:
same constants, same thresholds, same field names, same rounding (the Python
side implements half-up `_round()` to match JS `Math.round` digit-for-digit).
This is what keeps the mock an honest stand-in for the backend and the wire
contract identical in both modes.

## Why the demo is one process (and what a real platform adds)

The shape here - ingest → normalise → persist + broadcast, live view over a
push stream, history over REST - **is** the production shape. What scale adds
is separation, with a message broker in the middle:

| Concern | This demo | Real platform |
| --- | --- | --- |
| Ingestion | in-process 1 Hz simulator | gateway/poller services, one per protocol |
| Distribution | direct calls in the tick loop | Kafka / NATS / MQTT - buffering, replay, fan-out |
| WS fan-out | in-memory set, one instance | pub/sub across N API instances |
| Time series | plain PostgreSQL table | TimescaleDB / partitioning, downsampling, retention |
| DB down | frame dropped (logged, best-effort) | broker buffers, at-least-once delivery |
| Command path | fire-and-forget | auth, audit, acknowledgement, idempotency, interlocks |

Replacing the simulator with real Modbus/vendor pollers touches nothing
downstream of the normalise step - that seam is the point of the design.
