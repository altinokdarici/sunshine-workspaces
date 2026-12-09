# images/default

The default box image: `node:24-slim`, git, a pinned GitHub CLI (`gh`, from the official cli.github.com apt repo; bump `GH_VERSION`), a pinned Copilot CLI and the static (musl) Rust agent host `/opt/workspaces/agent-host` as `CMD`. Build it with `pnpm image:build` (tag `workspaces/default:dev`).

TLS: `ca-certificates` is installed, and `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS` (plus `NODE_USE_SYSTEM_CA`) and `REQUESTS_CA_BUNDLE` point at `/etc/ssl/certs/ca-certificates.crt`, so Copilot CLI (Node), OpenSSL and Python tools trust a TLS-inspecting egress proxy (ACA sandboxes) whose CA is in the system store. Adding `az` or other Python tools: they use certifi's bundle unless `REQUESTS_CA_BUNDLE` is honored, so keep it set (or symlink certifi's `cacert.pem` to the system bundle).
