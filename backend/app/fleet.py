"""Server-side fleet simulator.

Mirrors the browser `fleet.ts` so the mock and the real backend behave
identically. In production these numbers would come from hardware - Modbus TCP
registers on the inverter and grid meter, a BMS on the battery, a vendor cloud
API on the EV charger - and be normalised here by the integration layer. The
frames emitted use the exact camelCase field names the TypeScript client
expects, so they cross the WebSocket without any translation.
"""

from __future__ import annotations

import math
import random
import time
from dataclasses import dataclass, field

SITE = "Residential Site · #A12"

DEVICES: list[dict[str, str]] = [
    {"id": "inv-1", "kind": "inverter", "name": "Inverter · Roof South", "site": SITE},
    {"id": "bat-1", "kind": "battery", "name": "Home Battery · 10 kWh", "site": SITE},
    {"id": "evc-1", "kind": "ev_charger", "name": "EV Charger · Driveway", "site": SITE},
    {"id": "mtr-1", "kind": "grid_meter", "name": "Grid Meter · Utility Point", "site": SITE},
]

# Physical constants of the modelled site.
BATTERY_CAPACITY_KWH = 10.0
BATTERY_MAX_POWER_KW = 3.6
BATTERY_MIN_SOC = 10.0
BATTERY_MAX_SOC = 100.0
INVERTER_PEAK_KW = 8.0
EV_CHARGE_POWER_KW = 7.4
EV_SESSION_TARGET_KWH = 22.0
BASE_HOUSE_LOAD_KW = 0.4
NOMINAL_GRID_HZ = 50.0


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def _round(v: float, dp: int = 2) -> float:
    """Half-up rounding, matching JS `Math.round` (Python's built-in `round`
    is banker's rounding - the mirrored `fleet.ts` must emit identical digits)."""
    f = 10.0**dp
    return math.floor(v * f + 0.5) / f


def _jitter(amp: float) -> float:
    return (random.random() * 2 - 1) * amp


def _solar_factor(hour: float) -> float:
    """Gaussian daylight curve: 0 before dawn / after dusk, peak at ~13:00."""
    if hour < 6 or hour > 20:
        return 0.0
    x = (hour - 13.0) / 5.5
    return math.exp(-(x * x))


@dataclass
class FleetSimulator:
    hour_of_day: float = 11.3
    battery_soc: float = 64.0
    inverter_today_kwh: float = 18.4
    ev_session_kwh: float = 0.0
    ev_connected: bool = False
    faults: set[str] = field(default_factory=set)
    ev_paused: bool = False
    battery_hold: bool = False

    def toggle_fault(self, device_id: str) -> bool:
        if device_id in self.faults:
            self.faults.discard(device_id)
            return False
        self.faults.add(device_id)
        return True

    def set_control(self, command: str, value: bool) -> None:
        if command == "ev_pause":
            self.ev_paused = value
        elif command == "battery_hold":
            self.battery_hold = value

    def tick(self, dt_seconds: float) -> list[dict]:
        # Virtual clock: ~10 real seconds per virtual hour (full day ≈ 4 min).
        virtual_hours = dt_seconds * 0.1
        self.hour_of_day = (self.hour_of_day + virtual_hours) % 24
        dt_hours = virtual_hours

        solar = _clamp(
            INVERTER_PEAK_KW * _solar_factor(self.hour_of_day) + _jitter(0.15),
            0.0,
            INVERTER_PEAK_KW,
        )
        self.inverter_today_kwh += solar * dt_hours

        # EV charger: vehicles connect/disconnect stochastically.
        if not self.ev_connected and random.random() < 0.02:
            self.ev_connected = True
            self.ev_session_kwh = 0.0
        ev_power = 0.0
        if self.ev_connected and not self.ev_paused:
            ev_power = EV_CHARGE_POWER_KW
            self.ev_session_kwh += ev_power * dt_hours
            if self.ev_session_kwh >= EV_SESSION_TARGET_KWH:
                self.ev_connected = False

        house_load = BASE_HOUSE_LOAD_KW + max(0.0, _jitter(0.6)) + ev_power

        # Battery orchestration - the automation layer in miniature.
        surplus = solar - house_load
        battery_power = 0.0
        if self.battery_hold:
            battery_power = 0.0  # held: all surplus/deficit goes to the grid
        elif surplus > 0 and self.battery_soc < BATTERY_MAX_SOC:
            battery_power = min(surplus, BATTERY_MAX_POWER_KW)
        elif surplus < 0 and self.battery_soc > BATTERY_MIN_SOC:
            battery_power = max(surplus, -BATTERY_MAX_POWER_KW)
        self.battery_soc = _clamp(
            self.battery_soc + (battery_power * dt_hours) / BATTERY_CAPACITY_KWH * 100.0,
            BATTERY_MIN_SOC,
            BATTERY_MAX_SOC,
        )

        grid_power = house_load + battery_power - solar
        now_ms = int(time.time() * 1000)

        frames: list[dict] = [
            {
                "kind": "inverter",
                "deviceId": "inv-1",
                "timestamp": now_ms,
                "status": "error" if "inv-1" in self.faults else "online",
                "acPowerKw": _round(solar),
                "dcVoltage": _round(380 + _jitter(12) if solar > 0.1 else 0.0, 0),
                "todayKwh": _round(self.inverter_today_kwh, 1),
            },
            {
                "kind": "battery",
                "deviceId": "bat-1",
                "timestamp": now_ms,
                "status": (
                    "error"
                    if "bat-1" in self.faults
                    else "degraded"
                    if self.battery_soc <= BATTERY_MIN_SOC + 0.5
                    else "online"
                ),
                "soc": _round(self.battery_soc, 1),
                "powerKw": _round(battery_power),
                "temperatureC": _round(24 + abs(battery_power) * 1.5 + _jitter(0.4), 1),
            },
            {
                "kind": "ev_charger",
                "deviceId": "evc-1",
                "timestamp": now_ms,
                "status": "error" if "evc-1" in self.faults else "online",
                "powerKw": _round(ev_power),
                "sessionKwh": _round(self.ev_session_kwh, 1),
                "vehicleConnected": self.ev_connected,
            },
            {
                "kind": "grid_meter",
                "deviceId": "mtr-1",
                "timestamp": now_ms,
                "status": "error" if "mtr-1" in self.faults else "online",
                "powerKw": _round(grid_power),
                "frequencyHz": _round(NOMINAL_GRID_HZ + _jitter(0.05)),
            },
        ]

        # A faulted device stops reporting; the client's staleness detection is
        # what surfaces the problem (exactly like a dead field link).
        return [f for f in frames if f["deviceId"] not in self.faults]


def primary_metric(frame: dict) -> float:
    """The representative reading used for the sparkline history column."""
    kind = frame["kind"]
    if kind == "inverter":
        return float(frame["acPowerKw"])
    if kind == "battery":
        return float(frame["soc"])
    # ev_charger and grid_meter both expose powerKw
    return float(frame["powerKw"])
