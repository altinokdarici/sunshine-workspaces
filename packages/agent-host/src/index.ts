import { createAgentHost } from "./host.js";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) {
    console.error(`agent-host: ${name} is not set`);
    process.exit(1);
  }
  return value;
};

const controller = new AbortController();
for (const signal of [
  "SIGTERM",
  "SIGINT",
] as const) {
  process.on(signal, () => controller.abort());
}

const host = createAgentHost({
  url: required("WORKSPACES_URL"),
  token: required("WORKSPACES_TOKEN"),
  workspace: required("WORKSPACES_WORKSPACE"),
  agentCmd: process.env.WORKSPACES_AGENT_CMD,
  copilotHome: process.env.COPILOT_HOME ?? `${process.env.HOME ?? "/root"}/.copilot`,
  workDir: process.cwd(),
  signal: controller.signal,
});

console.log(`agent-host: serving ${process.env.WORKSPACES_WORKSPACE}`);
await host.run();
