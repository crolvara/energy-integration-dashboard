"""PostgreSQL data layer (asyncpg).

Two tables:
  * `devices`    — the static roster (the integration layer's device registry).
  * `telemetry`  — an append-only time series of readings. `metric` stores the
                   primary value so the "recent history" query for sparklines is
                   a single indexed scan; `readings` keeps the full frame as
                   JSONB for everything else.

Schema creation is idempotent and runs on startup, so a fresh Postgres volume
bootstraps itself with no migration step to remember during a demo.
"""

from __future__ import annotations

import json
import os

import asyncpg

from .fleet import DEVICES, primary_metric

DATABASE_URL = os.environ.get(
    "DATABASE_URL", "postgresql://energy:energy@localhost:5432/energy"
)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS devices (
    id   text PRIMARY KEY,
    kind text NOT NULL,
    name text NOT NULL,
    site text NOT NULL
);

CREATE TABLE IF NOT EXISTS telemetry (
    id        bigserial PRIMARY KEY,
    device_id text        NOT NULL REFERENCES devices(id),
    ts        timestamptz NOT NULL DEFAULT now(),
    status    text        NOT NULL,
    metric    double precision NOT NULL,
    readings  jsonb       NOT NULL
);

CREATE INDEX IF NOT EXISTS telemetry_device_ts_idx
    ON telemetry (device_id, ts DESC);

CREATE TABLE IF NOT EXISTS events (
    id        bigserial PRIMARY KEY,
    ts        timestamptz NOT NULL DEFAULT now(),
    device_id text        NOT NULL,
    severity  text        NOT NULL,
    code      text        NOT NULL,
    message   text        NOT NULL
);

CREATE INDEX IF NOT EXISTS events_ts_idx ON events (ts DESC);
"""


class Database:
    """Thin async data-access wrapper around an asyncpg pool."""

    def __init__(self, pool: asyncpg.Pool) -> None:
        self._pool = pool

    @classmethod
    async def connect(cls) -> "Database":
        pool = await asyncpg.create_pool(DATABASE_URL, min_size=1, max_size=5)
        db = cls(pool)
        await db._init_schema()
        return db

    async def close(self) -> None:
        await self._pool.close()

    async def _init_schema(self) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(_SCHEMA)
            # Seed the device registry (idempotent).
            await conn.executemany(
                """
                INSERT INTO devices (id, kind, name, site)
                VALUES ($1, $2, $3, $4)
                ON CONFLICT (id) DO NOTHING
                """,
                [(d["id"], d["kind"], d["name"], d["site"]) for d in DEVICES],
            )

    async def list_devices(self) -> list[dict]:
        rows = await self._pool.fetch(
            "SELECT id, kind, name, site FROM devices ORDER BY id"
        )
        return [dict(r) for r in rows]

    async def insert_frame(self, frame: dict) -> None:
        await self._pool.execute(
            """
            INSERT INTO telemetry (device_id, status, metric, readings)
            VALUES ($1, $2, $3, $4)
            """,
            frame["deviceId"],
            frame["status"],
            primary_metric(frame),
            json.dumps(frame),
        )

    async def recent_metrics(self, window_seconds: int = 120) -> dict[str, list[float]]:
        """Primary-metric series per device over the last N seconds (ascending)."""
        rows = await self._pool.fetch(
            """
            SELECT device_id, metric
            FROM telemetry
            WHERE ts > now() - make_interval(secs => $1)
            ORDER BY ts ASC
            """,
            window_seconds,
        )
        out: dict[str, list[float]] = {}
        for r in rows:
            out.setdefault(r["device_id"], []).append(float(r["metric"]))
        return out

    async def insert_event(self, event: dict) -> int | None:
        """Insert an event and return its row id (the stable wire identity)."""
        return await self._pool.fetchval(
            """
            INSERT INTO events (device_id, severity, code, message)
            VALUES ($1, $2, $3, $4)
            RETURNING id
            """,
            event["deviceId"],
            event["severity"],
            event["code"],
            event["message"],
        )

    async def recent_events(self, limit: int = 50) -> list[dict]:
        """Most recent events, newest first, in the wire shape."""
        rows = await self._pool.fetch(
            """
            SELECT id, ts, device_id, severity, code, message
            FROM events
            ORDER BY ts DESC
            LIMIT $1
            """,
            limit,
        )
        return [
            {
                "id": f"db-{r['id']}",
                "ts": int(r["ts"].timestamp() * 1000),
                "deviceId": r["device_id"],
                "severity": r["severity"],
                "code": r["code"],
                "message": r["message"],
            }
            for r in rows
        ]

    async def device_history(self, device_id: str, limit: int = 60) -> list[dict]:
        """Most recent telemetry frames for one device, newest first."""
        rows = await self._pool.fetch(
            """
            SELECT ts, status, metric, readings
            FROM telemetry
            WHERE device_id = $1
            ORDER BY ts DESC
            LIMIT $2
            """,
            device_id,
            limit,
        )
        return [
            {
                "ts": r["ts"].isoformat(),
                "status": r["status"],
                "metric": float(r["metric"]),
                "readings": json.loads(r["readings"]),
            }
            for r in rows
        ]
