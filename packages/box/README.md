# @workspaces/box

The box runtime interface: `BoxRuntime` (`create`, `exec`, `destroy`), `BoxSpec`, `BoxRef` and `ExecResult`. Core creates a box for each workspace and destroys it on delete through this interface, without knowing which runtime backs it. Also ships `createFakeRuntime()`, an in-memory runtime used by core by default and in tests.

## Boundaries

Types and the fake only. No I/O, no runtime-specific code (Docker, cloud sandboxes, …), no dependency on other workspace packages.
