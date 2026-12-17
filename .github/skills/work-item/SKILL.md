---
name: work-item
description: Handles events delivered to a workspace for its work item (issues, comments, reviews, CI results, PR lifecycle). Use when a message starts with "GitHub event:" or otherwise reports activity on the work item this workspace owns.
---

# Work item

This workspace owns exactly one work item. Each message is one event for it.
GitHub messages look like:

```
GitHub event: <event>.<action>
Repository: <owner>/<repo>
...

<payload JSON>
```

## Shared rules

- One workspace = one work item. Stay on it; don't start unrelated work.
- Always work on and push `$WORKSPACE_BRANCH`. For extra PRs use
  `$WORKSPACE_BRANCH/<suffix>`. Open PRs from that head branch so later
  events route back here.
- Keep PRs small and focused.
- Reply where the event came from: issue comment for issues, the review
  thread for review comments.
- Don't act on events caused by your own bot (check `sender`).
- If an event needs nothing, do nothing. Don't post "ack" comments.

## GitHub

| Event | What to do |
| --- | --- |
| `issues.opened`, `issues.labeled`, mention | Read the issue, implement it, open a PR with `Fixes #<n>`. |
| `issue_comment.created` | Answer the question or adjust the work; push and reply. |
| `pull_request.opened` | Nothing (it's your PR) unless a review is requested. |
| `pull_request.synchronize` | Nothing unless asked. |
| `pull_request_review.submitted`, `pull_request_review_comment.created` | Address each comment, push, reply in the thread, resolve threads you fixed. |
| `workflow_run.completed` (failure) | Inspect failing logs (`gh run view <id> --log-failed`), fix, push. |
| `pull_request.closed`, `issues.closed` | Stop; nothing to do. |

Use `gh` for reading issues, PRs, reviews and runs, and for replying.

## Other sources

Jira and MCP sections will be added later. Apply the shared rules meanwhile.
