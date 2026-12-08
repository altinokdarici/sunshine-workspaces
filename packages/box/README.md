# @workspaces/box

The box runtime interface: `BoxRuntime` (`create`, `hibernate`, `resume`, `destroy`; `hibernate` and `resume` each return a new `BoxRef`, and `destroy` accepts either kind of ref and also removes snapshots), `BoxSpec` (namespace, key, image, optional `env`) and `BoxRef`. Core creates a box for each workspace and destroys it on delete through this interface, without knowing which runtime backs it. Also defines `BoxSettings` (a box's config: `type`, `image` and type-specific settings) and ships the `fake` box type: `createFakeRuntime()`, an in-memory runtime used by core by default and in tests (it also exposes test-only `boxes`, `snapshots` and `files(ref)` for inspecting state), and its `FakeBoxSettings` zod schema.

Each box type lives in its own package that exports a runtime factory and a zod schema for its settings with a literal `type` (e.g. `@workspaces/box-docker`). The server composes these schemas to validate namespace config.

## Boundaries

Types, the fake and its settings schema only. No I/O, no runtime-specific code (Docker, cloud sandboxes, …), no dependency on other workspace packages.
