# @workspaces/agent-host

Runs inside each box (the default image's `CMD`). It long-polls the Workspaces Service internal API for the next message, runs the agent in `/work` and posts the result. Built to one file, `dist/agent-host.mjs`, with esbuild. Its only runtime dependencies are Node built-ins; it imports types from `@workspaces/contract`.

- Env: `WORKSPACES_URL`, `WORKSPACES_TOKEN`, `WORKSPACES_WORKSPACE` (`<ns>/<key>`), optional `COPILOT_HOME` and `WORKSPACES_AGENT_CMD`.
- Agent: `copilot -p <text> --allow-all --no-ask-user --no-auto-update --silent`. The first turn uses `--session-id <uuid derived from the workspace>` and later turns `--resume=<id>`. A marker file `$COPILOT_HOME/workspaces-session-started` records which. stdout becomes the answer; a non-zero exit becomes an error with the stderr tail.
- `WORKSPACES_AGENT_CMD` replaces Copilot with a shell snippet that gets the prompt as `$1` (e.g. `echo "answer: $1"`), for tests and dev.
- Network errors are retried with exponential backoff (up to 30 s).

## Boundaries

Knows nothing about the source system (GitHub, ADO, MCP) or how boxes are provisioned. Talks only to the internal API with its box token. No dependencies beyond Node built-ins.
