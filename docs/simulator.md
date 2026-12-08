# Simulator & event rules

The simulator stands in for the field: in production these numbers arrive from
hardware (Modbus registers on the inverter and meter, a BMS on the battery, a
vendor cloud API on the charger) and get normalised by the integration layer.
Here they are generated - but **internally consistent**, so the dashboard shows
a physically coherent site, not four independent random walks.

It exists twice (the **dual-port rule**): `frontend/src/simulator/fleet.ts`
drives mock mode, `backend/app/fleet.py` drives the backend. Same constants,
same formulas, same field names, same half-up rounding. Change one → change
both, in the same commit.

## The modelled site

One residential site, four devices:

| Device | Id | Constants |
| --- | --- | --- |
| Solar inverter | `inv-1` | peak 8 kW |
| Home battery | `bat-1` | 10 kWh, ±3.6 kW, SoC floor 10 % |
| EV charger | `evc-1` | 7.4 kW, session target 22 kWh |
| Grid meter | `mtr-1` | nominal 50 Hz |

**Virtual clock:** 10 real seconds ≈ 1 virtual hour → a full solar day in about
4 minutes. Fast enough to watch the curve move during a demo, slow enough to
read.

## One tick (1 Hz)

1. **Solar** - a Gaussian daylight bell (production ~06:00–20:00, peak at
   13:00) scaled to 8 kW, plus bounded jitter, clamped ≥ 0.
2. **EV charger** - vehicles connect stochastically (~2 %/tick). While
   connected (and not paused) it draws a constant 7.4 kW until the session
   reaches 22 kWh, then unplugs.
3. **House load** - 0.4 kW baseline + upward-biased appliance noise + EV draw.
4. **Battery orchestration** - *the automation layer in miniature*:

   ```
   surplus = solar − house_load
   surplus > 0 and SoC < 100 %  →  charge     min(surplus, 3.6 kW)
   surplus < 0 and SoC > 10 %   →  discharge  max(surplus, −3.6 kW)
   battery_hold                 →  0 (all surplus/deficit goes to the grid)
   ```

5. **Grid closes the balance** - `grid = house_load + battery − solar`
   (+ import / − export). The Home node in the flow diagram is *derived* from
   this same balance client-side (`home = solar − battery + grid`), exactly how
   a meter-less consumption figure is computed in reality.
6. **Faulted devices are removed from the frame list** - a fault doesn't send
   an "error frame"; the device goes *silent*, and the client's staleness
   detection is what surfaces it. This mirrors a dead field link.

Statuses in frames: `error` (fault-flagged, only visible in the tick where the
device still reports), `degraded` (battery at the SoC floor), otherwise
`online`. `offline` never appears on the wire - it is client-derived.

## Event rules (`lib/events.ts` ↔ `app/events.py`)

Edge-triggered: each rule keeps a per-device boolean and fires **only on the
false → true transition** - one crossing, one event, regardless of how long the
condition holds.

| Code | Trigger (edge) | Severity |
| --- | --- | --- |
| `battery_low` | SoC drops below 15 % | warning |
| `battery_hot` | temperature exceeds 34 °C | warning |
| `battery_full` | SoC reaches 99.5 % | info |
| `grid_freq` | frequency leaves 49.8–50.2 Hz | warning |
| `ev_connected` | vehicle plugs in | info |
| `ev_complete` | vehicle unplugs (reports delivered kWh) | info |
| `fault_injected` / `fault_cleared` | demo fault toggled | critical / info |
| `ev_pause` / `battery_hold` | control command applied | info |

Fault and command events are raised from the control path (not the telemetry
stream) so they appear even while a device is silent.

## Demo controls

Three controls exist to make the interesting edge states happen on demand
instead of waiting for them:

- **Simulate outage** - the transport refuses (re)connections for **7 s**
  (`SIMULATED_OUTAGE_MS` in `lib/stream.ts`). The reconnect machinery cannot
  tell it from a dead backend, so the audience watches the real failure story:
  backoff attempts at ~1 s / 3 s / 7 s with a live countdown, last known values
  kept, staleness flipping devices to Offline at the 5 s mark, then recovery -
  and in ws mode the event log back-fills from PostgreSQL. 7 s is tuned so the
  **third** retry is the one that succeeds.
- **Inject fault** (per device) - the device stops reporting; ~5 s later
  staleness marks it Offline. Toggling raises `fault_injected` /
  `fault_cleared` events.
- **Pause charging / Hold battery** - commands flow UI → transport →
  simulator; the effect is visible in the next frames (EV drops to 0 kW, the
  battery stops absorbing surplus and the grid takes it).

## Mock gateway (`simulator/gateway.ts`)

Wraps the simulator in a stream-shaped transport so mock mode exercises the
same client code paths as the backend:

- 350 ms simulated handshake before `onOpen`.
- `onOpen` receives the same `StreamSnapshot` shape as the WS client - empty
  seed/backlog (no store in the browser) but **real control positions**, so
  toggle state survives reconnects in mock mode too.
- A shared 1 Hz loop drives all connections; it stops when the last consumer
  disconnects and restarts on demand.
- The same 7 s outage window as `WsClient`.

## Extending the fleet

Adding a device kind is a **compile-guided** change:

1. Add the variant to the `Telemetry` union in `types.ts` and to `DeviceKind`.
2. The compiler now fails every exhaustive `switch` - `primaryMetric`,
   `deviceReadings`, `kindValueFormatter`, `validate.ts`, the evaluators -
   until each handles the new kind.
3. Mirror the physics + event rules in **both** `fleet.ts`/`fleet.py` and
   `events.ts`/`events.py` (dual-port rule), emitting identical camelCase
   fields.
4. Add the device to `DEVICES` in both ports; the DB registry seeds itself on
   next startup.
