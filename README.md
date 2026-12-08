# Energy Integration Dashboard

[![CI](https://github.com/crolvara/energy-integration-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/crolvara/energy-integration-dashboard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A real-time monitoring & orchestration dashboard for a residential energy site -
a compact model of the **integration and automation layer** that sits between an
energy provider's field devices (solar inverters, home batteries, EV chargers,
grid meters) and the people who operate them.

![The dashboard: live power-flow diagram, site summary tiles, per-device cards and the operational event log](docs/screenshot.png)

Devices speak different protocols in the field (Modbus TCP on the inverter and
meter, a BMS on the battery, a vendor cloud API on the charger). The backend
**normalises** them into one telemetry model, **persists** the time series, and
**streams** it live to the UI over WebSocket. A small orchestration rule - solar
surplus charges the battery before exporting to the grid, a deficit discharges
it before importing - stands in for the "automation" half of the layer.

> Built as a focused, self-contained project. Every part is meant to be read
> and explained, not hidden behind a framework.

Deeper documentation lives in [`docs/`](docs/README.md): architecture, the
wire protocol, frontend & backend internals, the simulator model, and a
catalog of the [design patterns](docs/patterns.md) the codebase is built on.

> **Try it without a backend:** `npm run setup && npm run dev:mock` - the same UI
> against an in-browser simulator, no Docker and no database.
> [Full instructions ↓](#running-it)

---

## Architecture

```
 React 19 + Vite (:5173)
        │   WebSocket (live telemetry)  +  REST (roster, history seed, controls)
        ▼
 FastAPI  (:8000)  ──── 1 Hz simulator ──▶ normalise ──▶ broadcast + persist
        │   asyncpg
        ▼
 PostgreSQL 17 (:5432)   devices registry + append-only telemetry time series
```

The frontend is written against a single `EnergyClient` interface. Two
implementations satisfy it:

- **WebSocket client** - talks to the FastAPI backend (default in `dev:ws`).
- **In-browser mock** - runs the same physics client-side, zero backend
  (default in `dev`), so the UI always has something to show.

Swapping the data source is a one-line change; the reconnect, staleness and
rendering logic above it never knows the difference.

### How this maps to a real platform

The **shape** of the flow here is the production shape: ingest telemetry,
persist and broadcast it in parallel, serve the live view over a push stream and
history over REST. That part doesn't change at scale. What changes is that the
pieces - which this demo deliberately fuses into one FastAPI process so every
line stays readable - get pulled apart, with a message broker in the middle:

```
 Device gateways / pollers        one per protocol: Modbus TCP, vendor REST, MQTT, BMS
   inverter · battery · EV · meter
        │  normalise → unified telemetry model
        ▼
   ┌───────────────┐
   │ MESSAGE BROKER│   Kafka / NATS / Redis Streams / MQTT
   └───────────────┘   durability · replay · back-pressure · fan-out
        │                          │
        ▼                          ▼
  Persist workers            API / WS instances ×N  ──lb──▶ clients
   → TimescaleDB              (subscribe to broker, fan out
     / partitioned             to their own WebSocket clients)
```

| Concern | This demo (single process) | Real platform |
| --- | --- | --- |
| **Ingestion** | in-process 1 Hz simulator | separate gateway/poller services, one per protocol |
| **Distribution** | direct call inside the loop | a **broker** in the middle - decouples ingest from serving, buffers, replays |
| **WS fan-out** | in-memory connection set, one instance | pub/sub so a frame ingested on instance A reaches a client on instance B |
| **Time series** | plain PostgreSQL table | TimescaleDB / partitioned hypertables, downsampling, retention |
| **DB unavailable** | frame is dropped (best-effort persist) | broker buffers; at-least-once delivery |
| **Command path** | fire-and-forget to the simulator | auth + audit + acknowledgement + idempotency + safety interlocks |

The simulator sits behind the exact same normalise → persist + broadcast path a
real poller would; replacing it with Modbus/vendor pollers touches nothing
downstream. The demo models **one process of that chain**, honestly, rather than
standing up a broker cluster that adds no clarity.

---

## Running it

### Everything at once (recommended)

From the repo root - one command starts PostgreSQL, the FastAPI backend, and the
frontend (pointed at the backend), and one `Ctrl+C` stops them all:

```bash
npm install            # first time only: installs the root runner (concurrently)
npm run dev            # PostgreSQL + FastAPI (:8000) + frontend (:5173)
```

`docker compose` creates the database, auto-applies the schema, seeds the device
registry, and starts streaming. Nothing to migrate by hand. The backend takes a
second or two to come up; the frontend reconnects automatically in the meantime.

Other root commands:

```bash
npm run dev:mock       # frontend only, in-browser simulator (no Docker)
npm run stop           # stop & remove the backend/db containers
npm run logs           # tail backend + db logs
```

> First run also needs the frontend deps: `npm run setup` (or `cd frontend && npm install`).

### Running the pieces separately

```bash
cd frontend && npm run dev       # frontend only, mock data (:5173)
docker compose up --build        # backend + database only (:8000)
cd frontend && npm run dev:ws    # frontend pointed at a running backend
```

Verify the backend directly:

```bash
curl localhost:8000/api/devices
curl localhost:8000/api/telemetry/recent
curl localhost:8000/api/devices/inv-1/history?limit=5
curl -X POST localhost:8000/api/controls/fault/inv-1   # toggle a device fault
```

---

## Features

- **Live power-flow diagram** - an animated schematic (Solar · Grid · Battery ·
  Home) whose edges flow in the real direction of power and thicken with
  magnitude; home consumption is derived from the energy balance.
- **Site summary tiles** - solar, battery, grid and EV headline metrics with
  sparklines.
- **Device cards** - per-device readings, live status and a sparkline; click a
  card (or *History*) for the drill-down.
- **Historical drill-down** - a dialog with a larger time-series chart served
  from PostgreSQL over REST, with a selectable time window (1 / 3 / 8 min). In
  mock mode it falls back to the in-browser buffer.
- **Events panel** - a live, severity-coded log of operational events (faults,
  battery full / low, grid frequency, EV lifecycle, control actions), raised
  edge-triggered by the automation layer and persisted to PostgreSQL. The
  persisted backlog is reloaded on connect, so the log survives a page reload
  and back-fills anything missed during a disconnect.
- **Bidirectional control** - send commands back to a device: pause/resume EV
  charging, hold/auto the battery. The command flows UI → backend → simulator and
  the effect appears in the live telemetry within a tick.

## Demo controls

The interactive controls make the interesting behaviours happen on demand:

- **Simulate outage** (header) - makes the backend unreachable for ~7 seconds:
  the connection drops and every reconnect attempt is refused until the window
  passes. Watch the full failure story play out: exponential backoff with a live
  countdown (attempts at ~1s / 3s / 7s), last known values kept on screen,
  devices flipping to **Offline** via staleness at the 5-second mark, then a
  clean recovery - with the backend, the event log back-fills anything missed.
- **Inject fault** (per device card) - the device stops reporting. After a few
  seconds the client's *staleness detection* flips it to **Offline** on the wall
  clock, even though no "offline" message ever arrives - exactly how you notice a
  dead field link in production. It also raises a `critical` event.
- **Pause charging / Hold battery** (EV and battery cards) - steer the automation
  layer live; watch the power-flow diagram and grid exchange respond.

---

## Project structure

```
frontend/
  src/
    types.ts               Domain model - telemetry as a discriminated union
    lib/
      stream.ts            The EnergyClient / callbacks contract
      client.ts            Transport selection: mock vs WebSocket
      validate.ts          Runtime guards at the network boundary
      format.ts            Units & display formatting (single source)
      selectors.ts         Typed access to a device by kind
    simulator/
      fleet.ts             Browser physics model (mirrors backend)
      gateway.ts           Mock transport (emulates the WebSocket contract)
    hooks/
      useDeviceStream.ts   Connection lifecycle, reconnect, staleness, history
    components/            Presentational UI (Header, EnergyFlow, DeviceCard, …)
  public/                  Static assets (favicon)
  index.html · vite.config.ts · tsconfig*.json

backend/
  app/
    fleet.py               Server-side simulator (mirrors fleet.ts)
    db.py                  asyncpg data layer + idempotent schema
    main.py                FastAPI: WebSocket stream, REST, 1 Hz loop
  Dockerfile · requirements.txt

docs/                      Architecture, wire protocol, patterns, scale-up design
docker-compose.yml         PostgreSQL + backend
```

---

## Key decisions

- **Discriminated union for telemetry.** Every consumer handles each device kind
  exhaustively; adding a device type is a compile error until it's handled.
- **Validate at the boundary.** Nothing trusts the network - incoming frames are
  parsed into typed values (or dropped) by hand-written guards, no schema library.
- **A push stream, not request/response.** Energy telemetry is continuous, so the
  data layer is a subscription with reconnect + staleness - the right tool here
  rather than a request-cache library.
- **Staleness on a wall clock.** "Offline" is derived by the client from silence,
  not signalled by the device - the only way to catch a link that simply died.
- **Dependency-light frontend.** Only `react`/`react-dom` at runtime; charts are
  hand-rolled SVG. Less to audit, everything explainable.
- **TypeScript strict**, including `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`.

---

## Tech

React 19 · TypeScript (strict) · Vite · plain CSS (light/dark, responsive, a11y) ·
FastAPI · asyncpg · PostgreSQL 17 · Docker Compose.

---

## License

[MIT](LICENSE) © Tsvetoslav Konishev
