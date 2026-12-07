# @workspaces/web

Web UI for browsing namespaces and workspaces. React + Rsbuild (see `docs/design/tech-stack.md`), one CSS file with design tokens, a tiny History API router. No router or CSS framework.

The server serves the built assets (`dist/public`) at `/`; client routes (`/`, `/w/:key`) fall back to `index.html`.

- `pnpm --filter @workspaces/web build` — bundle into `dist/public`.
- `pnpm --filter @workspaces/web dev` — Rsbuild dev server; proxies `/api` to `WORKSPACES_API` (default `http://127.0.0.1:8080`). Run the server alongside (`WORKSPACES_BOX=fake pnpm --filter @workspaces/server start`).

Pages: workspace list (search, state filter, create, polling) and workspace detail (edit ttl/labels, delete). Namespace via `?ns=`, picked from the namespaces declared in server config (read-only; no namespace create/edit UI).

## Structure

- `main.tsx` mounts the app; `app.tsx` picks the page for the current route.
- `api-client.ts` — typed `fetch` wrapper for `/api/v1`.
- `pages/` — route-level pages.
- `components/` — React components, one per file, kebab-case names.
- `hooks/` — custom hooks (`use-*.ts`).
- `lib/` — pure helpers and their tests (formatting, routing).
- `styles/` — the CSS file with design tokens.

## Boundaries

Talks only to the `/api/v1` HTTP API; never imports core. Uses `@workspaces/contract` for types only.
