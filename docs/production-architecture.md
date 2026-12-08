# Production architecture - scaling to 10,000 households

The rest of `docs/` describes the demo: one process, one simulator, one
Postgres table, a handful of devices. This document describes what the same
product looks like when **10,000 households actively use it** - the topology,
the numbers behind each choice, and the parts of the demo that survive
unchanged.

Stack: **React 19 + TypeScript + Vite** on the client, **Python (FastAPI +
asyncio)** on the server, **PostgreSQL + TimescaleDB** for data,
**EMQX (MQTT)** at the edge boundary, **Redis** for fan-out and cache.

---

## 1. What actually changes

The demo already has the right *shape*: normalise at the boundary, persist,
evaluate, stream, command back down. Three things break at 10k homes:

| Demo assumption | Why it breaks | Replacement |
| --- | --- | --- |
| The server generates the data | Real devices are behind home routers, NAT, flaky Wi-Fi | Edge gateway → MQTT broker → ingest workers |
| One process broadcasts to all sockets | A socket process must be restartable and replicated | Redis pub/sub fan-out, N stateless WS gateways |
| One row per sample forever | ~57M rows/day at 1-minute resolution | Hypertable + compression + continuous aggregates + retention |
| Everyone sees the whole fleet | 10k homeowners must see only their own home | Tenant + site scoping enforced in SQL, not in the UI |

Everything else - the discriminated-union telemetry model, snapshot+deltas,
staleness-derived `offline`, edge-triggered events, the transport abstraction -
scales as-is. That is the point of having modelled it properly at demo size.

---

## 2. Workload model

Assumptions, stated so the numbers can be challenged:

- **10,000 homes**, one gateway each.
- ~**4 devices per home** (inverter, battery, EV charger, grid meter; some also
  heat pump / AC) → **~40,000 devices**, ~10 numeric metrics each.
- Gateways poll Modbus **locally at 1 Hz** - that loop never leaves the house.
- Cloud reporting is **two-tier** (the single most important scaling decision):

  | Tier | When | Interval | Homes | Messages/s |
  | --- | --- | --- | --- | --- |
  | **Baseline** | always | 60 s (+ immediate on state change or >2 % power delta) | 10,000 | ~170 |
  | **Live** | while a user is watching that home | 2 s | ~500 peak | ~250 |

  A home enters live mode because someone *subscribed* to it (opened its
  dashboard); the WS gateway asks that gateway to speed up, and it decays back
  to baseline after 5 minutes of no subscriber. Nobody pays 2 s ingest for
  9,500 homes nobody is looking at.

Derived load:

| Quantity | Value | Note |
| --- | --- | --- |
| Ingest messages | ~420/s avg, ~1,500/s peak | one frame carries the whole home |
| Ingest bandwidth | ~0.6 MB/s (~5 Mbit/s) | CBOR/protobuf payloads ~400 B |
| Rows written | ~670/s (40k devices × 1/min) | live-mode samples are fanned out, persisted only at 1-min resolution |
| Raw storage | ~8.6 GB/day → **<1 GB/day compressed** | Timescale columnar, 10–20× on telemetry |
| Concurrent WebSockets | design for **3,000**, expect 500–1,500 | 5–15 % of households at peak evening |
| MQTT connections | 10,000 persistent | EMQX handles 100k+/node |
| Commands | <10/s | human- and optimizer-driven, not a hot path |

None of this needs exotic infrastructure. It is a mid-size Postgres, one
broker, and a handful of stateless Python processes.

**Billing accuracy is independent of the reporting interval:** devices report
monotonic energy counters (`energy_wh`), not just instantaneous power.
Invoices and savings reports read the counters - the 60 s baseline decides
how live the dashboard feels, never how correct the money is.

---

## 3. Topology

