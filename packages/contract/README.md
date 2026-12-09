# @workspaces/contract

Wire schemas (zod) and types for the public API, used by the web UI and TypeScript clients. The service is Rust (`crates/server`); its request validation (`crates/server/src/zod.rs`) reproduces these schemas and zod's error output, so the API stays byte-compatible. Change both together.

## Boundaries

Schemas and types only. No logic, no I/O.
