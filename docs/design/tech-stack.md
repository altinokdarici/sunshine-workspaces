# Tech stack


TypeScript on Node everywhere, so one language and one set of types covers
every component.

| Part | Choice |
|---|---|
| Runtime | Node 24 LTS |
| Workspaces Service | Hono on Node, with zod schemas that also generate the OpenAPI spec |
| Shared types | One package used by the service, Web UI, Agent Host, MCP wrapper and SDK |
| Store | Behind an interface: SQLite locally (built-in `node:sqlite`), Cosmos DB or Postgres hosted |
| Inbox | In the store (low message volume, no separate broker) |
| Box providers | Behind an interface: Docker locally, Azure Container Apps sandboxes hosted |
| Agent Host | Copilot CLI extension |
| Web UI | React + Rsbuild, served by the service |
| Local run | `npx workspaces dev`; optional single executable via Node's single executable applications |
| Repo | pnpm workspace |
