/**
 * Header - brand, dashboard identity, live connection status, and the
 * outage demo control. The mode chip makes it explicit whether the data is
 * coming from the FastAPI backend or the in-browser mock.
 */

import type { ConnectionState } from '../types'
import { ConnectionBadge } from './StatusBadges'
import { Logo } from './Logo'

interface HeaderProps {
  readonly connectionState: ConnectionState
  readonly countdownS: number | null
  readonly mode: 'mock' | 'ws'
  readonly site: string
  readonly onOutage: () => void
}

export function Header({ connectionState, countdownS, mode, site, onOutage }: HeaderProps) {
  return (
    <header className="app-header">
      <div className="app-header__brand">
        <Logo className="app-header__logo" />
        <div className="app-header__titles">
          <h1>Energy Integration Dashboard</h1>
          <p>{site}</p>
        </div>
      </div>

      <div className="app-header__status">
        <span className={`mode-chip mode-chip--${mode}`} title={
          mode === 'ws'
            ? 'Live telemetry from the FastAPI + PostgreSQL backend'
            : 'Simulated telemetry generated in the browser'
        }>
          {mode === 'ws' ? 'Live backend' : 'Mock data'}
        </span>
        <ConnectionBadge state={connectionState} countdownS={countdownS} />
        <button type="button" className="ghost-btn" onClick={onOutage}>
          Simulate outage
        </button>
      </div>
    </header>
  )
}
