# @workspaces/box-docker

A `BoxRuntime` backed by the local Docker Engine. `createDockerRuntime({ socketPath })` talks to the Engine API over the unix socket with `node:http`. Boxes are `sleep infinity` containers; hibernate commits the container to `workspaces-snap/<ns>-<key>` and removes it, resume starts a container from that image.

Integration tests run only with `WORKSPACES_DOCKER_TESTS=1`.

## Boundaries

Only ever touches containers and images labelled `workspaces.managed=true`; the label is verified before any remove. Never lists or acts on other Docker resources. No dockerode or Docker CLI. No reading config or env; options are passed in.
