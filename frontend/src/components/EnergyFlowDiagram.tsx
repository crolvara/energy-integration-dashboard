/**
 * EnergyFlowDiagram — a live power-flow schematic of the site.
 *
 * Four endpoints (Solar, Grid, Battery, Home) connect to a central junction.
 * Each edge animates in the *direction power is actually flowing* and thickens
 * with magnitude, so the whole energy balance of the home is readable in one
 * glance: solar splitting between the house, the battery and the grid; the
 * battery charging or discharging; the grid importing or exporting.
 *
 * Home consumption isn't sent directly by any device — it's derived from the
 * energy balance (home = solar − battery + grid), which is exactly how a real
 * meter-less consumption figure is computed.
 */

import { formatPercent, formatPower } from '../lib/format'
import { findByKind, telemetryOf } from '../lib/selectors'
import type { DeviceView } from '../hooks/useDeviceStream'

const CENTER = { x: 220, y: 165 }
const SOLAR = { x: 220, y: 75 }
const GRID = { x: 126, y: 165 }
const BATTERY = { x: 314, y: 165 }
const HOME = { x: 220, y: 256 }

const ACTIVE_KW = 0.1 // below this, treat an edge as idle

interface FlowEdgeProps {
  readonly a: { x: number; y: number }
  readonly b: { x: number; y: number }
  /** Signed power; sign decides direction, |value| decides speed/width. */
  readonly power: number
  /** When true, positive power flows a→b; when false, positive flows b→a. */
  readonly positiveIsAToB: boolean
  readonly color: string
}

function FlowEdge({ a, b, power, positiveIsAToB, color }: FlowEdgeProps) {
  const magnitude = Math.abs(power)
  const active = magnitude > ACTIVE_KW
  // Orient the drawn line in the direction of flow so dashes animate correctly.
  const forward = positiveIsAToB ? power >= 0 : power < 0
  const src = forward ? a : b
  const dst = forward ? b : a
  const width = Math.min(2 + magnitude * 1.1, 9)
  const duration = Math.max(0.35, 1.3 - magnitude * 0.12)

  return (
    <g>
      <line
        x1={a.x}
        y1={a.y}
        x2={b.x}
        y2={b.y}
        className="flow-base"
      />
      {active && (
        <line
          x1={src.x}
          y1={src.y}
          x2={dst.x}
          y2={dst.y}
          className="flow-pulse"
          style={{ stroke: color, strokeWidth: width, animationDuration: `${duration}s` }}
        />
      )}
    </g>
  )
}

interface NodeProps {
  readonly cx: number
  readonly cy: number
  readonly label: string
  readonly value: string
  readonly sub?: string
  readonly color: string
  readonly dimmed?: boolean
}

function FlowNode({ cx, cy, label, value, sub, color, dimmed }: NodeProps) {
  const w = 116
  const h = 60
  return (
    <g className={`flow-node ${dimmed ? 'flow-node--dim' : ''}`}>
      <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx={12} className="flow-node__box" />
      {/* var(--…) does not resolve as an SVG presentation attribute; style does. */}
      <circle cx={cx - w / 2 + 16} cy={cy - h / 2 + 16} r={4} style={{ fill: color }} />
      <text x={cx - w / 2 + 28} y={cy - h / 2 + 20} className="flow-node__label">
        {label}
      </text>
      <text x={cx} y={cy + 6} className="flow-node__value" textAnchor="middle">
        {value}
      </text>
      {sub && (
        <text x={cx} y={cy + 22} className="flow-node__sub" textAnchor="middle">
          {sub}
        </text>
      )}
    </g>
  )
}

export function EnergyFlowDiagram({ devices }: { devices: readonly DeviceView[] }) {
  const inverterView = findByKind(devices, 'inverter')
  const batteryView = findByKind(devices, 'battery')
  const gridView = findByKind(devices, 'grid_meter')

  const inverter = telemetryOf(inverterView, 'inverter')
  const battery = telemetryOf(batteryView, 'battery')
  const grid = telemetryOf(gridView, 'grid_meter')

  const solarKw = inverterView?.stale ? 0 : (inverter?.acPowerKw ?? 0)
  const batteryKw = batteryView?.stale ? 0 : (battery?.powerKw ?? 0) // + charge / − discharge
  const gridKw = gridView?.stale ? 0 : (grid?.powerKw ?? 0) // + import / − export
  const homeKw = Math.max(0, solarKw - batteryKw + gridKw)

  const gridSub = gridKw > ACTIVE_KW ? 'Importing' : gridKw < -ACTIVE_KW ? 'Exporting' : 'Balanced'
  const batterySub =
    batteryKw > ACTIVE_KW ? 'Charging' : batteryKw < -ACTIVE_KW ? 'Discharging' : 'Idle'

  return (
    <section className="diagram" aria-label="Live power flow">
      <div className="diagram__head">
        <span className="tile__label">Power Flow</span>
      </div>
      <svg viewBox="0 0 440 320" className="diagram__svg" role="img" aria-label="Live energy flow between solar, grid, battery and home">
        {/* Edges (drawn first, under the nodes) */}
        <FlowEdge a={SOLAR} b={CENTER} power={solarKw} positiveIsAToB color="var(--c-solar)" />
        <FlowEdge a={GRID} b={CENTER} power={gridKw} positiveIsAToB color="var(--c-grid)" />
        <FlowEdge a={CENTER} b={BATTERY} power={batteryKw} positiveIsAToB color="var(--c-battery)" />
        <FlowEdge a={CENTER} b={HOME} power={homeKw} positiveIsAToB color="var(--c-load)" />

        <circle cx={CENTER.x} cy={CENTER.y} r={5} className="flow-hub" />

        {/* Nodes */}
        <FlowNode
          cx={SOLAR.x}
          cy={SOLAR.y}
          label="Solar"
          value={formatPower(solarKw)}
          color="var(--c-solar)"
          dimmed={inverterView?.stale ?? false}
        />
        <FlowNode
          cx={GRID.x}
          cy={GRID.y}
          label="Grid"
          value={formatPower(Math.abs(gridKw))}
          sub={gridSub}
          color="var(--c-grid)"
          dimmed={gridView?.stale ?? false}
        />
        <FlowNode
          cx={BATTERY.x}
          cy={BATTERY.y}
          label="Battery"
          value={battery ? formatPercent(battery.soc) : '—'}
          sub={batterySub}
          color="var(--c-battery)"
          dimmed={batteryView?.stale ?? false}
        />
        <FlowNode
          cx={HOME.x}
          cy={HOME.y}
          label="Home"
          value={formatPower(homeKw)}
          color="var(--c-load)"
        />
      </svg>
    </section>
  )
}
