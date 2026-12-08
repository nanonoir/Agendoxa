# ADR-0001 — CRM session security policy

- **Status:** Proposed
- **Date:** 2026-12-07
- **Level:** 3 (cross-cutting security policy)
- **Agreement:** The [cookie scope agreement in PR #139](https://github.com/nanonoir/Agendoxa/pull/139#issuecomment-7501696047) records the deliberate change to CON-02 and Nahuel's report that the team reviewed this ADR via WhatsApp and that he and Agus voted in favor. The comment is not the formal vote record: no vote date was supplied, and the status remains `Proposed` pending the evidence required by the governance conventions.
- **References:** [IAM-03 #82](https://github.com/nanonoir/Agendoxa/issues/82), [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81), [IAM-04 #83](https://github.com/nanonoir/Agendoxa/issues/83), [IAM-01 #30](https://github.com/nanonoir/Agendoxa/issues/30), [AUD-01 #87](https://github.com/nanonoir/Agendoxa/issues/87), [ACC-01 #102](https://github.com/nanonoir/Agendoxa/issues/102)

## Context

[API-DM-06](../api-contracts.md#api-dm-06-the-crm-uses-an-opaque-server-side-session-cookie) establishes opaque server-side sessions. [G-6](../../references/roadmap.md) establishes same-origin delivery. The proposed cookie scope `/api` does not send a cookie to a server-rendered `/crm/...` page, so it does not meet ACC-01's layout requirement. The existing role and tenant rules remain the authority for access to each business.

## Problem

The CRM needs low-friction access across tabs, devices and temporary disconnects while retaining immediate server-side revocation and stronger checks on sensitive writes. The policy must work with the pilot's single API instance and PostgreSQL, without introducing a second authentication service or exposing a person's memberships across businesses.

## Decision

- Use persistent opaque CRM sessions with an absolute lifetime of 30 days, no idle expiration or automatic extension, and no arbitrary device limit. Each successful login issues a new cryptographically random 256-bit identifier; store only its SHA-256 digest for lookup and never adopt an incoming identifier, preventing session fixation. PostgreSQL is the session authority. A temporary dependency failure denies access but does not revoke the session.
- Select exactly one cookie profile using shared configuration: `agendoxa_session` for HTTP development or `__Host-agendoxa_session` for HTTPS staging and production. Both use `HttpOnly`, `SameSite=Lax`, `Path=/` and no `Domain`; HTTPS also requires `Secure`. Keep same-origin transport and server-rendered layout authentication; Next forwards only the configured session cookie, and Nest remains authoritative. Require exact configured Origin for login and every CRM mutation authenticated by cookie; the latter also needs session-bound CSRF. Do not impose this policy on independent webhooks or server-to-server integrations.
- Keep public cacheable responses independent of the session: do not look it up, personalize the response or emit `Set-Cookie`. Use `no-store` for private responses and personalized rendering. Exclude passwords, session cookies, identifiers and CSRF tokens from logs, traces and errors.
- Revalidate the tenant membership and effective role on each request. Do not put a selected tenant or authorization grants in the session. Keep Admin-only operations non-delegable. Membership and role changes take effect on the next request without ending the entire session.
- Logout revokes only the current session. An authenticated user can also close all other sessions after inline reauthentication while keeping the current session and credentials unchanged, without a device list or individual selectors. Revoke all prior sessions when credentials change or a global user is disabled. A self-service password change replaces the current session with a fresh one atomically; operator reset and global disable issue no replacement. Do not create a separate reauthentication token. Immediate revocation means denial on the next protected request, not proactive updates in idle tabs.
- Protect login with progressive per-account cooldowns and supplementary trusted-proxy IP limits. Reauthentication has a separate per-user limit, shared across sensitive commands, and does not affect ordinary CRM access. The two policies share a bounded bcrypt workload. The MVP limiter is local to one API instance; counters may be lost on restart.
- Attempt to persist the login security incident on a best-effort basis. An infrastructure failure may lose the incident but must not affect the cooldown or public response. Persisted incidents remain deduplicated and tenant-filtered when shown to authorized Admins. No Redis, MFA or additional notification infrastructure in this increment.

## Alternatives

- **Short or sliding sessions:** reduce some exposure or refresh activity-based sessions, but add daily friction or renewal writes. The pilot accepts the longer absolute window with revocation and reauthentication.
- **Keep `Path=/api`:** narrows cookie scope but cannot support the server-rendered CRM layout with the same cookie. A second cookie adds another security lifecycle.
- **Self-contained JWTs for authentication:** signature and expiry alone cannot provide immediate revocation. Embedding grants would also make membership and role changes stale. A JWT backed by per-request state could enforce both controls, but would give up stateless validation. Opaque sessions use the PostgreSQL authority we already operate, without carrying grants in the credential.
- **Shared storage for rate limiting:** useful if one deployment runs multiple active API replicas, but unnecessary for the single-instance pilot. Local counters avoid another service and accept reset on restart. Revisit enforcement before scaling a deployment horizontally, independently of the session model.
- **Reusable proof of reauthentication:** can improve multi-step UX but adds a token lifecycle and replay controls. Verification inside each command is simpler and keeps authorization tied to that operation.

## Consequences

An exposed session cookie may remain usable until revocation or expiration; reauthentication limits sensitive actions but is not MFA. A wider cookie path requires careful forwarding, caching and log redaction. Session checks depend on PostgreSQL availability. Local counters permit restart resets and cannot support horizontal API scaling without revisiting enforcement. Per-account cooldowns can also temporarily deny a legitimate login without affecting already established sessions.

## Validation and transition

Publish a compatible CON-02 transition with ACC-01 before integrating the cookie and error changes. Verify revocation races in PostgreSQL, the real same-origin browser path, failure recovery, tenant isolation, and bcrypt latency and capacity with a bounded measurement. Do not integrate real writes before [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74). Record team votes in GitHub before marking this ADR `Accepted`; this proposal is not that record.

## Relations

Updates the CRM policy underlying API-DM-06 and error semantics in API-DM-09 without replacing API-DM-07/08 or changing the login exception in API-DM-10. See the [IAM-03 technical design](../iam-03-authentication.md) for persistence and concurrency; CON-02 remains the HTTP contract.
