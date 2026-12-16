# GitHub integration

Lets a GitHub App drive one workspace per issue or PR: configured events
(opened, labeled, comments, reviews, pushes, CI results, …) become messages
to that workspace. The integration only triggers; the agent reports back
itself. It is the
first [Integration](architecture.md#1-integrations-github-ado-mcp-): stateless,
talks only to the public Workspaces API, no box or agent logic.

## Shape

- Any GitHub App the operator configures sends webhooks to the integration.
  Nothing is tied to a specific app: its id, key, webhook secret, events and
  filters are all config.
- The integration verifies them, maps each event to a workspace key and a
  message, and calls the Workspaces API.
- It never waits for, polls or reads turn results.

## Where it lives

A new `apps/github`: a small HTTP service with one public route,
`POST /webhook`, and a client for the Workspaces API. It holds no state; all
state is in Workspaces and GitHub.

Alternative: a `/github/webhook` route in the server. Rejected because:

- It puts source logic in the service, which the architecture forbids
  (Workspaces never knows the source).
- The webhook must be public while the API stays private. A separate process
  makes that boundary a network fact, not a routing rule in one binary.
- It can be deployed, restarted and scaled on its own.

## Exposure

Only the webhook path is public. The Workspaces API and web UI stay private.

Requirement: a public HTTPS URL that reaches `apps/github` `/webhook` and
nothing else. Recommended: a tunnel (no inbound port) or a reverse-proxy
route for that one path. The integration reaches the API over the private
network.

## Events

One event set, picked per repo in config. Every forwarded event does
create-if-not-exists on its workspace and posts a message; there is no
separate "start" vs "follow-up" type. Filters decide scope.

| Event | Actions | Maps to |
| --- | --- | --- |
| `issues` | `opened`, `reopened`, `labeled` | issue |
| `pull_request` | `opened`, `reopened`, `labeled`, `ready_for_review`, `synchronize` | PR |
| `issue_comment` | `created` | issue or PR |
| `pull_request_review` | `submitted` | PR |
| `pull_request_review_comment` | `created` | PR |
| `workflow_run` | `completed` | failures only; its PR, via `pull_requests[]` or head SHA lookup; none: ignored. Only if the run's `head_sha` equals the PR's current head (fetched); stale runs are dropped |
| `issues`, `pull_request` | `closed` | see below |

Anything not configured returns `204`. Assignment isn't an event: a normal
GitHub App can't be assigned to issues.

`closed` is the exception: it never creates and sends no message. It
terminates the workspace (`DELETE`): running and queued messages are
cancelled, the box is destroyed, the record is kept. Filters never block
`closed`: a skipped or fork issue/PR is terminated too.

## Filters

Applied to every event, all config:

- **Mention** (optional, comments and reviews only): body must contain the
  mention handle (default `@<app-slug>`).
- **Skip label**: an issue/PR with it is ignored (except `closed`).
- **No forks**, never configurable: for PRs, head repo must equal base repo
  (except `closed`). Fork PRs never run.
- **Write access** for comment and review events: the sender needs `write`
  or higher, not `triage` (`GET /repos/{o}/{r}/collaborators/{user}/permission`). Anyone
  can comment on a public repo; only collaborators may run the agent. Other
  bots are treated like anyone else.

Scope comes from which events a repo enables, plus these filters. Enabling
an event means every matching issue/PR in that repo gets a workspace: turn
on `pull_request.opened` and every PR gets a box; turn on CI events and every
CI run posts a message. Enable only what the agent should act on; use the
mention requirement and skip label to narrow further.

## Merge conflicts

GitHub sends no "PR became conflicted" event, so the integration derives
one. Enabled per repo with `conflicts: true`.

1. Trigger: `push` to a branch that is the base of open PRs (usually the
   default branch).
2. Ack the webhook `202` right away; the scan runs async on an in-process
   queue, never in the request.
3. List open PRs with that base (GraphQL, paginated) and read `mergeable`.
   GitHub computes it lazily, so while it is `UNKNOWN` retry with backoff
   (~5 quick tries), then schedule delayed rechecks (~1 min, ~5 min); skip
   only after those. Optional: only PRs touching
   files changed in the push.
4. For each PR that is `CONFLICTING` and passes the filters (skip label, no
   forks), re-fetch the PR's head; if it moved since the scan read it, drop
   (the next push or scan sees the new head). Otherwise send a synthetic event to `gh:<repoId>:pr:<n>`, creating the
   workspace if missing:

```ts
{
  text: "<base> moved (<before>..<after>) and <owner>/<repo>#<n> now conflicts. Re-check with gh; if it still conflicts, rebase or merge the base and push.",
  payload: { event: "conflict", pr: number, push: { ref; before; after } },
  idempotencyKey: "conflict:<pr>:<baseSha>:<headSha>"
}
```

The key names the conflict state, not the delivery, so redeliveries,
repeated fan-out and scans after a restart never send the same state twice.
A new base or head commit that still conflicts is a new state and gets a
new message; the agent re-checks and no-ops if it's handled. Cost: a PR
left conflicting gets a (cheap) message per base push. No state is kept in
the integration; Workspaces' dedupe holds it.

**Startup scan.** When the integration starts it runs the same scan across
every repo with `conflicts: true` (all open PRs, their `mergeable`). This
recovers any scan or delayed recheck lost to a restart, so the in-process
queue can stay in memory and the integration stays stateless.

**Periodic scan.** The same scan also runs on a timer (`conflictScanInterval`,
default ~15 min) as a safety net for missed webhooks, PRs still `UNKNOWN`
after the rechecks, and anything a restart dropped. The same
`idempotencyKey` scheme makes repeats no-ops.

## Verifying requests

1. Check `X-Hub-Signature-256` against HMAC-SHA256 of the raw body with the
   webhook secret, in constant time. Mismatch: `401`.
2. Drop events sent by the app itself (`sender.login ==
   "<app-slug>[bot]"`, slug from `GET /app` at startup), so its own comments
   and pushes never loop. Fixed exceptions, not configurable:
   - `pull_request.opened` and `pull_request.ready_for_review`: PRs the
     agent opens get a first review. It lands in the PR's workspace, not the
     one that opened it, so no loop.
   - Comments containing the hidden marker `<!-- workspaces:forward -->`:
     the agent hands work to another workspace on purpose (e.g. a deferred
     fix on a PR). The agent's conventions say never to add it to ordinary
     replies.

   Everything else from the app is dropped.
3. The repo must map to a namespace (below). Otherwise ignore.
4. Apply the filters.

Reply `202` quickly and do the work after; GitHub times out at 10s.

## Keys

One workspace per issue or PR, so follow-ups reuse it:

```
gh:<repoId>:issue:<number>
gh:<repoId>:pr:<number>
```

`repoId` is the numeric repository id, so renames and transfers keep the key.
A PR that closes an issue gets its own workspace; keys stay separate, and
the PR can reference the issue.

## Messages

On a forwarded event:

1. `POST /namespaces/{ns}/workspaces/{key}`; `409` means it exists, which is
   fine. If the workspace is `terminated`, the message `POST` also gets
   `409` and the event is dropped.
2. React 👀 on the comment, review or issue/PR that caused it (not for
   `synchronize` or CI).
3. `POST .../workspaces/{key}/messages`:

```ts
{
  text: string;            // the prompt, below
  payload: {               // the raw webhook event, trimmed
    event: string;         // X-GitHub-Event
    action: string;
    repository: { id; full_name };
    issue?: object; pull_request?: object; comment?: object; review?: object;
    sender: { login };
  };
  idempotencyKey: string;  // X-GitHub-Delivery
}
```

`text` is short and fixed per event type, e.g. "@user commented on
<owner>/<repo>#42: <body>." or "CI `<workflow>` failed on <sha> of
<owner>/<repo>#42." Every prompt ends with the same rule: act only on this
event, and re-check current state with `gh` first (the PR may have moved on).
The prompt also points to the reporting conventions below.

Events that arrive while a turn runs are queued as separate messages, in
order, in the workspace inbox. They are not coalesced; the rule above keeps
stale ones cheap.

GitHub redelivers on timeouts and manual retries; `X-GitHub-Delivery` as the
`idempotencyKey` makes those a no-op. `payload` and `idempotencyKey` are
planned in the Messages API and are part of this slice.

## Reporting back

The agent reports back itself with `gh` (it has the app token via
`github.app`). The conventions live in its prompt or instructions, which
the message references:

- Replies as normal comments.
- One sticky status comment per issue/PR, found by the hidden marker
  `<!-- workspaces:status -->` and edited in place: `⏳ Working` at turn
  start, then `✅ Done`, `🚧 Blocked` (something prevents merge and the agent
  can't fix it; last resort), `🙋 Needs a person` (decision escalated) or
  `❌ Failed`, with a matching label.

The integration's only output is 👀 on the triggering comment. Tradeoff: if a
turn crashes, nothing updates the status comment; the web UI still shows it.

## Namespaces

Integration config maps repos to namespaces:

```json
{
  "namespaces": [{ "namespace": "github", "installationId": 123, "repos": ["<owner>/<repo>"],
    "events": ["issue_comment.created", "issues.closed"],
    "conflicts": true,
    "filters": { "mention": true, "skipLabel": "<skip-label>" } }]
}
```

`repos` omitted means every repo of the installation. The namespace's own
config (`github.app` in the server, see
[configuration](../../site/content/configuration.md#github-app-tokens)) gives
boxes their per-message app token (`"copilot": false` for an app that
can't carry Copilot requests). `init` clones the repo.

## Lifecycle

- Any forwarded event creates the workspace if missing; later events on the
  same issue/PR post to it.
- Idle: Workspaces hibernates the box; the next message resumes it.
- `closed` (issue or PR, merged or not): terminate.
- After that, events on the key (e.g. `reopened`) get `409` and are dropped.
- The namespace TTL is the backstop for anything missed.

## Config and secrets

Read once at startup by `apps/github` main, secrets via env or file:

- `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`: to mint installation tokens for
  reactions, PR lookups and permission checks.
- `GITHUB_WEBHOOK_SECRET`: signature check.
- `WORKSPACES_URL` and a credential for the API (see [auth](auth.md); a
  workload or client-credentials token under `oidc`).
- Per repo: namespace, events and filters (a config file, like the
  server's).

At startup it calls `GET /app` with the app JWT to learn the slug, which
gives the bot login (`<app-slug>[bot]`) and the default mention handle.

The same app key lives in both the server (box tokens) and the integration
(its own calls); each reads it from its own secret.

## First slice

Smallest demoable path:

1. A collaborator comments `@<app-slug> …` on an issue in one repo
   (`issue_comment.created`, mention required).
2. Signature check, bot and write-access checks, 👀.
3. Workspace `gh:<repoId>:issue:<n>` created if missing; message sent with
   the comment and the issue title and body.
4. The agent replies and sets the status comment itself via `gh`.

Slice 2, merge conflicts: `push` scan, async queue, `mergeable` retry,
startup and periodic scans, synthetic event with `idempotencyKey` and `payload` (so those land in the
Messages API here). Demo: push to `main` that conflicts with an open PR; the
agent rebases and pushes, and the PR turns mergeable.

Then, one at a time: issue events, PR events and reviews, CI events, and
close.

## Open questions

None.
