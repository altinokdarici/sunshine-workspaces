# Default box image: Copilot CLI, git, GitHub CLI (`gh`) plus the Workspaces agent host.
# Build with `pnpm image:build` (the context is packages/agent-host/dist).
FROM node:24-slim

ARG GH_VERSION=2.106.1

# git, plus GitHub CLI from GitHub's official apt repo, pinned.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates curl \
  && mkdir -p -m 755 /etc/apt/keyrings \
  && curl -fsSL -o /etc/apt/keyrings/githubcli-archive-keyring.gpg https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends "gh=$GH_VERSION" \
  && apt-get purge -y --auto-remove curl \
  && rm -rf /var/lib/apt/lists/*

RUN npm i -g @github/copilot@1.0.122 && npm cache clean --force

ENV COPILOT_HOME=/work/.copilot \
  COPILOT_AUTO_UPDATE=false

WORKDIR /work
COPY agent-host.mjs /opt/workspaces/agent-host.mjs
CMD ["node", "/opt/workspaces/agent-host.mjs"]
