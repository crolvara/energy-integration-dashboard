"""FastAPI application: the integration & automation layer.

Responsibilities:
  * Run the fleet simulator on a 1 Hz loop.
  * Persist every frame to PostgreSQL (time series).
  * Broadcast every frame to all connected WebSocket clients (the live stream).
  * Expose REST for the device roster, recent history (sparkline seed) and the
    per-device history, plus a demo control to inject device faults.

In a real deployment the simulator would be replaced by Modbus/vendor pollers
feeding the same broadcast+persist path; nothing else here would change.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
from collections.abc import AsyncIterator

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .db import Database
from .events import EventEvaluator, command_event, fault_event
from .fleet import FleetSimulator

TICK_SECONDS = 1.0
CORS_ORIGINS = os.environ.get("CORS_ORIGINS", "http://localhost:5173").split(",")

log = logging.getLogger("energy.integration")


class CommandBody(BaseModel):
    deviceId: str
    command: str
    value: bool


class ConnectionManager:
    """Tracks live WebSocket clients and fans telemetry out to them."""

    def __init__(self) -> None:
        self._active: set[WebSocket] = set()

    async def connect(self, ws: WebSocket, roster: list[dict], controls: dict) -> None:
        await ws.accept()
        self._active.add(ws)
        await ws.send_text(
            json.dumps({"type": "roster", "devices": roster, "controls": controls})
        )

    def disconnect(self, ws: WebSocket) -> None:
        self._active.discard(ws)

    async def broadcast(self, message: dict) -> None:
        if not self._active:
            return
        payload = json.dumps(message)
        dead: list[WebSocket] = []
        for ws in list(self._active):
            try:
                await ws.send_text(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._active.discard(ws)

    async def broadcast_frame(self, frame: dict) -> None:
        await self.broadcast({"type": "frame", "frame": frame})

    async def broadcast_event(self, event: dict) -> None:
        await self.broadcast({"type": "event", "event": event})


sim = FleetSimulator()
evaluator = EventEvaluator()
manager = ConnectionManager()


def _control_snapshot() -> dict:
    """Current control/fault positions, sent with the roster so a freshly
    (re)connected client starts from reality instead of assuming defaults."""
    return {
        "evPaused": sim.ev_paused,
        "batteryHold": sim.battery_hold,
        "faulted": sorted(sim.faults),
    }


async def _emit_event(app: FastAPI, event: dict) -> None:
    """Persist an event, then fan it out to all clients.

    The broadcast reuses the database row id (`db-<id>`) so the same event has
    the same identity over the stream and over `GET /api/events` — that is what
    lets the client dedupe when it merges the backlog on reconnect.
    """
    try:
        row_id = await app.state.db.insert_event(event)
        if row_id is not None:
            event = {**event, "id": f"db-{row_id}"}
    except Exception:
        log.exception("failed to persist event %s", event.get("code"))
    await manager.broadcast_event(event)


async def _telemetry_loop(app: FastAPI) -> None:
    """Tick the simulator, persist each frame, broadcast it, then raise events."""
    db: Database = app.state.db
    while True:
        await asyncio.sleep(TICK_SECONDS)
        try:
            frames = sim.tick(TICK_SECONDS)
            for frame in frames:
                try:
                    await db.insert_frame(frame)
                except Exception:
                    log.exception("failed to persist frame for %s", frame["deviceId"])
                await manager.broadcast_frame(frame)
            for frame in frames:
                for event in evaluator.process(frame):
                    await _emit_event(app, event)
        except asyncio.CancelledError:
            raise
        except Exception:
            # Never let one bad tick kill the stream for every client.
            log.exception("telemetry tick failed")


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.db = await Database.connect()
    task = asyncio.create_task(_telemetry_loop(app))
    try:
        yield
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        await app.state.db.close()


app = FastAPI(title="Energy Integration Layer", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> dict:
    return {"status": "ok"}


@app.get("/api/devices")
async def get_devices() -> list[dict]:
    return await app.state.db.list_devices()


@app.get("/api/telemetry/recent")
async def get_recent() -> dict[str, list[float]]:
    return await app.state.db.recent_metrics()


@app.get("/api/devices/{device_id}/history")
async def get_history(device_id: str, limit: int = 60) -> list[dict]:
    return await app.state.db.device_history(device_id, min(max(limit, 1), 500))


@app.get("/api/events")
async def get_events(limit: int = 50) -> list[dict]:
    return await app.state.db.recent_events(min(max(limit, 1), 200))


@app.post("/api/controls/fault/{device_id}")
async def toggle_fault(device_id: str) -> dict:
    faulted = sim.toggle_fault(device_id)
    await _emit_event(app, fault_event(device_id, faulted))
    return {"deviceId": device_id, "faulted": faulted}


@app.post("/api/controls/command")
async def send_command(body: CommandBody) -> dict:
    sim.set_control(body.command, body.value)
    await _emit_event(app, command_event(body.deviceId, body.command, body.value))
    return {"ok": True}


@app.websocket("/ws")
async def ws_stream(ws: WebSocket) -> None:
    roster = await app.state.db.list_devices()
    await manager.connect(ws, roster, _control_snapshot())
    try:
        # We only push; block on receive purely to detect disconnect.
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(ws)
    except Exception:
        manager.disconnect(ws)
