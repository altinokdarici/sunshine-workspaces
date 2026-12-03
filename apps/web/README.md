# @workspaces/web

Web UI for browsing namespaces and workspaces. Vanilla TypeScript with a tiny `h()` DOM helper, bundled by esbuild into one ES module, plus one CSS file with design tokens. No framework.

The server serves the built assets (`dist/public`) at `/`; client routes (`/`, `/w/:key`) fall back to `index.html`.

- `pnpm --filter @workspaces/web build` — bundle into `dist/public`.
- `pnpm --filter @workspaces/web dev` — rebuild on change; run the server alongside (`WORKSPACES_BOX=fake pnpm --filter @workspaces/server start`).

Pages: workspace list (search, state filter, create, polling) and workspace detail (edit ttl/labels, delete). Namespace via `?ns=`.

## Boundaries

Talks only to the `/v1` HTTP API; never imports core. Uses `@workspaces/contract` for types only.
