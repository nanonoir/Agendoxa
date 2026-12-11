# ADR-0006 — Serve Agendoxa through a dedicated Cloudflare Tunnel with same-origin routing

- **Status:** Proposed
- **Date:** 2026-12-11
- **Level:** 3 (global)
- **Agreement:** Pending
- **References:** OPS-01 [#126](https://github.com/nanonoir/Agendoxa/issues/126), OPS-02 [#127](https://github.com/nanonoir/Agendoxa/issues/127), roadmap decision G-6, [target architecture §12](../target-architecture.md#12-infrastructure-cicd-and-scaling), [ADR-0001](ADR-0001-crm-session-security.md), [ADR-0002](ADR-0002-whatsapp-provider-strategy.md), deployment runbook `docs/references/deployment-runbook.md` (delivered with the OPS-01 implementation)

## Context

Agendoxa runs on a shared 2-vCPU/4-GiB VPS (OnflowLabs) next to other projects. The host already has a public Nginx on port 80 and one Cloudflare Tunnel connector per project, managed as systemd services. The web (Next.js) and API (NestJS) are separate processes. The CRM session cookie is `__Host-agendoxa_session` (Secure, `Path=/`, no `Domain`) and the API checks the exact `Origin` on state-changing requests (ADR-0001, API-DM-06). The browser calls `/api/v1/*` on the same origin as the pages. Next.js only rewrites `/api` in the development server, so production routing belongs to the external ingress (G-6). WAHA must stay on a private network and its webhooks must not reach the public ingress (ADR-0002). OPS-01 requires a level-3 ADR for the edge: a Tunnel (preferred) or a proxy in front of Nginx.

## Problem

We need a public HTTPS entry point that provides same-origin routing, strict transport security, no caching of private responses, per-IP throttling and no exposure of PostgreSQL, WAHA, webhooks or origin ports. It must not touch the other projects' Nginx, tunnels or zone-wide settings, and it must be reproducible from versioned configuration without secrets. The first public deployment (`agendoxa.onflowlabs.com`) needs this decision.

## Decision

1. **Dedicated, locally managed Cloudflare Tunnel** named `agendoxa`. The `cloudflared` connector runs as a container in the Agendoxa Compose project (pinned by digest, unprivileged, read-only) on a private `edge` network. Its credentials file stays root-only on the host. No origin port is published, not even on loopback.
2. **Ingress rules versioned in the repository** (`infra/production/cloudflared/config.yml`): `^/api/v1/webhooks(/.*)?$` → `404`; `^/api(/.*)?$` → NestJS; every other path → Next.js; unknown hostnames → `404`. WAHA delivers webhooks to the API over the private `messaging` network. `/health` is not routed publicly.
3. **Subdomain-scoped edge rules versioned in the repository** (`infra/production/cloudflare/rules.json`), applied by a script that only replaces rules whose `ref` starts with `agendoxa-`:
   - cache disabled for every path except `/_next/static/*` (API, CRM, `Set-Cookie` responses and HTML are never cached);
   - `Strict-Transport-Security: max-age=31536000` (no `includeSubDomains` or preload, because the apex is shared), `X-Content-Type-Options`, `X-Frame-Options` and `Referrer-Policy` headers;
   - strict TLS for the hostname;
   - a per-IP rate limit on `/api/v1/session`, complementing the in-process admission limiter.
4. **The application stays public.** The whole site is not placed behind Cloudflare Access. The CRM is protected by Agendoxa's own authentication and authorization (D9B).
5. **The custom domain `agendoxa.dev.ar` is deferred.** Moving to it requires the same ingress with another hostname, an exact `IDENTITY_PUBLIC_ORIGIN`/`CRM_ALLOWED_ORIGIN` and a rebuilt edge rule set.

## Alternatives

- **Route through the host's existing Nginx and the shared OnflowLabs tunnel.** Rejected: it couples Agendoxa to another project's configuration and lifecycle, requires loopback ports and makes a change for one project a risk for the others.
- **Remotely managed tunnel (dashboard configuration).** Rejected as the primary mode: the ingress would live outside the repository. It is a valid fallback if the connector must be operated without host access.
- **Reverse proxy in the API or a Next.js rewrite in production.** Rejected: it adds a hop and puts session and webhook routing policy in application code; G-6 assigns it to the ingress.
- **Expose ports 80/443 with our own TLS.** Rejected: the ports are already in use on the shared host, and it requires certificate management and opening the origin to the Internet.
- **Cloudflare Access in front of the whole site.** Rejected: the site and the evaluation must be public, and the CRM already has its own authentication (ADR-0001).

## Consequences

- No inbound ports are opened, and the origin is reachable only through Cloudflare. A Cloudflare outage makes the service unavailable. Moving to another provider requires a different ingress, but no application changes.
- `Origin` checks and `__Host-` cookies work unchanged because pages and API share one origin.
- The API sees the connector as the client IP. IP-based throttling lives at the edge; `CF-Connecting-IP` handling and its trust boundary are OPS-03 work.
- The zone's global SSL mode (`full`) and HSTS settings remain unchanged for the other projects. Subdomain rules are isolated by hostname and `ref`.
- The Free plan allows one rate-limiting rule with fixed periods; stricter throttling needs another plan or in-app limits.
- Reversible: stopping the connector and deleting the CNAME, tunnel and `agendoxa-*` rules removes the public entry point without touching other resources.

## Validation and transition

- `infra/production/bin/smoke.sh` checks HTTPS, the HTTP→HTTPS redirect, HSTS, routing, `no-store` on private responses, absence of edge caching for the API, the blocked webhook path, non-public `/health` and cross-origin rejection.
- `measure.sh` checks that no Agendoxa socket listens beyond loopback.
- Until this ADR is `Accepted`, the tunnel, DNS record and rules are reversible preparatory configuration for the first evaluation deployment, not an approved architectural agreement.

## Relations

- Implements the edge part of G-6 and OPS-01.
- Complements ADR-0001 (session cookie and origin) and ADR-0002/ADR-0003 (WAHA stays private).