```
 HOME (× 10,000)                    │ CLOUD
                                    │
 ┌──────────────────────────┐       │  ┌───────────────────────────────┐
 │ Gateway (Python/Rust)    │       │  │ EMQX cluster (MQTT 5, mTLS)   │
 │  Modbus RTU/TCP @1 Hz    │       │  │  telemetry/{tenant}/{site}/…  │
 │  local control loop      │◀──────┼─▶│  cmd/{site}/…   (QoS 1, LWT)  │
 │  store-and-forward queue │  MQTT │  └──────────────┬────────────────┘
 └──────────────────────────┘       │                 │
   inverter · battery · EV ·        │      ┌──────────▼───────────┐
   meter · heat pump                │      │ Ingest workers (N)   │
                                    │      │ decode → normalise → │
                                    │      │ validate → batch     │
                                    │      └───┬─────────┬────────┘
                                    │          │         │
                              ┌─────────────┐  │   ┌─────▼──────────┐
                              │ TimescaleDB │◀─┘   │ Redis          │
                              │ + Postgres  │      │ pub/sub · cache│
                              └──────┬──────┘      └─────┬──────────┘
                                     │                   │
   React 19 + Vite            ┌──────▼───────────────────▼──────┐
   (home app · operator ) ◀───│ FastAPI: REST API · WS gateway  │
                          WS  │ (stateless, N replicas)         │
                              └──────┬──────────────────────────┘
                                     │
                              ┌──────▼──────────────────────────┐
                              │ Workers: optimizer · alarms ·   │
                              │ tariff sync · reports · billing │
                              └─────────────────────────────────┘
```

Six deployable units, all horizontally scalable except the database.

---

## 4. Edge layer - the gateway

**Why a gateway at all:** homes are behind NAT with no inbound reachability,
consumer internet drops, and Modbus is a chatty request/response protocol you
do not want to run over the internet at 1 Hz per register. One device per home
that speaks Modbus locally and one durable outbound connection to the cloud.

**Why MQTT and not HTTP/WebSocket:**

- One TLS connection, kept open, ~2 KB RAM/connection on the broker.
- **QoS 1 + persistent session** - an offline gateway replays on reconnect;
  we do not lose the evening peak because a router rebooted.
- **Last Will and Testament** - the broker publishes `offline` for us the
  moment TCP dies, instead of every client inferring it from silence.
- Topic-based authorisation maps cleanly onto tenant/site scoping.
- Backpressure and fan-in are the broker's problem, not the app's.

The demo's staleness-derived `offline` stays as a *second* line of defence:
LWT tells us the gateway died, staleness tells us a device behind a live
gateway went quiet.

**Payload:** one message per home per report - CBOR (or protobuf) with a
schema version, gateway monotonic sequence number, device readings, and a
firmware/protocol id. Same field names as the demo's `frame`, so the wire
contract stays readable.

**Local autonomy (non-negotiable):** the real-time control loop runs *in the
house*. The cloud sends **plans** - a setpoint schedule with a validity window
- not per-second commands. If the cloud is unreachable the gateway keeps
executing the last valid plan, then falls back to a safe default (self-
consumption). A cloud outage must never leave 10,000 batteries idle or a
critical load unprotected. This also removes cloud latency from any safety
argument.

**Fleet lifecycle - 10,000 boxes in other people's homes.** Operationally the
hardest part of the whole system, harder than the cloud - so it is designed,
not deferred:

- **Provisioning:** identity is born in the factory - key in a secure
  element/TPM, certificate tied to the serial number. The installer binds the
  box to a site by scanning a QR code; zero manual configuration on site.
- **Certificates:** short-lived (~90 days), rotated automatically over the
  same channel (EST-style), revoked via a broker deny-list. An expired cert
  degrades to telemetry-only for a grace window - commands stop first.
- **OTA updates:** A/B partitions, signed firmware, post-boot health check
  with automatic rollback to the previous partition. Staged rollout
  1% → 10% → 100%, frozen automatically if the cohort's offline/fault metrics
  move. Never everyone at once.
- **No SSH into homes:** every change is a signed artifact or declarative
  config over MQTT; interactive access to a device in someone's house does
  not exist.

---

## 5. Ingest pipeline

An asyncio consumer group, N replicas, each doing four things:

1. **Decode + validate.** Same discipline as `lib/validate.ts`: parse into a
   typed model or reject. Rejects go to a dead-letter topic with the raw bytes
   - never silently dropped, because a malformed frame is usually a firmware
   bug worth seeing.
