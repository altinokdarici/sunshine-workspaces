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
- It only validates tokens issued by an external identity provider (standard
  OIDC / JWT).
- Enterprise deployments (e.g. Microsoft / Entra ID) get MFA, Conditional
  Access, sign-in logs and revocation from the IdP for free, and the design
  passes security review without custom crypto or credential storage.

## Modes

Picked in config; only `crates/server` main reads it.

1. **`oidc`**
   - Config: a list of trusted issuers (issuer URL, audience, optional
     tenant).
   - API: `Authorization: Bearer <jwt>`; verify the signature via the
     issuer's JWKS (cached), then `iss`, `aud`, `exp`.
   - Web UI: standard OIDC authorization-code + PKCE login, then an
     HTTP-only, secure session cookie.
   - The same issuers cover humans (Entra user tokens) and machines (managed
     identities, workload identity federation, GitHub Actions OIDC).
2. **`trusted-header`**
   - A platform proxy does sign-in and forwards the principal: ACA Easy Auth
     (`X-MS-CLIENT-PRINCIPAL`) or oauth2-proxy behind Caddy.
   - The server trusts the header as-is. Only enable it when the server is
     unreachable except through the proxy.
3. **`none`**
   - Today's behaviour, for local dev only. Logs a loud warning at startup.

Optional **API keys** for scripts and self-hosting: stored hashed, scoped to
one namespace, off by default. The Microsoft deployment uses Entra only.

## Authorization

- The namespace is the isolation boundary.
- Each namespace has `access` allow rules matching token claims: `issuer`
  plus e.g. `oid`, `email`, `groups`, `tid`, `repository_owner`. A rule
  matches when all its fields match; a caller is allowed if any rule matches.
- Deny by default when auth is enabled: no rules means no access.
- Listing endpoints return only namespaces the caller can access.
- The resolved principal goes into `ctx`; core checks access, transports
  don't.

```json
{
  "namespaces": {
    "team-a": {
      "access": [
        { "issuer": "https://login.microsoftonline.com/<tid>/v2.0", "groups": "<group-id>" },
        { "issuer": "https://token.actions.githubusercontent.com", "repository_owner": "contoso" }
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

1. `trusted-header` mode + namespace `access` rules.
2. `oidc` bearer tokens for the API.
3. Web UI OIDC login (code + PKCE, session cookie).
4. API keys.

## Non-goals

- User management, sign-up or invitations.
- Password login.
- Our own token issuer for humans.
