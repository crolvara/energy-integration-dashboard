"""Server-side event evaluator - the Python twin of the frontend `events.ts`.

Turns the telemetry stream into edge-triggered operational events (one crossing
→ one event). Events are persisted to PostgreSQL and broadcast to WebSocket
clients. Shape matches the TypeScript `FleetEvent` exactly (camelCase deviceId).
"""

from __future__ import annotations

import itertools
import time
from dataclasses import dataclass, field

from .fleet import DEVICES

SOC_LOW = 15.0
TEMP_HIGH = 34.0
SOC_FULL = 99.5
FREQ_MIN = 49.8
FREQ_MAX = 50.2

_NAME = {d["id"]: d["name"] for d in DEVICES}
_seq = itertools.count(1)


def _make(device_id: str, severity: str, code: str, message: str) -> dict:
    return {
        "id": f"evt-{next(_seq)}",
        "ts": int(time.time() * 1000),
        "deviceId": device_id,
        "severity": severity,
        "code": code,
        "message": message,
    }


@dataclass
class _Flags:
    soc_low: bool = False
    temp_high: bool = False
    full: bool = False
    freq_bad: bool = False
    ev_conn: bool = False
    last_session: float = 0.0


@dataclass
class EventEvaluator:
    state: dict[str, _Flags] = field(default_factory=dict)

    def process(self, frame: dict) -> list[dict]:
        flags = self.state.setdefault(frame["deviceId"], _Flags())
        events: list[dict] = []
        kind = frame["kind"]

        if kind == "battery":
            low = frame["soc"] < SOC_LOW
            if low and not flags.soc_low:
                events.append(_make(frame["deviceId"], "warning", "battery_low", f"Battery low ({frame['soc']:.0f}%)"))
            flags.soc_low = low

            hot = frame["temperatureC"] > TEMP_HIGH
            if hot and not flags.temp_high:
                events.append(_make(frame["deviceId"], "warning", "battery_hot", f"Battery temperature high ({frame['temperatureC']:.1f} °C)"))
            flags.temp_high = hot

            full = frame["soc"] >= SOC_FULL
            if full and not flags.full:
                events.append(_make(frame["deviceId"], "info", "battery_full", "Battery fully charged"))
            flags.full = full

        elif kind == "grid_meter":
            bad = frame["frequencyHz"] < FREQ_MIN or frame["frequencyHz"] > FREQ_MAX
            if bad and not flags.freq_bad:
                events.append(_make(frame["deviceId"], "warning", "grid_freq", f"Grid frequency out of range ({frame['frequencyHz']:.2f} Hz)"))
            flags.freq_bad = bad

        elif kind == "ev_charger":
            if frame["vehicleConnected"] and not flags.ev_conn:
                events.append(_make(frame["deviceId"], "info", "ev_connected", "EV connected - charging started"))
            if not frame["vehicleConnected"] and flags.ev_conn:
                events.append(_make(frame["deviceId"], "info", "ev_complete", f"EV charging complete ({flags.last_session:.1f} kWh)"))
            flags.ev_conn = frame["vehicleConnected"]
            flags.last_session = frame["sessionKwh"]

        return events


def fault_event(device_id: str, faulted: bool) -> dict:
    name = _NAME.get(device_id, device_id)
    if faulted:
        return _make(device_id, "critical", "fault_injected", f"{name} reported a fault")
    return _make(device_id, "info", "fault_cleared", f"{name} fault cleared")


def command_event(device_id: str, command: str, value: bool) -> dict:
    messages = {
        "ev_pause": ("EV charging paused", "EV charging resumed"),
        "battery_hold": ("Battery set to hold", "Battery set to auto"),
    }
    pair = messages.get(command)
    message = (pair[0] if value else pair[1]) if pair else f"{command} = {value}"
    return _make(device_id, "info", command, message)
