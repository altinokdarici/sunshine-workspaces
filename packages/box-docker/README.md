# @workspaces/box-docker

A `BoxRuntime` backed by the local Docker Engine. `createDockerRuntime({ socketPath })` talks to the Engine API over the unix socket with `node:http`. A box runs the image's own command (stdin is kept open so shell-only images stay up), gets `BoxSpec.env` as its environment and `host.docker.internal` mapped to the host gateway (unless `network` is `host`). It is labelled `workspaces.managed=true`, `workspaces.namespace` and `workspaces.key`; the image is pulled if missing.

Hibernate stops the container, commits it to `workspaces-snapshot/<container>:<n>` (labelled `workspaces.managed=true` and `workspaces.snapshot=true`), removes the container and the previous snapshot, and returns the image as the new ref. Resume runs a new container from that image with the same env, labels, network and extra hosts and returns its id. Destroy accepts a container or snapshot ref and removes the container plus every snapshot image of that workspace.

Exports `DockerBoxSettings`, the zod schema for `{ "type": "docker", "image": string, "socketPath"?: string, "network"?: string }` used in namespace config.

Integration tests run only with `WORKSPACES_DOCKER_TESTS=1`.

## Boundaries

Only ever touches containers and snapshot images labelled `workspaces.managed=true`; the label is verified before any remove. Never lists or acts on other Docker resources. No dockerode or Docker CLI. No reading config or env; options are passed in.
