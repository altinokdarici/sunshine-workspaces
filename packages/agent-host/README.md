# @workspaces/agent-host

Process that runs inside each box. Receives messages from the Workspaces Service, drives the agent and streams its output back.

## Boundaries

Knows nothing about the source system (GitHub, ADO, MCP) or how boxes are provisioned.
