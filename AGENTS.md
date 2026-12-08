# AGENTS.md

## Product

Workspaces runs AI coding agents in isolated, long-lived sandboxes ("boxes").
A source system (GitHub, ADO, an MCP client, …) creates a **workspace** under a
**namespace** (declared in the server's config file with its box settings), sends it **messages** (prompts plus event payloads), and reads
the agent's output back. The Workspaces Service owns workspace state and box
lifecycle (create, hibernate, resume, expire). The Agent Host runs inside each
box and drives the agent. A web UI shows workspaces and their activity.

## Layout

- `apps/server` — HTTP layer (Hono) around `@workspaces/core`. No business logic here.
- `apps/web` — web UI.
- `packages/core` — all service logic. Transport-agnostic.
- `packages/contract` — wire schemas shared by server, web and clients.
- `packages/box` — `BoxRuntime` interface (create/exec/destroy), `BoxSettings`, and the in-memory `fake` box type used by core. No I/O.
- `packages/box-docker` — `docker` box type: `BoxRuntime` on the local Docker Engine plus its settings schema. New box types are new packages.
- `packages/box-aca` — `aca-sandbox` box type: `BoxRuntime` on Azure Container Apps sandboxes (memory snapshots) plus its settings schema.
- `packages/store` — key-value `Backend` interface (get/batch/list with etags), an in-memory backend and a shared contract test suite. No I/O.
- `packages/store-sqlite` — `Backend` on SQLite (`node:sqlite`); the server's default.
- `packages/telemetry` — optional OpenTelemetry export (OTLP) of requests, messages, box operations and metrics; off without `OTEL_EXPORTER_OTLP_ENDPOINT`.
- `packages/agent-host` — runs inside each box.
- `docs/design/*` — design docs. Source of truth; read before changing behavior.

## Package READMEs

Every package has a `README.md` covering what it is, and its boundaries (what it must not do). Read it before changing the package; update it when any of these change. New packages must add one.

## Building features

Build vertically: one feature at a time, end to end through every layer it
needs (contract, core, server, web), with the simplest implementation of each.
Every slice must work and be demoable on its own. Don't build a layer ahead of
a feature that uses it.

## Working with subagents

The main session is for talking with the user. Keep it free so the user can
keep communicating while work runs.

- Delegate all work to subagents: exploration, implementation, validation,
  tests, rebases, and PRs.
- Run subagents in the background. Don't wait on them unless the user is
  waiting for the result.
- Give each subagent full context: the goal, the relevant files, the
  conventions in this file, and when to stop.
- The main session only plans, delegates, answers, and reports results.

## Conventions

- TypeScript, ESM, Node 24.
- Factory functions and plain objects. No classes.
- Core functions take `ctx` and return a `Result` with typed errors. Transports map errors to HTTP (problem+json).
- Only `apps/server/src/main.ts` reads config (env and `workspaces.config.json`) and wires dependencies.

## Dependencies

- `typescript` is a dev dependency of every package, from the catalog.
- A dependency used by more than one package goes in the pnpm catalog (`catalog:`). A dependency used by one package is pinned in that package.

## Commands

- `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm knip`.
- `pnpm knip` must report nothing (strict: unused files, deps, exports, types). Fix findings instead of ignoring them. A new package or app works with knip automatically if its package.json declares its entry points (`exports`, `main`, `bin` or scripts).