2. **Normalise.** Vendor register maps live in the DB (`protocol_map`:
   brand/model/version → register, function code, data type, endianness, scale
   K/B, unit). The gateway does the register-level decoding using a map pushed
   to it; the cloud validates against the same versioned map. Adding a new
   inverter brand is **a row and a firmware config push, not a deploy**; bulk
   onboarding of vendor maps goes through xlsx import in the map editor. This
   is the integration layer's actual product value.
3. **Persist.** Batch 200–500 rows or 250 ms, whichever first, then `COPY` into
   the hypertable. Batching is what turns 670 inserts/s into ~3 statements/s.
4. **Publish + evaluate.** Push the normalised frame to Redis
   (`site:{id}` channel) for live fan-out, and run the alarm evaluator.
   Published messages follow a named, versioned domain-event contract
   (`telemetry.frame.v1`, `alarm.raised.v1`) - a new consumer (analytics,
   reports) subscribes without touching ingest.

**Idempotency:** `(device_id, ts)` is the primary key and inserts are
`ON CONFLICT DO NOTHING`. MQTT QoS 1 is at-least-once; duplicates after a
gateway replay are free.

**Ordering:** frames carry the gateway sequence number; out-of-order arrivals
are stored (time-series doesn't care) but the alarm evaluator ignores anything
older than the last processed sample for that device, so a replay can't
resurrect a cleared alarm.

---

## 6. Storage

Three stores, each for one job.

### 6.1 Config / registry - PostgreSQL

Tenants, sites, users, roles, devices, protocol maps, tariffs, strategies,
alarm definitions, audit log. Normal relational data, normal transactions.
Small (tens of MB) and the correctness-critical half of the system - this is
where the TOCTOU discipline applies: any read-then-write inside
`BEGIN … COMMIT` with the re-read *inside* the transaction, and ownership
validated on both sides.

### 6.2 Telemetry - TimescaleDB (Postgres extension, same cluster)

```sql
CREATE TABLE telemetry (
  device_id  uuid        NOT NULL,
  ts         timestamptz NOT NULL,
  kind       smallint    NOT NULL,      -- device kind, for partition pruning
  power_w    real, energy_wh real, soc real, temp_c real,
  voltage_v  real, current_a real, freq_hz real,
  extra      jsonb,                     -- vendor-specific tail, rarely queried
  PRIMARY KEY (device_id, ts)
);
SELECT create_hypertable('telemetry', 'ts', chunk_time_interval => INTERVAL '1 day');
```

Wide typed columns for the metrics every device kind shares, `jsonb` for the
long tail. Typed columns compress ~15× and index well; JSONB-only would cost
3–5× the space and lose the planner.

- **Compression** after 7 days, segmented by `device_id`, ordered by `ts`.
- **Continuous aggregates**: 1 min → 15 min → 1 h → 1 day. Every dashboard
  chart reads an aggregate, never raw. A "last 30 days" chart touches ~720
  rows, not 43,200.
- **Retention**: raw 90 days, 15-min 2 years, hourly/daily **10 years** (billing
  and warranty claims need it; it's kilobytes per site per year).

**Why not InfluxDB/ClickHouse:** one database engine, one backup story, joins
between telemetry and registry in a single query, and the team already knows
Postgres. ClickHouse becomes the right answer past ~100k devices or when
analytical scans dominate - that migration is a rewrite of one module
(`repository/telemetry.py`), which is why that module exists.

### 6.3 Redis

Live frame fan-out (pub/sub), latest-value cache (`HSET site:{id}` - a
dashboard's first paint reads Redis, not Postgres), rate limiting, distributed
locks for optimizer runs, and short-lived WS session state.

Redis is treated as **rebuildable**: losing it costs a cold cache and a
reconnect storm, never data.

---

## 7. Real-time fan-out

```
ingest worker ──PUBLISH site:1234──▶ Redis ──▶ WS gateway A ──▶ 3 browsers
                                          └──▶ WS gateway B ──▶ 1 browser
```

- WS gateways are **stateless**: a connection holds a JWT-derived scope and a
  set of subscribed site ids. Any replica can serve any user; a rolling deploy
  just drops sockets and clients reconnect (they already know how - that logic
  is in the demo's `useDeviceStream`).
- **Snapshot + deltas** stays exactly as designed: on connect, send roster +
  latest values from Redis + recent alarms, then stream frames. Reconnect is
  invisible; nothing starts empty, nothing double-counts.
- **Subscription drives sampling** (see §2): the first subscriber to a site
  publishes `cmd/{site}/rate fast`, the last unsubscribe lets it decay.
- **Server-side coalescing:** never forward more than 1 frame/s per site to a
  browser, even in live mode. A UI cannot show more, and the socket buffer is
  where a slow client turns into a memory leak. If a client's send buffer
  exceeds a threshold, drop frames (they're state, not events) - but **never**
  drop alarms, which are queued and delivered.
- Alarms and commands ride the same socket with a `type` discriminator, the
  same as the demo's `{type:'frame'|'event'|'roster'}` contract.

---

## 8. Control and orchestration

Two loops, deliberately separated by latency class:

| Loop | Where | Period | Responsibility |
| --- | --- | --- | --- |
| **Local** | gateway | 1 s | Follow the plan, enforce limits, protect critical load, anti-reflux, safety trips |
| **Planning** | cloud worker | 15 min / on trigger | Compute tomorrow's and today's remaining setpoint schedule |

The planner per site:

1. Inputs: day-ahead prices (ENTSO-E / EPEX / supplier feed), PV forecast
   (irradiance API + the site's own historical yield), load forecast (that
   home's own last 4 weeks, same weekday), EV session declarations (departure
   time + target SoC), battery state and health, tariff structure (TOU,
   dynamic, capacity/demand charge, feed-in).
2. Solve a small MILP over 24–48 h in 15-min steps (`highspy` / OR-Tools -
   ~30 000 sites-solves/day at 50–200 ms each ≈ 30 CPU-minutes/day, trivially
   parallel).
3. Emit a **signed plan** with a validity window; publish to `cmd/{site}/plan`.
4. Persist the plan and, later, the realised outcome - so "we saved you €38
   this month" is an auditable number, not a marketing claim.

For a simple home - battery only, flat tariff - the same policy layer runs as
plain heuristics without the solver: a degradation of the *same* layer, not a
second architecture.

Triggers for re-planning: new price publication (~13:00 CET), forecast
revision > threshold, EV plugged in, user changes mode, battery fault.

**Command path (user-initiated):** UI → REST `POST /commands` → validated,
authorised → published to MQTT → gateway acks → status update on the WS. A
command is not a row with a mutable status but an **append-only sequence of
events** - `issued → delivered → acked → completed | failed | expired`.
Current status is a projection of the last event; the full sequence is the
debug timeline and answers "who turned off my battery" without
reconstruction. Commands are idempotent by correlation id, expire if
undelivered, and every one is attributable to a user. Same shape as the
demo's `ev_pause`/`battery_hold`, with durability added.

**Policy layer on top of the planner:** operators and customers think in named
policies, not MILP constraints. The product exposes them as configuration -
each policy is a set of objectives/constraints fed to the *same* solver, plus
hard rules enforced gateway-side. One implementation, many names:

| Policy | Effect | Runs in |
| --- | --- | --- |
| Peak shaving / valley filling | charge cheap hours, discharge expensive ones (arbitrage) | planner objective |
| Load following | battery tracks load, minimal grid exchange | planner + local loop |
| Demand charge | cap the monthly grid power peak | planner constraint + gateway hard limit |
| PV anti-reflux | forbid or cap export to the grid | gateway hard rule |
| Critical load protection | reserve SoC for critical loads during outages | gateway - never discharge below reserve |
| Ordered charging | several EVs on limited capacity: queue, shares, VIP priority | planner schedule + gateway allocation |

Policies attach to a **calendar** - seasons, weekdays, time windows, one-off
events. Conflicts resolve in fixed order: gateway safety rules > hard limits >
calendar priority. Before activation the operator sees a **simulation against
the site's own history** ("what last week would have cost under this policy") -
the same solver run on past data.

**Reports from the same data:** monetary savings (planned vs realised,
auditable) and **Energy & Carbon** - CO₂ equivalents of shifted consumption
and self-produced energy. One formula over aggregates that already exist;
nearly free to build, sells itself.

---

## 9. Alarms

Edge-triggered, exactly as `lib/events.ts` / `app/events.py` do it, plus what
production adds:

- **Hysteresis and debounce** per rule (e.g. grid frequency must be out of band
  for 5 s, and re-enters at a tighter bound) - otherwise 10k sites generate a
  million-row alarm table of noise.
- **State machine**: `active → acknowledged → cleared`, with who and when.
- **Deduplication key** `(site, rule, device)` - one open alarm per condition,
  with an occurrence counter, not 400 rows.
- **Severity → routing**: `critical` pages an operator (and, for a homeowner-
  visible fault, sends a push/email); `warning` lands in the console;
  `info` is log-only.
- **Fleet-level rules** the demo has no concept of: "17 % of SolarEdge
  inverters on firmware 4.2.1 reported the same fault today" - that is the
  alarm that saves a truck roll, and it needs the fleet, not the site.

---

## 10. API surface

**REST** (`/api/v1`, FastAPI + Pydantic v2, OpenAPI generated → typed client
for the frontend):

```
GET  /sites                    ?page&status&search      operator, paginated
GET  /sites/{id}                                        summary + latest values
GET  /sites/{id}/telemetry     ?from&to&resolution      served from aggregates
GET  /sites/{id}/plan                                   current + next plan
GET  /alarms                   ?severity&status&site
POST /alarms/{id}/ack
POST /commands                                          idempotency-key header
GET  /devices  /device-profiles  /protocol-maps         admin · xlsx import/export
GET  /tariffs  /strategies  /policy-calendar            policy config
GET  /reports/savings  /reports/carbon   ?period        billing-grade numbers · CO₂
```

**WebSocket** `/api/v1/stream` - the demo's contract, generalised:
`{type:'roster'|'frame'|'alarm'|'command_status'}`, plus client→server
`{type:'subscribe'|'unsubscribe', sites:[…]}`.

Conventions: cursor pagination (offset pagination on a 10k-row table is a
timebomb), `resolution` is explicit so a client can never accidentally ask for
43M points, camelCase on the wire both directions (as in the demo), and every
response validated at the client boundary.

---

## 11. Multi-tenancy and security

- **Two audiences, one backend.** A homeowner sees one site; an installer sees
  their portfolio; the operator sees everything. Scope is a claim in the
  JWT resolved to a site-id set, and **every query filters on it in SQL**.
  Postgres **row-level security** as a second wall, so a forgotten `WHERE`
  returns nothing instead of everything.
- **Human auth:** JWT in `httpOnly; Secure; SameSite=Lax` cookies - ~15 min
  access, 7 day refresh, `tokenVersion` for instant revocation, **Argon2id**
  for passwords, TOTP 2FA mandatory for operator/admin roles.
- **Device auth:** entirely separate - per-gateway X.509 client certificates
  (mTLS to EMQX), rotatable, revocable, topic ACLs derived from the cert CN.
  A stolen homeowner password must not be able to publish telemetry, and a
  compromised gateway must not be able to read another home's topic.
- **Commands are privileged:** a write to someone's battery is authorised,
  rate-limited, bounded (setpoints clamped server-side *and* gateway-side), and
  audit-logged with actor, before/after, and correlation id.
- **GDPR:** household consumption data is personal data. Encrypt PII at rest
  (AES-256-GCM, versioned keys), document retention, implement export and
  erasure (erasure anonymises telemetry to the site rather than deleting it -
  grid statistics survive, the person doesn't).

---

## 12. Frontend architecture (React 19 + TS + Vite)

### 12.1 Two apps, one codebase

`apps/home` (homeowner, mobile-first PWA) and `apps/operator` (fleet console,
desktop-first), sharing `packages/ui` (design system), `packages/api` (typed
client generated from OpenAPI + the WS layer) and `packages/domain` (types,
formatters, energy math). One Vite workspace, two builds. The audiences want
genuinely different UIs; they should not want different backends or different
number formatting.

### 12.2 The data layer - the one hard problem

Three kinds of state, three tools, no overlap:

| State | Tool | Why |
| --- | --- | --- |
| Server reads (lists, history, config) | **TanStack Query** | request/response, caching, invalidation - the demo skipped it because it had no REST reads worth caching; a real app has dozens |
| Live telemetry | **custom store outside React** | 1 Hz × N sites through React state is a re-render storm |
| UI state (filters, panels) | `useState` / URL search params | filters belong in the URL - shareable, back-button-correct |

The live store is the piece worth building carefully:

```ts
// packages/api/live-store.ts - mutable store, React subscribes per-field
const store = createLiveStore()            // Map<siteId, LatestFrame>
store.subscribe(siteId)                     // ref-counted → sends {type:'subscribe'}

// component:
const soc = useLiveValue(siteId, f => f.battery.soc)   // useSyncExternalStore
```

- **`useSyncExternalStore` with a per-field selector** - a tile showing SoC
  re-renders only when SoC changes, not when any field of any site changes.
- **Coalesce to a frame**: incoming messages mutate the store immediately but
  notify subscribers once per `requestAnimationFrame`. Ten messages in one
  tick cost one render.
- **One socket per tab**, multiplexed by topic; a `BroadcastChannel` shares it
  across tabs of the same user so eight open tabs are one connection.
- Reconnect with exponential backoff + jitter (10k clients reconnecting in
  lockstep after a deploy is a self-inflicted DDoS), resume by re-sending the
  subscription set and taking a fresh snapshot.
- Staleness → `offline` derived client-side, exactly as the demo does it.

### 12.3 Rendering budget

- **Virtualise** the 10k-site table (TanStack Virtual); render ~30 rows.
- **Charts:** `uPlot` (~45 KB, renders 50k points at 60 fps) for time series;
  keep **custom inline SVG** for the power-flow diagram and sparklines, as in
  the demo - those are brand surfaces, not commodity charts.
- Route-level code splitting; eager-preload the landing route via
  `requestIdleCallback`; skeleton inlined in `index.html`.
- **No layout shift on live values**: fixed-width `tabular-nums`, reserved
  space for units, transitions on colour only.
- Budget: LCP < 1.8 s on 4G mid-tier Android, main-thread work < 50 ms per
  live tick, initial JS < 180 KB gzipped per app.

### 12.4 Strict TypeScript to the boundary

`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, no `any`.
Wire data passes through validators (`parse → typed | null`), telemetry stays a
discriminated union on `kind` with exhaustive switches, so adding a heat pump
is a compile error list rather than a bug hunt.

### 12.5 i18n

Bundled JSON per locale, lazy-loaded, `Intl` for numbers/dates/currency - not
a server round-trip on every page load. (The common failure here is fetching a
300 KB dictionary before the login screen can render: a self-inflicted 300 ms
on every cold visit.) Locale is a route/user preference; units and currency
follow the *site*, not the user.

---

## 13. Design language and UX

### 13.1 Information architecture

**Home app** (homeowner, one site, mobile-first):

```
Now        live flow diagram · today's savings · battery SoC · EV status
Energy     day/week/month/year · production vs consumption vs grid · costs · CO₂
Charging   EV sessions · departure time & target SoC · cost per session
Battery    mode (auto / self-use / hold / force charge) · health · cycles
Costs      tariff · monthly bill · what the optimizer saved
Settings   devices · notifications · account · privacy
```

**Operator console** (fleet, desktop-first):

```
Fleet      map + KPI strip · alarms by severity · sites by state
Sites      virtualised table · filter by status/brand/firmware/region
Site       the demo's dashboard, per site · timeline · commands · plan
Alarms     triage queue · ack/assign/resolve · fleet-wide patterns
Devices    registry · protocol maps · firmware rollout state
Strategies tariffs · policies · schedule calendar · simulation preview
O&M        tickets · maintenance tasks · warranty · data verification
Big screen read-only fleet wall display for the ops room
Admin      tenants · users · roles · audit log
```

The rule: **a homeowner never sees a table**. Fleet users live in tables;
consumers live in one number and one picture.

### 13.2 Tokens

Extend the demo's brand tokens rather than inventing a second language:

```css
:root {
  /* brand */
  --brand-ink: #1B1B1B;  --brand-accent: #E8492B;  --brand-muted: #8A8A8A;
  /* energy semantics - colour means the same thing on every screen */
  --energy-solar:   #F5A623;   /* production          */
  --energy-battery: #34A853;   /* storage             */
  --energy-grid:    #2C7BE5;   /* import/export       */
  --energy-load:    #6B7280;   /* household demand    */
  --energy-ev:      #7C3AED;   /* mobility            */
  /* status */
  --status-ok: #34A853; --status-warn: #F5A623;
  --status-err: #D93025; --status-offline: #9AA0A6;
  /* scale: 4px base, 1.25 type ratio, 3 radii, 2 shadows */
}
```

Light and dark both first-class via `prefers-color-scheme` **plus** an explicit
toggle (an installer on a roof in sunlight wants light mode regardless of OS).
White-label per tenant = overriding ~8 custom properties, nothing more.

### 13.3 Principles

- **Direction over magnitude.** An arrow that moves and a number that doesn't
  jump beats a number that changes 1 Hz. Animate flow, not digits.
- **Status is never colour alone** - icon + text + colour (WCAG AA, and ~8 % of
  male users are colour-blind).
- **Live regions**: `aria-live="polite"` on the value that matters, silent on
  the ones that don't. Screen readers must not narrate a telemetry stream.
- **Every number carries a unit and a timestamp.** "3.2 kW · 2 s ago" is
  trustworthy; "3.2" is not.
- **Degrade honestly.** Stale data is visibly stale (dimmed + "last seen
  4 min ago"), never silently frozen. This is the single biggest trust
  difference between a good and a bad energy dashboard.
- **Responsive**: CSS Grid collapsing to one column, nothing overflows
  horizontally, touch targets ≥ 44 px, the flow diagram reflows vertically on
  narrow screens rather than shrinking to illegibility.

---

## 14. Deployment and capacity

Docker images, one compose file per environment for staging, Kubernetes (or
Nomad) once there are more than ~10 nodes. At 10k homes this fits comfortably
on a handful of Hetzner machines:

| Component | Sizing | Replicas |
| --- | --- | --- |
| EMQX | 4 vCPU / 8 GB | 2 (clustered) |
| Ingest workers | 2 vCPU / 4 GB | 3 |
| API + WS gateway | 4 vCPU / 8 GB | 3 |
| Workers (optimizer, alarms, reports) | 8 vCPU / 16 GB | 2 |
| PostgreSQL + TimescaleDB | 8 vCPU / 32 GB / 1 TB NVMe | 1 primary + 1 streaming replica |
| Redis | 2 vCPU / 4 GB | 1 + replica |
| Frontend | static, Cloudflare Pages/Workers | - |

Roughly €500–800/month of infrastructure - a rounding error against 10,000
households, and it leaves 5–10× headroom before anything needs rethinking.

**Scaling order when it does:** (1) add WS/API replicas - stateless, free;
(2) add ingest workers - consumer group, free; (3) read replica for reports;
(4) partition telemetry by tenant, or move it to ClickHouse; (5) shard the
broker by region. Nothing before step 4 requires an architecture change,
which is the property worth designing for.

**Zero-downtime deploys:** rolling replicas, backward-compatible wire contract
(additive fields only; version the message envelope), DB migrations in the
expand→migrate→contract pattern. Clients reconnect on their own - the demo's
reconnect logic is the production reconnect logic.

**Feature flags:** every new user-visible capability ships behind a flag -
per tenant, cohort or percentage - so product rollouts get the same
discipline as firmware rollouts (1% → 10% → 100%, instant kill switch
without a deploy). The implementation is lean: a Postgres table + Redis
cache + a typed client in both apps. A day of work, zero monthly SaaS cost.

**DR:** WAL archiving + PITR to object storage, nightly restore verification
(an unrestored backup is not a backup), RPO 5 min / RTO 1 h. Gateways
store-and-forward through the outage, so a 30-minute cloud failure costs
latency, not data.

---

## 15. Observability

- **Metrics** (Prometheus + Grafana): ingest lag, messages/s, decode failure
  rate, DB write batch size and duration, WS connections and dropped frames,
  command ack latency, optimizer solve time, **gateways online / 10,000** -
  the last one is the business-critical dial.
- **Tracing** (OpenTelemetry): one trace id from MQTT message → normalisation →
  DB → WS push, so "why did my dashboard freeze" is answerable.
- **Logs**: structured JSON, correlation id on every command.
- **Frontend**: Sentry + web vitals, with the site id attached so a support
  ticket maps to a session.
- **SLOs**: telemetry visible in the UI < 3 s p95 · command acknowledged
  < 5 s p95 · API reads < 300 ms p95 · dashboard availability 99.9 % ·
  ingest durability 99.99 %.

---

## 16. Build vs buy

The common answer in this space is an off-the-shelf IoT platform - ThingsBoard
or similar - with a custom EMS layer on top. That is a legitimate choice and it
buys the device registry, rule chains and MQTT plumbing for free. The reasons
to *not* take it here:

- The value of this product is the **EMS logic** - optimisation against
  tariffs and forecasts, EV scheduling, fleet operations. ThingsBoard's rule
  chains are a poor host for a MILP and a worse one for testing it.
- Its data model (entities + attributes + timeseries) fights a typed domain
  model; you end up mapping to and from it anyway.
- Upgrading a forked platform is a recurring tax.

What *is* worth buying: **EMQX** (do not write a broker), **TimescaleDB** (do
not write compression), **Grafana**, and the price/forecast feeds. Write the
part that is your product; buy the part that is everyone's.

---

## 17. Failure modes

| Failure | Detection | Behaviour |
| --- | --- | --- |
| Home internet down | MQTT LWT + staleness | Gateway keeps executing the plan and queues telemetry; UI shows *offline, last seen …* |
| Cloud down | Gateway heartbeat timeout | Local plan continues, then safe default; queued telemetry replays on recovery |
| DB primary lost | Patroni/health check | Promote replica; ingest buffers in the broker (QoS 1 persists) |
| Redis lost | Health check | Live fan-out degrades to poll-on-interval; no data loss |
| Malformed frame | Validator | Dead-letter topic + metric + alarm on rate, never a silent drop |
| Bad plan (setpoint out of range) | Gateway-side clamp | Rejected locally, reported as an alarm - cloud is never trusted blindly |
| Reconnect storm after deploy | Connection rate metric | Jittered backoff client-side, connection rate limit server-side |
| Slow WS client | Send-buffer watermark | Drop frames (state), queue alarms (events) |

---

## 18. Delivery phases

1. **Foundation** - registry, auth/RBAC, gateway protocol, ingest, Timescale
   schema, one real device type end to end.
2. **Monitoring** - home app "Now" + Energy, operator Fleet/Site/Alarms, live
   fan-out, alarm engine. *This is the demo, promoted to production.*
3. **Control** - command path, plans, modes, EV scheduling, audit.
4. **Optimisation** - tariff ingestion, forecasts, MILP planner, policy
   calendar, savings and carbon reporting.
5. **Scale & fleet ops** - protocol map editor (xlsx import), firmware rollout,
   Smart O&M, big-screen mode, fleet-level analytics, white-label tenants.

Each phase is shippable and each one adds a revenue argument, which is the
only ordering constraint that matters.

**Testing strategy:** a simulated fleet - 10,000 virtual gateways speaking the
real protocol against staging - runs load tests, reconnect storms and chaos
scenarios (kill the broker, the DB, Redis) as a CI step before every release,
not a one-off exercise. The planner gets property-based tests (no generated
plan may violate a device limit, under any input) plus golden tests on
recorded real days; the protocol layer gets golden decoder tests per vendor
map and contract tests on the gateway ↔ cloud wire format. The same simulated
fleet doubles as the demo/sales environment - one investment, two uses.

---

## 19. Decisions left open

- **Gateway language** - Python is fine for prototyping; Rust or Go for a
  fleet of 10k units (memory footprint, single static binary, no interpreter to
  update on a device in someone's meter cupboard).
- **Task queue** - `arq` (lean, asyncio-native) versus Celery (batteries,
  heavier). Default to `arq` unless someone needs Celery's ecosystem.
- **k8s or not** - plain compose on 4 VPS is genuinely sufficient at this size;
  k8s pays off at multi-region or at a team large enough to need the
  abstraction.
- **Forecast provider** - build (own history + irradiance API) versus buy
  (Solcast et al.). Buy first, revisit once there is a year of fleet data,
  which is itself the best training set anyone could have.
