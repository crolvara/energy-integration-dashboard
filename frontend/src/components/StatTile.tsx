/**
 * StatTile — one headline metric of the site summary: a big value, a caption,
 * an accent colour, and an optional sparkline of recent history.
 */

import { Sparkline } from './Sparkline'

interface StatTileProps {
  readonly label: string
  readonly value: string
  readonly sub?: string
  /** CSS colour (usually a semantic energy token) for accent + sparkline. */
  readonly color: string
  readonly history?: readonly number[] | undefined
  readonly signed?: boolean
  readonly dimmed?: boolean
}

export function StatTile({
  label,
  value,
  sub,
  color,
  history,
  signed = false,
  dimmed = false,
}: StatTileProps) {
  return (
    <article className={`tile ${dimmed ? 'tile--dimmed' : ''}`} style={{ ['--accent' as string]: color }}>
      <header className="tile__head">
        <span className="tile__label">{label}</span>
      </header>
      <div className="tile__value" aria-live="polite">
        {value}
      </div>
      {sub && <div className="tile__sub">{sub}</div>}
      {history && history.length >= 2 && (
        <div className="tile__spark">
          <Sparkline values={history} color={color} signed={signed} width={220} height={40} />
        </div>
      )}
    </article>
  )
}
