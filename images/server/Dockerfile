# Workspaces Service image: just the static musl `workspaces-server` (web UI embedded).
# Build with `pnpm server:image`. FROM scratch is enough: TLS uses rustls with bundled
# webpki roots (no system CA certs), timestamps are UTC (no tzdata), no shell is needed.
FROM scratch

COPY --chmod=755 workspaces-server /workspaces-server

ENV WORKSPACES_HOST=0.0.0.0 \
  WORKSPACES_PORT=8080 \
  WORKSPACES_DB_PATH=/data/workspaces.db

WORKDIR /data
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["/workspaces-server"]
