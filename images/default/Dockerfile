# Default box image: Copilot CLI plus the Workspaces agent host.
# Build with `pnpm image:build` (the context is packages/agent-host/dist).
FROM node:24-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN npm i -g @github/copilot@1.0.122 && npm cache clean --force

ENV COPILOT_HOME=/work/.copilot \
  COPILOT_AUTO_UPDATE=false

WORKDIR /work
COPY agent-host.mjs /opt/workspaces/agent-host.mjs
CMD ["node", "/opt/workspaces/agent-host.mjs"]
