# Backend

FastAPI (asyncio) + asyncpg + PostgreSQL 17, packaged with Docker Compose.
One process, three responsibilities: run the 1 Hz simulator, persist what it
produces, and fan it out to WebSocket clients — plus REST for everything that
reaches back in time.

## Process anatomy (`app/main.py`)

```
lifespan:
  connect asyncpg pool ─▶ idempotent schema ─▶ seed device registry
  spawn _telemetry_loop task
  … serve …
  cancel task, close pool

_telemetry_loop (every 1 s):
  frames = sim.tick(1.0)
  for frame: persist (best-effort, logged) ─▶ broadcast {type:'frame'}
  for frame: evaluator.process(frame) ─▶ _emit_event()

_emit_event:
  insert into events RETURNING id ─▶ rebrand event as db-<id> ─▶ broadcast
```

Key decisions:

- **Persist and broadcast are decoupled in failure**: a database error on
  insert is logged (`log.exception`) and the frame/event still reaches live
  clients. The dashboard keeps working through a DB hiccup; only history has a
  gap. (A real platform puts a broker here for at-least-once delivery.)
- **One bad tick never kills the stream** — the loop body is wrapped so any
  unexpected exception is logged and the next tick proceeds;
  `asyncio.CancelledError` is re-raised so shutdown stays clean.
- **Stable event identity**: events are persisted *first*, and the broadcast
  carries the DB row id (`db-<row>`) — the same identity `GET /api/events`
  returns. That single decision is what makes client-side backlog merging a
  trivial dedupe. If the insert fails, the broadcast falls back to the
  in-memory id.

## WebSocket fan-out (`ConnectionManager`)

An in-memory `set[WebSocket]`. On connect: accept, register, send the roster
message (devices + control snapshot). Broadcast serialises the payload once and
sends to every client; clients that error on send are dropped from the set.
The read loop (`await ws.receive_text()`) exists only to detect disconnects —
clients never send data over the socket.

The control snapshot sent with the roster is read directly from the simulator:

```python
{"evPaused": sim.ev_paused, "batteryHold": sim.battery_hold, "faulted": sorted(sim.faults)}
```

## REST endpoints

See [wire-protocol.md](wire-protocol.md) for the full table. Notes:

- `limit` parameters are clamped server-side (history 1–500, events 1–200) —
  the server never trusts a query string to size a scan.
- Control endpoints (`/api/controls/…`) mutate the simulator and emit a
  confirmation event through the same persist-then-broadcast path as any other
  event, so control actions show up in the operational log everywhere.

## Database (`app/db.py`)

Three tables, created idempotently on startup (`CREATE TABLE IF NOT EXISTS`) —
a fresh volume bootstraps itself; there is no migration step to remember
during a demo.

```sql
devices    (id text PK, kind, name, site)                    -- the registry
telemetry  (id bigserial PK, device_id FK, ts timestamptz DEFAULT now(),
            status, metric double precision, readings jsonb) -- append-only
events     (id bigserial PK, ts timestamptz DEFAULT now(),
            device_id, severity, code, message)
-- indexes: telemetry (device_id, ts DESC); events (ts DESC)
```

Design notes:

- **`metric` + `readings` split.** `metric` stores the one representative
  value per kind (`primary_metric()`: inverter → acPowerKw, battery → soc,
  charger/meter → powerKw), so the sparkline-seed and history queries are a
  single indexed scan with no JSON parsing. `readings` keeps the entire frame
  as JSONB for anything else — add a field to telemetry and history keeps it
  with no schema change.
- **Append-only telemetry** — no updates, no deletes; the table is a time
  series. (Production: TimescaleDB/partitioning + retention.)
- The pool is small (1–5 connections) — right-sized for a 1 Hz writer plus a
  dashboard's occasional reads.

## Simulator & evaluator

`fleet.py` and `events.py` are line-for-line twins of their TypeScript
counterparts — including `_round()`, a half-up rounding helper matching JS
`Math.round` (Python's built-in `round` is banker's rounding and would emit
different last digits than the mock). Full model description in
[simulator.md](simulator.md); the **dual-port rule** in
[architecture.md](architecture.md).

## Configuration & operations

| Env var | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql://energy:energy@localhost:5432/energy` | asyncpg DSN (compose overrides host to `db`) |
| `CORS_ORIGINS` | `http://localhost:5173` | comma-separated allowed origins |

- Compose: Postgres has a `pg_isready` healthcheck; the backend starts only
  when the DB is healthy. Data persists in the `pgdata` volume.
- Image: `python:3.12-slim`, dependencies installed before code copy for
  layer caching; uvicorn on `:8000`.
- Logging: module logger `energy.integration`; failures inside the loop and event
  persistence log full tracebacks without interrupting the stream.

## In production this would also need

Authentication/authorisation on the control path, acknowledgement + idempotency
for commands, rate limits, metrics/tracing, a broker between ingest and
serving, horizontal WS fan-out via pub/sub, and time-series lifecycle
management. All deliberately out of scope — each would obscure the seams this
demo exists to show.
