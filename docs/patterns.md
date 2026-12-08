# Patterns

The design patterns this codebase is built on - each with where it lives, why
it's there, and what it trades away. These are the decisions worth defending
in a code review.

---

## 1. Transport abstraction - one interface, two implementations

**Where:** `lib/stream.ts` (`EnergyClient`), `lib/client.ts` (WsClient · mock).

The entire app is written against a four-method interface: `connect`,
`simulateOutage`, `toggleFault`, `sendCommand`. A build-time flag picks the
implementation: real WebSocket + REST, or an in-browser simulator emulating the
identical contract (handshake latency, outage semantics and all).

**Why:** the UI, hook and reducer are *provably* transport-agnostic - mock mode
isn't a second code path to maintain, it's the same path with a different
plug. It also means the demo always works, backend or not.

**Trade-off:** the mock must faithfully emulate the contract (see dual-port
rule) - a lazy mock would rot into a lie.

## 2. The dual-port rule - mirrored logic, enforced by convention

**Where:** `simulator/fleet.ts` ↔ `app/fleet.py`; `lib/events.ts` ↔
`app/events.py`.

Physics and event rules exist in TypeScript *and* Python. Any behavioural
change lands in both twins in the same change set - same constants, same field
names, even the same rounding (`_round()` in Python reimplements JS
`Math.round` half-up semantics because Python's `round` is banker's).

**Why:** it keeps mock mode an honest stand-in and the wire contract identical
in both modes. **Trade-off:** duplication by design; the discipline is the
cost of the transport abstraction above. In production the mock port would be
replaced by contract tests against the one real implementation.

## 3. Snapshot + deltas

**Where:** `StreamSnapshot` in `lib/stream.ts`; roster handling in
`useDeviceStream`; `_control_snapshot()` in `main.py`.

A (re)connect delivers *state* - device roster, sparkline seed, persisted
event backlog, control positions - then the stream delivers *changes* (frames,
events). The client merges snapshot into whatever it already has, then applies
deltas.

**Why:** this is the canonical shape for reconnecting stream clients (think
Kafka compacted topic + tail, or a market-data book snapshot + incremental
feed). It's what makes reloads and reconnects invisible: nothing starts empty
and nothing is double-counted.

**Corollary - stable identity:** merging requires dedupe, and dedupe requires
identity. The backend persists an event first and broadcasts it under its DB
row id (`db-<row>`), the same id REST returns. One decision, and the merge is
a `Map` keyed by id.

## 4. Reducer as protocol state machine

**Where:** `useDeviceStream.ts`.

The stream is folded through `useReducer` with actions mirroring the protocol
(`open`, `frame`, `event`, `closed`, `reconnecting`). All transition logic is
in one pure function; effects only dispatch.

**Why:** every mutation of live state is auditable in one place, trivially
unit-testable, and immune to stale-closure bugs (a `dispatchRef` decouples the
long-lived connection from render cycles). React re-renders are driven by
plain immutable updates.

## 5. Staleness as derived state (and: measure with your own clock)

**Where:** `useDeviceStream.ts` (`STALE_MS`, `lastSeen`); simulators drop
frames for faulted devices.

`offline` is never sent - it is *derived* from silence: no frame for 5 s ⇒
present the device as offline. A faulted device simply stops reporting, which
is exactly how a dead Modbus link fails in the field. `lastSeen` is stamped
with **client receive time**, not the frame's own timestamp, so server/browser
clock skew cannot fake (or mask) an outage.

**Why:** absence of data *is* the signal; waiting for a "goodbye" message from
a dead device means waiting forever.

## 6. Validate at the boundary, trust inside

**Where:** `lib/validate.ts`; called only from `client.ts`.

Everything off the wire is `unknown` until a hand-written guard proves its
shape: types checked, numbers finite, enums whitelisted, unknown `kind`
rejected. Malformed input is dropped (logged in dev), never propagated.
Downstream code never defends - it works with `Telemetry`, not `any`.

**Why hand-written, not a schema library:** ~150 lines, zero dependencies,
every check explicit and steppable. In a bigger system this is Zod with shared
schemas - the *placement* (one choke point at the boundary) is the pattern,
not the tool.

## 7. Exhaustiveness as a design tool

**Where:** every `switch` over `Telemetry['kind']` - `format.ts`,
`deviceViz.ts`, `validate.ts`, evaluators.

Discriminated union + `switch` with **no `default`** + strict mode ⇒ adding a
device kind breaks the build at every site that must care, and nowhere else.
The type system is used as a to-do list.

