/**
 * Small typed selectors over the device views. `telemetryOf` narrows a view's
 * telemetry to a specific device kind, so callers get the exact reading type
 * (e.g. `InverterTelemetry`) without unsafe casts scattered around the UI.
 */

import type { DeviceView } from '../hooks/useDeviceStream'
import type { DeviceKind, TelemetryOf } from '../types'

export function findByKind(
  devices: readonly DeviceView[],
  kind: DeviceKind,
): DeviceView | undefined {
  return devices.find((d) => d.info.kind === kind)
}

/** The live reading of `view`, narrowed to `kind`, or null if not available. */
export function telemetryOf<K extends DeviceKind>(
  view: DeviceView | undefined,
  kind: K,
): TelemetryOf<K> | null {
  if (view?.latest && view.latest.kind === kind) {
    return view.latest as TelemetryOf<K>
  }
  return null
}
