# Workspaces Architecture

## High Level Components

The system has four core components with strict boundaries, plus a Web UI and
Azure Monitor for visibility. Integrations talk only to Workspaces. Workspaces composes the Box Service (compute) and the AI Service
(agent). Neither of those two knows about the other or about the source (GitHub, ADO, MCP).

![High level components](img/high-level-components.svg)

### 1. Integrations (GitHub, ADO, MCP, …)

Adapters between a source system and Workspaces. One per source.

- Receive source events (webhooks, Actions, pipelines) and authenticate them.
- Map an event to a **workspace key** (e.g. `gh:<repoId>:pr:42`) and a
  **message** (prompt + event payload).
- Subscribe to the workspace's output and post results back (PR comment, work
  item update).
- Decide workspace lifetime from source signals (e.g. delete when the PR
  closes).

**MCP** is just another source: an MCP server exposes Workspaces as tools
(e.g. `create_workspace`, `send_message`, `get_output`) so any MCP client or
agent can drive a workspace. It maps tool calls to the same API; the workspace
key comes from the client (e.g. `mcp:<client>:<name>`).

Integrations are stateless and contain no box or agent logic.

### 2. Workspaces Service

The public API and the only component callers see. A **workspace** is a
durable AI conversation bound to a box: `workspace = box + AI session`.

- API: create/configure, post message, read state, stream output, delete.
- Owns the **per-workspace inbox** (ordered, durable, deduplicated) and the
  workspace record. Storage: Azure Table (records and messages), Blob (message
  payloads) and Queue (wake-up doorbell).
- Orchestrates each workspace: wake the box through the Box Service, deliver
  messages to the AI Service, collect output, and hibernate when idle and the
  inbox is drained.
- Authenticates callers and scopes workspaces to a tenant.

It does not know how compute works or how the agent runs.

### 3. Box Service

Compute abstraction. Gives Workspaces a durable box without exposing the
backend.

- Create, rehydrate (restore from snapshot), hibernate (snapshot and stop) and
  delete boxes.
- Enforce max TTL and idle retirement; garbage-collect orphans.
- Guarantee a single writer per box with leases and epochs.
- Hide providers: ACA Sandbox (memory and disk snapshots), VM (disk only),
  local/fake for development. Advertise each provider's capabilities.

It knows nothing about messages, agents or callers' domains.

### 4. AI Service (in the box)

A daemon baked into the box image. Runs the agent inside the box.

- Pull messages from Workspaces, feed them to the agent session, and ack them.
- Run the agent (Copilot CLI today) with the same session across turns so
  context persists.
- Scrub credentials before a snapshot (`prepareSnapshot`).
- Stream transcript and answers back to Workspaces.
- Export Copilot CLI OpenTelemetry (traces, metrics, token usage) to Azure
  Monitor.

It owns nothing durable outside the box; its state survives through the box's
snapshot.

### 5. Web UI

A read-mostly client of the Workspaces API for operators and users.

- List workspaces and their boxes (state, provider, age, inbox depth).
- Show a workspace's live and past AI transcript (from the Workspaces events
  stream).
- Show telemetry and consumption (tokens, premium requests, turn durations,
  box time) by querying Azure Monitor.

It holds no state of its own and uses the same API and auth as other callers.

### 6. Telemetry (Azure Monitor)

Copilot CLI emits OpenTelemetry. The AI Service exports it, tagged with the
workspace key and box ID, to Azure Monitor (Application Insights and Log
Analytics). Services emit their own logs and metrics there too. Dashboards,
alerts and the Web UI's consumption views read from it.

### Responsibility summary

| Concern | Integrations | Workspaces | Box Service | AI Service | Web UI |
| --- | --- | --- | --- | --- | --- |
| Source events and auth | ✅ | | | | |
| Workspace key and lifetime | decides | stores | | | |
| Inbox and ordering | | ✅ | | pulls, acks | |
| Wake and hibernate decision | | ✅ | executes | | |
| Compute, snapshots, TTL | | | ✅ | | |
| Running the agent | | | | ✅ | |
| Transcript | consumes | stores, streams | | emits | shows |
| Telemetry and consumption | | emits | emits | exports OTel | shows (via Azure Monitor) |
