# @workspaces/box-docker

A `BoxRuntime` backed by the local Docker Engine. `createDockerRuntime({ socketPath })` talks to the Engine API over the unix socket with `node:http`. A box runs the image's own command (stdin is kept open so shell-only images stay up), gets `BoxSpec.env` as its environment and `host.docker.internal` mapped to the host gateway (unless `network` is `host`). It is labelled `workspaces.managed=true`, `workspaces.namespace` and `workspaces.key`; the image is pulled if missing.

Capabilities: `snapshot: "disk"`. Hibernate is `docker stop` (10 s grace); the stopped container keeps its filesystem and its id stays the ref. Resume is `docker start` on the same container, which reruns the image's command (the agent host) with the same env, labels and network. Destroy removes the container plus any `workspaces-snapshot/*` images of that workspace.

Legacy: before stop/start, hibernate committed boxes to `workspaces-snapshot/<container>:<n>` images (labelled `workspaces.managed=true` and `workspaces.snapshot=true`). Such a ref still resumes by running a new container from the image, and destroy accepts it and removes the images.

Exports `DockerBoxSettings`, the zod schema for `{ "type": "docker", "image": string, "socketPath"?: string, "network"?: string }` used in namespace config.

Integration tests run only with `WORKSPACES_DOCKER_TESTS=1`.

## Boundaries

Only ever touches containers and snapshot images labelled `workspaces.managed=true`; the label is verified before any remove. Never lists or acts on other Docker resources. No dockerode or Docker CLI. No reading config or env; options are passed in.
