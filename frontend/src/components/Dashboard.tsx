/**
 * Dashboard - top-level composition. Owns nothing but a little UI state (which
 * devices the operator has faulted, for correct button labels); all live data
 * comes from `useDeviceStream`.
 */

import { useCallback, useEffect, useState } from 'react'
import { useDeviceStream } from '../hooks/useDeviceStream'
import { DEVICES } from '../simulator/fleet'
import { DeviceCard, type DeviceControl } from './DeviceCard'
import { DeviceDetail } from './DeviceDetail'
import { EnergyFlow } from './EnergyFlow'
import { EnergyFlowDiagram } from './EnergyFlowDiagram'
import { EventsPanel } from './EventsPanel'
import { Header } from './Header'
import type { DeviceView } from '../hooks/useDeviceStream'

const SITE = DEVICES[0]?.site ?? 'Site'

export function Dashboard() {
  const stream = useDeviceStream()
  const [faulted, setFaulted] = useState<ReadonlySet<string>>(() => new Set())
  const [evPaused, setEvPaused] = useState(false)
  const [batteryHold, setBatteryHold] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  // Re-sync the optimistic toggle state from the backend's control snapshot on
  // every (re)connect, so a page reload or a reconnect can't leave the buttons
  // inverted relative to what the simulator is actually doing.
  const { controls } = stream
  useEffect(() => {
    if (!controls) return
    setEvPaused(controls.evPaused)
    setBatteryHold(controls.batteryHold)
    setFaulted(new Set(controls.faulted))
  }, [controls])

  const handleToggleFault = useCallback(
    (id: string) => {
      stream.toggleFault(id)
      setFaulted((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    },
    [stream.toggleFault],
  )

  const { sendCommand } = stream

  // Build the per-device control (EV pause, battery hold) where one applies.
  const controlFor = useCallback(
    (device: DeviceView): DeviceControl | undefined => {
      if (device.info.kind === 'ev_charger') {
        return {
          active: evPaused,
          labelOff: 'Pause charging',
          labelOn: 'Resume charging',
          onToggle: () => {
            const value = !evPaused
            setEvPaused(value)
            sendCommand({ deviceId: device.info.id, command: 'ev_pause', value })
          },
        }
      }
      if (device.info.kind === 'battery') {
        return {
          active: batteryHold,
          labelOff: 'Hold',
          labelOn: 'Resume auto',
          onToggle: () => {
            const value = !batteryHold
            setBatteryHold(value)
            sendCommand({ deviceId: device.info.id, command: 'battery_hold', value })
          },
        }
      }
      return undefined
    },
    [evPaused, batteryHold, sendCommand],
  )

  const countdownS =
    stream.reconnect !== null
      ? Math.max(0, Math.ceil((stream.reconnect.nextRetryAt - stream.now) / 1000))
      : null

  const showBanner =
    stream.connectionState === 'reconnecting' || stream.connectionState === 'closed'

  const selected = selectedId
    ? (stream.devices.find((d) => d.info.id === selectedId) ?? null)
    : null

  return (
    <div className="app">
      <Header
        connectionState={stream.connectionState}
        countdownS={countdownS}
        mode={stream.mode}
        site={SITE}
        onOutage={stream.simulateOutage}
      />

      {showBanner && (
        <div className="banner" role="status" aria-live="polite">
          <span className="banner__spinner" aria-hidden="true" />
          <span>
            {stream.lastReason ? `Link dropped: ${stream.lastReason}. ` : ''}
            {stream.reconnect
              ? `Reconnecting (attempt ${stream.reconnect.attempt})${
                  countdownS && countdownS > 0 ? ` in ${countdownS}s` : '…'
                }`
              : 'Reconnecting…'}
            {' '}Showing last known values.
          </span>
        </div>
      )}

      <main className="app-main">
        <section className="overview">
          <EnergyFlowDiagram devices={stream.devices} />
          <EnergyFlow devices={stream.devices} />
        </section>

        <section className="device-grid" aria-label="Devices">
          {stream.devices.map((d) => (
            <DeviceCard
              key={d.info.id}
              device={d}
              now={stream.now}
              faulted={faulted.has(d.info.id)}
              control={controlFor(d)}
              onToggleFault={handleToggleFault}
              onOpenDetail={setSelectedId}
            />
          ))}
          {stream.devices.length === 0 && (
            <p className="empty">Connecting to the fleet…</p>
          )}

          {/* Events sit in the same grid so they fill the space left beside the
              last device card (the grid meter) on wide layouts; full-width when
              the grid collapses. */}
          <EventsPanel events={stream.events} now={stream.now} />
        </section>
      </main>

      <footer className="app-foot">
        <span>
          Integration &amp; automation layer · {stream.devices.length} devices ·
          telemetry @ 1&nbsp;Hz
        </span>
        <span className="app-foot__hint">
          Data source: {stream.mode === 'ws' ? 'FastAPI + PostgreSQL over WebSocket' : 'in-browser simulator'}
        </span>
      </footer>

      {selected && <DeviceDetail device={selected} onClose={() => setSelectedId(null)} />}
    </div>
  )
}
