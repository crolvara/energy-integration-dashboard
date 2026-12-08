/**
 * Sparkline - a dependency-free inline SVG trend line.
 *
 * Auto-scales to the data range. When the series crosses zero (e.g. battery or
 * grid power, which can be negative), it draws a faint zero baseline so the
 * sign of the flow is readable at a glance.
 *
 * Colour is applied via the SVG's CSS `color` and referenced with
 * `currentColor`, so callers can pass a CSS custom property (`var(--c-solar)`)
 * - which would not resolve as a raw SVG presentation attribute. The gradient
 * id is per-instance (`useId`) to avoid collisions between sparklines.
 */

import { useId } from 'react'

interface SparklineProps {
  readonly values: readonly number[]
  readonly color: string
  readonly width?: number
  readonly height?: number
  /** Draw a zero baseline when the data spans positive and negative. */
  readonly signed?: boolean
  readonly ariaLabel?: string
}

export function Sparkline({
  values,
  color,
  width = 120,
  height = 36,
  signed = false,
  ariaLabel,
}: SparklineProps) {
  const gradientId = useId()

  if (values.length < 2) {
    return <svg width={width} height={height} role="presentation" aria-hidden="true" />
  }

  const pad = 3
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const innerH = height - pad * 2
  const innerW = width - pad * 2
  const stepX = innerW / (values.length - 1)

  const y = (v: number): number => pad + innerH - ((v - min) / span) * innerH
  const x = (i: number): number => pad + i * stepX

  const line = values
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join(' ')

  const showZero = signed && min < 0 && max > 0
  const areaBase = showZero ? y(0) : height - pad
  const area = `${line} L${x(values.length - 1).toFixed(1)},${areaBase.toFixed(1)} L${x(0).toFixed(1)},${areaBase.toFixed(1)} Z`

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role={ariaLabel ? 'img' : 'presentation'}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      preserveAspectRatio="none"
      style={{ color }}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {showZero && (
        <line
          x1={pad}
          y1={y(0)}
          x2={width - pad}
          y2={y(0)}
          stroke="currentColor"
          strokeOpacity="0.25"
          strokeDasharray="2 3"
          strokeWidth="1"
        />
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
    </svg>
  )
}
