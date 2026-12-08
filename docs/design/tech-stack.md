# Tech stack

TypeScript on Node everywhere, so one language and one set of types covers
every component.

| Part | Choice |
|---|---|
| Runtime | Node 24 LTS |
| Workspaces Service | Hono on Node with zod schemas (OpenAPI generation from them is planned) |
| Shared types | One package used by the service, Web UI, Agent Host, MCP wrapper and SDK |
| Store | Behind a key-value interface: SQLite (built-in `node:sqlite`) implemented; hosted backends such as Postgres or Cosmos DB are future work |
| Inbox (planned) | In the store (low message volume, no separate broker) |
| Box providers | One package per box type behind `BoxRuntime`, picked per namespace in config: Docker and ACA sandboxes (`box-aca`) implemented; Azure VMs planned |
| Agent Host (planned) | Copilot CLI extension |
| Web UI | React + Rsbuild, served by the service |
| Local run | `pnpm build && node apps/server/dist/main.js`; planned: `npx workspaces dev` and an optional single executable via Node's single executable applications |
| Repo | pnpm workspace |
