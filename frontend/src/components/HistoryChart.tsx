/**
 * HistoryChart - a larger time-series chart for the device drill-down. Same
 * dependency-free SVG approach as the sparkline, with y-axis min/max labels, a
 * couple of gridlines, and a zero baseline for signed series.
 */

import { useId } from 'react'

interface HistoryChartProps {
  readonly values: readonly number[]
  readonly color: string
  readonly signed?: boolean
  /** Formats a y value for the axis labels (e.g. "7.8 kW"). */
  readonly formatValue: (v: number) => string
}

const W = 640
const H = 220
const PAD_L = 8
const PAD_R = 8
const PAD_T = 14
const PAD_B = 14

export function HistoryChart({ values, color, signed = false, formatValue }: HistoryChartProps) {
  const gradientId = useId()

  if (values.length < 2) {
    return <div className="chart chart--empty">Not enough data yet.</div>
  }

  const rawMin = Math.min(...values)
  const rawMax = Math.max(...values)
  // Pad the range a touch so the line never hugs the top/bottom edge.
  const pad = (rawMax - rawMin || 1) * 0.08
  const min = signed ? Math.min(rawMin - pad, 0) : rawMin - pad
  const max = signed ? Math.max(rawMax + pad, 0) : rawMax + pad
  const span = max - min || 1

  const innerW = W - PAD_L - PAD_R
  const innerH = H - PAD_T - PAD_B
  const x = (i: number): number => PAD_L + (i / (values.length - 1)) * innerW
  const y = (v: number): number => PAD_T + innerH - ((v - min) / span) * innerH

  const line = values
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join(' ')
  const showZero = signed && min < 0 && max > 0
  const areaBase = showZero ? y(0) : H - PAD_B
  const area = `${line} L${x(values.length - 1).toFixed(1)},${areaBase.toFixed(1)} L${x(0).toFixed(1)},${areaBase.toFixed(1)} Z`

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="chart"
      preserveAspectRatio="none"
      role="img"
      aria-label="Historical trend"
      style={{ color }}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.24" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* gridlines */}
      <line x1={PAD_L} y1={PAD_T} x2={W - PAD_R} y2={PAD_T} className="chart__grid" />
      <line x1={PAD_L} y1={H - PAD_B} x2={W - PAD_R} y2={H - PAD_B} className="chart__grid" />
      {showZero && (
        <line x1={PAD_L} y1={y(0)} x2={W - PAD_R} y2={y(0)} className="chart__zero" />
      )}

      <path d={area} fill={`url(#${gradientId})`} stroke="none" />
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
      />

      {/* y-axis labels */}
      <text x={PAD_L + 2} y={PAD_T + 10} className="chart__label">
        {formatValue(max)}
      </text>
      <text x={PAD_L + 2} y={H - PAD_B - 3} className="chart__label">
        {formatValue(min)}
      </text>
    </svg>
  )
}
