# Frontend

React 19 + Vite, strict TypeScript (`strict`, `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`, `noImplicitOverride`), **zero runtime
dependencies beyond `react`/`react-dom`**. Charts are hand-rolled SVG; styling
is plain CSS with design tokens.

## Layering

```
data/transport (lib/client.ts, simulator/gateway.ts)
      ▼
hooks (useDeviceStream, useDeviceHistory)
      ▼
components (presentational only)
```

The rule: **components never touch the network**. They render props and call
callbacks. All live-stream behaviour is concentrated in `useDeviceStream`;
the REST drill-down has its own small hook.

## Domain model (`types.ts`)

Telemetry is a **discriminated union on `kind`**:

```ts
type Telemetry =
  | InverterTelemetry   // acPowerKw, dcVoltage, todayKwh
  | BatteryTelemetry    // soc, powerKw (+charge/−discharge), temperatureC
  | EvChargerTelemetry  // powerKw, sessionKwh, vehicleConnected
  | GridMeterTelemetry  // powerKw (+import/−export), frequencyHz
```

Consumers (`primaryMetric`, `deviceReadings`, `kindValueFormatter`, …) switch
over `kind` **exhaustively, with no `default`** — adding a fifth device kind is
a compile error until every consumer handles it. `TelemetryOf<K>` +
`selectors.ts` give typed narrowing without casts scattered around the UI.

## The transport seam (`lib/stream.ts`, `lib/client.ts`)

`EnergyClient` is the single interface the app talks to:

```ts
interface EnergyClient {
  mode: 'mock' | 'ws'
  connect(cb: StreamCallbacks): StreamHandle   // onOpen / onFrame / onEvent / onClose
  simulateOutage(): void                       // demo: unreachable for 7 s
  toggleFault(deviceId): void                  // demo: device goes silent
  sendCommand(cmd: DeviceCommand): void        // ev_pause | battery_hold
}
```

`createClient()` picks the implementation from `VITE_TRANSPORT` at build time:

- **`WsClient`** — WebSocket for the stream, REST for bootstrap + controls.
  On connect it runs the two bootstrap fetches (`/api/telemetry/recent`,
  `/api/events`) in parallel with the socket handshake and calls
  `onOpen(devices, { seed, events, controls })` only when everything is in.
- **mock** — delegates to the singleton `EnergyGateway`
  (see [simulator.md](simulator.md)), which emulates the same contract
  in-browser, including handshake latency and the outage window.

`StreamSnapshot` is the "initial state" half of the contract: history seed for
sparklines, persisted event backlog, and the control/fault positions. The live
messages are the delta half. *Snapshot + deltas* is the core pattern here —
see [patterns.md](patterns.md).

## `useDeviceStream` — the heart of the app

A `useReducer` state machine folding the stream into UI-ready state.

**Actions:** `connecting`, `open`, `frame`, `event`, `closed`, `reconnecting`.

**Responsibilities:**

1. **Connection lifecycle** — `connecting → open → (closed → reconnecting →
   open)*`. Runs in one effect, fully self-cleaning (guards against dispatch
   after dispose; StrictMode double-mount safe).
2. **Reconnect with capped exponential backoff** — 1 s → 2 s → 4 s → 8 s,
   capped at 10 s; the attempt counter resets on a successful open. The next
   retry deadline is exported so the UI can render a live countdown.
3. **Folding frames** — per device: latest frame, a 48-sample ring buffer of
   the primary metric (sparklines), and `lastSeen`.
4. **Staleness → `offline`** — a device with no frame for **5 s** is presented
   as `offline`. Measured with **client receive time** (`Date.now()` at frame
   arrival), *not* the frame's own timestamp, so clock skew between server and
   browser cannot fake an outage. No "offline" message exists on the wire.
5. **Event log** — newest-first, capped at 60. On every `open`, the snapshot
   backlog is merged with what's already on screen, deduped by the stable
   `db-<row>` ids, re-sorted, re-capped — so a reconnect back-fills anything
   missed during the gap.
6. **Control snapshot** — exposed as `controls`; the Dashboard re-syncs its
   optimistic toggle state from it on every (re)connect.

The hook returns `DeviceView[]` (info + latest + history + effective status),
the event list, connection state, reconnect info, `now` (a 1 Hz wall-clock tick
shared by all "x seconds ago" labels), and the three control callbacks.

## `useDeviceHistory` — the REST read

Classic fetch-on-change hook for the drill-down chart: aborts in-flight
requests on re-run (`AbortController`), ignores abort errors, reports
`idle | loading | success | error | unavailable`. In mock mode it short-circuits
to `unavailable` and the dialog falls back to the live ring buffer.

This is deliberately *not* TanStack Query: the main data source is push-based,
and the one REST read is small enough that a dependency isn't warranted.

## Components

| Component | Role |
| --- | --- |
| `Dashboard` | Composition + a little UI state (selection, optimistic control toggles synced from the stream's control snapshot) |
| `Header` | Brand, mode chip (`Live backend` / `Mock data`), connection badge, outage control |
| `EnergyFlowDiagram` | Live SVG power-flow schematic; edges animate in the true direction of flow, width ∝ magnitude; home load derived from the energy balance |
| `EnergyFlow` | Four headline `StatTile`s (solar / battery / grid / EV) with sparklines |
| `DeviceCard` | Per-device identity, status badge, sparkline, readings, last-seen, demo controls |
| `DeviceDetail` | Drill-down dialog: readings + history chart (PostgreSQL via REST in ws mode, live ring in mock), window switcher 1/3/8 min |
| `EventsPanel` | Severity-coded live event log |
| `Sparkline` / `HistoryChart` | Dependency-free inline SVG charts; zero baseline for signed series |
| `StatusBadges` | Status/connection badges — text + colour, never colour alone |

## SVG conventions

- Colour goes in via CSS `color` on the `<svg>` (`style={{ color }}`) and is
  referenced with **`currentColor`** — CSS custom properties do **not** resolve
  inside SVG *presentation attributes* (`fill="var(--x)"` silently fails);
  inline `style` is the other safe channel.
- Gradient ids come from `useId()` — unique per instance, no collisions when
  multiple sparklines render on the page.

## Styling & design language

- **Design tokens** in `:root` (`styles.css`): brand ink/accent, semantic
  energy colours (`--c-solar`, `--c-battery`,
  `--c-grid`, `--c-ev`, `--c-load`), surfaces, borders, text tiers.
- **Light + dark** via `prefers-color-scheme`, both first-class; the dark
  palette re-tunes the energy colours for contrast.
- **Responsive** — CSS Grid collapsing to one column on narrow screens;
  nothing overflows horizontally.
- **No layout shift from live data** — numbers use `tabular-nums`; values
  update in place.
- Formatting is centralised in `lib/format.ts` (kW, kWh, %, °C, Hz, "ago") —
  never inline in components.

## Accessibility

- Semantic HTML (`article`, `dl` for readings, real `<button>`s everywhere).
- `aria-live="polite"` on the connection badge, the reconnect banner and
  headline values.
- Status is always **text + colour** (badges carry labels), never colour alone.
- The drill-down dialog: `role="dialog"`, `aria-modal`, focus moves to the
  close button on open, `Escape` closes, backdrop click closes.
- `prefers-reduced-motion` disables the flow-pulse animation.
- The page `lang` is `en`, matching the product language.
