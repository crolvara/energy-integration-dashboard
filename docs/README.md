# Documentation

Detailed documentation for the **Energy Integration Dashboard** — a full-stack,
real-time monitoring & orchestration project modelling the integration/automation
layer between field energy devices and their operators.

For a quick start and feature tour, see the [root README](../README.md).
This folder goes deeper: how each layer works, the exact wire contract, and the
design patterns the codebase is built on.

## Contents

| Document | What it covers |
| --- | --- |
| [architecture.md](architecture.md) | System overview, repo layout, data flow, run modes |
| [wire-protocol.md](wire-protocol.md) | The WebSocket + REST contract shared by mock and backend |
| [frontend.md](frontend.md) | React app structure: transports, hooks, components, CSS, a11y |
| [backend.md](backend.md) | FastAPI service: telemetry loop, WebSocket fan-out, PostgreSQL schema |
| [simulator.md](simulator.md) | The physics model, orchestration rule, event rules, demo controls |
| [patterns.md](patterns.md) | Catalog of the design patterns used, with rationale and trade-offs |
| [production-architecture.md](production-architecture.md) | What this design looks like at 10,000 households: topology, sizing, storage, fan-out, security, UX |

## Reading order

- **New to the project?** `architecture.md` → `wire-protocol.md`, then whichever
  side you're touching.
- **Changing simulator or event logic?** `simulator.md` first — note the
  **dual-port rule** (every behavioural change lands in both the TypeScript and
  the Python twin).
- **Reviewing design decisions?** `patterns.md` collects them in one place,
  each with the *why* and the *what-would-change-in-production*.
- **Asking "how does this scale?"** `production-architecture.md` answers it
  with numbers: the workload model, what survives from the demo, and what gets
  replaced.
