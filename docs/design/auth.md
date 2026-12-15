# Auth

How callers of the Workspaces API and web UI are authenticated and
authorized. Box-internal auth (per-box tokens, token exchange) is out of
scope and unchanged.

## Problem

- The public API and the web UI have no auth today: anyone who can reach the
  server can read and drive every namespace.

## Principle: no home-grown auth

- Workspaces stores no passwords, keeps no user store and issues no user
  tokens.
- It only validates identities from an external provider (GitHub, or any
  OIDC issuer such as Entra ID).
- Enterprise deployments get MFA, Conditional Access, sign-in logs and
  revocation from the IdP for free, with no custom crypto or credential
  storage to review.

Mode is picked in config; only `crates/server` main reads it. `none` is
today's behaviour, for local dev only, and logs a loud warning at startup.

## Users (web UI sign-in)

- **`github`** (self-hosted / home server). GitHub user login is OAuth, not
  OIDC:
  - Authorization-code flow with a GitHub OAuth App (or GitHub App) client
    ID + secret; the secret comes from env.
  - Exchange the code for a token, call `GET /user` (and org membership,
    with `read:org`, only when rules need it), then set an HTTP-only,
    secure session cookie.
  - The GitHub token is dropped once identity is resolved; it is not stored.
  - No-code alternative: oauth2-proxy (GitHub provider) + `trusted-header`.
- **`oidc`** (enterprise, e.g. Entra): authorization-code + PKCE against a
  trusted issuer, then the same session cookie.
- **`trusted-header`**: a platform proxy does sign-in and forwards the
  principal (ACA Easy Auth `X-MS-CLIENT-PRINCIPAL`, or oauth2-proxy behind
  Caddy). Only enable it when the server is unreachable except through the
  proxy.

```json
"auth": { "type": "github", "clientId": "...", "clientSecret": { "env": "WORKSPACES_GITHUB_SECRET" } }
```

## Programs (API callers)

- **OIDC bearer tokens**: `Authorization: Bearer <jwt>` from a list of
  trusted issuers (issuer URL, audience, optional tenant). Verify the
  signature via the issuer's JWKS (cached), then `iss`, `aud`, `exp`.
  Covers managed identities, workload identity federation and GitHub
  Actions OIDC.
- **API keys** (optional) for scripts and self-hosting: stored hashed,
  scoped to one namespace, off by default. The Microsoft deployment uses
  Entra only.

## Authorization

- The namespace is the isolation boundary.
- Each namespace has `access` allow rules matching identity claims: `issuer`
  plus e.g. `oid`, `email`, `groups`, `tid`, `repository_owner_id`, `ref`,
  or `github_user` / `github_org` for `github` sign-in. A rule matches when
  all its fields match; a caller is allowed if any rule matches.
- Deny by default when auth is enabled: no rules means no access.
- Listing endpoints return only namespaces the caller can access.
- The resolved principal goes into `ctx`; core checks access, transports
  don't.
- Actions rules use `repository_owner_id` (numeric, survives renames and
  can't be taken over by a re-registered name) and narrow with `ref`.

```json
{
  "namespaces": {
    "team-a": {
      "access": [
        { "github_user": "altinokdarici" },
        { "github_org": "contoso" },
        { "issuer": "https://login.microsoftonline.com/<tid>/v2.0", "groups": "<group-id>" },
        { "issuer": "https://token.actions.githubusercontent.com", "repository_owner_id": "123456", "ref": "refs/heads/main" }
      ]
    }
  }
}
```

## Errors

- `401` unauthenticated (missing, invalid or expired credential).
- `403` authenticated but not allowed on the namespace.
- Both as `application/problem+json`.

## Slices

1. Web UI sign-in with `github` mode + namespace `access` rules (home server).
2. `trusted-header` mode.
3. `oidc` bearer tokens for the API.
4. Web UI `oidc` login (code + PKCE).
5. API keys.

## Non-goals

- User management, sign-up or invitations.
- Password login.
- Our own token issuer for humans.