## 8. Edge-triggered eventing

**Where:** `lib/events.ts` ↔ `app/events.py`.

Rules keep per-device flags and fire only on the false→true transition: one
threshold crossing → exactly one event, no re-firing while the condition
holds, re-arm on recovery.

**Why:** level-triggered alerting at 1 Hz is an alert storm (a low battery
would page every second). Edge-triggering is the standard alarm pattern
(SCADA, Prometheus `ALERTS` transitions) in fifteen lines.

## 9. Reconnect with capped exponential backoff - and honest UX

**Where:** `useDeviceStream.ts`; banner in `Dashboard.tsx`.

Drops schedule retries at 1 s → 2 s → 4 s → 8 s (cap 10 s), counter resets on
success. The UI states it plainly: attempt number, live countdown, "showing
last known values" - data stays on screen, greyed by staleness rather than
blanked.

**Why the cap matters:** uncapped backoff turns a long outage into a
minutes-long *recovery* after the backend returns. **Why keep stale data:** an
operator dashboard that blanks on disconnect destroys situational awareness;
"old but labelled old" beats "gone".

## 10. Persist + broadcast, independently best-effort

**Where:** `_telemetry_loop` / `_emit_event` in `main.py`.

The hot path does two things per frame - write to Postgres, fan out to
sockets - and a failure of one never blocks the other. DB errors are logged
with full tracebacks; the tick loop itself is wrapped so one bad tick can't
kill the stream; `CancelledError` is re-raised for clean shutdown.

**Why:** live view and durable history have different availability needs; in
production the decoupling point becomes a broker, but the *shape* is already
here.

## 11. Optimistic UI, reconciled by snapshot

**Where:** `Dashboard.tsx` toggle state + the `controls` snapshot.

Control toggles flip instantly on click (optimistic), and re-sync from the
server's control snapshot on every (re)connect. A reload or reconnect can
never leave buttons inverted relative to what the simulator is doing.

**Why:** at 1 Hz, waiting for confirmation feels broken; pure optimism drifts.
Optimism + periodic truth is the middle path (a real platform would also ack
commands - see backend.md).

## 12. Demo controls that exercise real paths

**Where:** `simulateOutage` (7 s refusal window in *both* transports),
`toggleFault`, the control buttons.

Edge states are demonstrable on demand, and none of them use a special
rendering path: the outage window just makes `connect()` fail, so the real
backoff/staleness/back-fill machinery runs; a fault just silences a device.
The client cannot tell demo from disaster.

**Why:** "simulated failure through the production code path" is the same
philosophy as fault injection / chaos testing - if the demo needed fake UI
states, the real states would be untested.

## 13. Presentational components, logic in hooks

**Where:** `components/` vs `hooks/`.

Components render props; the two hooks own all asynchrony (stream lifecycle,
REST fetches with abort). No component imports the transport.

**Why:** the hard 20 % (reconnect, staleness, merging) is concentrated and
testable; the visual 80 % stays dumb, swappable, and reviewable at a glance.

## 14. Single source of formatting

**Where:** `lib/format.ts` (+ `deviceViz.ts` for per-kind colour/format
pairing).

Every kW/kWh/%/°C/Hz/"ago" string comes from one module; `tabular-nums` keeps
live digits from jittering layout.

**Why:** unit bugs are contract bugs between people; one module makes the
convention greppable and the fix single-site.

## 15. Derived, not duplicated, domain values

**Where:** home consumption (`EnergyFlowDiagram`), grid power in the
simulators.

No device measures "home load" - it's computed from the balance
(`home = solar − battery + grid`), and the simulator's grid value closes the
same equation from the other side. The models can't disagree with themselves.

**Why:** deriving from invariants beats transmitting redundant values that can
drift; when a number *can* be computed from the others, transmitting it too
creates a consistency liability.

---

## Anti-patterns deliberately avoided

- **No request/response cache library for push data** - the stream is a
  subscription; TanStack Query would model it wrong. (The one REST read uses a
  20-line hook.)
- **No UI/chart framework** - the entire visual layer is explainable CSS/SVG;
  nothing to audit blind.
- **No `any`, no unchecked casts** - the two narrowing points
  (`telemetryOf`, validators) are explicit and commented.
- **No God component** - the largest component is composition, not logic.
- **No silent failure** - dropped frames log in dev; backend failures log with
  tracebacks; the UI names its degraded states instead of hiding them.
