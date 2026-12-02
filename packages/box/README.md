# @workspaces/box

The box runtime interface: `BoxRuntime`, `BoxSpec`, `BoxRef`, `ExecResult` and `Capabilities`. Core will drive box lifecycle (create, exec, hibernate, resume, destroy) through this interface without knowing which runtime backs it. Also ships `createFakeRuntime()`, an in-memory runtime for tests.

## Boundaries

Types and the fake only. No I/O, no runtime-specific code (Docker, cloud sandboxes, …), no dependency on other workspace packages.
