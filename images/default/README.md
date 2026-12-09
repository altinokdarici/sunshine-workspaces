# images/default

The default box image: `node:24-slim`, git, a pinned GitHub CLI (`gh`, from the official cli.github.com apt repo; bump `GH_VERSION`), a pinned Copilot CLI and the static (musl) Rust agent host `/opt/workspaces/agent-host` as `CMD`. Build it with `pnpm image:build` (tag `workspaces/default:dev`).
