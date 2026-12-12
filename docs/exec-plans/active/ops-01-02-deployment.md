# OPS-01/OPS-02: first recoverable deployment (Carril D)

## Objective

Deploy a functional first version of Agendoxa on the OnflowLabs VPS, reachable through HTTPS at `https://agendoxa.onflowlabs.com`. The deployment must be reproducible from versioned configuration without secrets and recoverable (pre-migration backup, restore and rollback). Every capability that meets its activation conditions is enabled; the rest stays disabled through supported mechanisms. Completion criteria come from OPS-01 [#126](https://github.com/nanonoir/Agendoxa/issues/126) and OPS-02 [#127](https://github.com/nanonoir/Agendoxa/issues/127), plus the partial OPS-03 [#128](https://github.com/nanonoir/Agendoxa/issues/128) scope below.

## Context

- Runtime configuration, feature flags and provisioning: [ARCHITECTURE.md](../../../ARCHITECTURE.md#provision-and-start), [backend module reference](../../references/backend-module-reference.md), [operator console runbook](../../references/operator-console-runbook.md), [agent checkpoints README](../../../apps/api/src/modules/agent/infrastructure/checkpoints/README.md).
- Edge decision: [ADR-0006](../../design-docs/decisions/ADR-0006-cloudflare-tunnel-edge.md) (`Proposed`, level 3).
- Operational procedure: [deployment runbook](../../references/deployment-runbook.md).
- Host state at start: PostgreSQL 18.7 (`agendoxa-postgres-1`, roles `agendoxa_bootstrap/migrator/jobs_migrator/runtime`, empty schema) and WAHA GOWS 2026.11.1 (`agendoxa-waha-qualification-waha-1`, no linked numbers) were healthy and unpublished. Other projects (onflowlabs web/analytics, galcoa, butaca) run their own containers and tunnels.
- Starting point: `origin/develop` at `f68fa1f`. Its tree is identical to the tested PR #281 head `00a0530` (tree `eb9bd42d`), so that run's full-suite evidence (1143 unit, 69 E2E and PostgreSQL integration tests) applies to the starting code.

## Scope

Included: production Dockerfiles, `.dockerignore`, versioned Compose (PostgreSQL adopted unchanged, API, web, connector; WAHA as its own project), networks, volumes, healthchecks, log rotation, resource limits, env templates and rendering, least-privilege roles and grants, Drizzle/pg-boss/LangGraph provisioning, the operator console launcher, the dedicated tunnel, DNS and subdomain rules, release/backup/restore/rollback/smoke/measure scripts, and the runbook.

Partial OPS-03 (this delivery only): pre-migration backup, basic recovery, healthchecks, log rotation, resource measurement and basic operational security checks.

Excluded: periodic external encrypted backups, automated restores, alerts, full monitoring and incident procedures (OPS-03); E2E with WAHA (OPS-04); pilot (OPS-05); DAT-01; multi-instance WAHA (D8A); `agendoxa.dev.ar`; linking WhatsApp numbers or sending real messages; enabling the conversational agent.

Dependencies: promotion `develop → staging → main` needs approvals from other team members. Production runs only an approved `main` version; an approved `staging` version is the identified demo alternative.

## Execution plan

1. Images: multi-target Dockerfile, standalone Next.js output and a migration entry point inside the API image.
2. Compose stack, connector ingress, env templates and secret rendering.
3. SQL roles and grants plus the effective-privilege report.
4. Release, backup, restore, rollback, smoke, measure and operator scripts.
5. Clean installation and recovery drill on an isolated disposable host.
6. Cloudflare: dedicated tunnel, credentials on the host, CNAME, and versioned subdomain rules.
7. WAHA volume persistence evidence.
8. Documentation (runbook, ADR-0006, ARCHITECTURE/AGENTS) and PRs.
9. After approval: promote to `staging`/`main`, build the approved SHA, transfer it, deploy, register the operator, the business and the evaluation access, then run the external smoke checks, measurements and recovery checks on the host.

## Progress

- [x] 1–5 implemented and validated locally (see Validation).
- [x] 6 tunnel `agendoxa` (`b65d5e74-667c-44af-908d-32f69b7f22f7`, local config), credentials on the host (uid 65532, `0400`), proxied CNAME and four `agendoxa-*` rules applied; validated with `--validate-only` first.
- [x] 7 WAHA volume persistence: marker written, container recreated (new ID, healthy, `/ping` 200), marker present, marker removed.
- [x] 8 documentation drafted.
- [x] 9 the product owner authorized integration with `--admin` and the deployment on 2026-12-11. #282 and #283 were merged into `develop`. The integration CI exposed a teardown race in a checkpoint test, fixed in #286. Promotions #285 (`develop` → `staging`) and #288 (`staging` → `main`) were merged with `quality` and `database-integration` green. `main` `642d2170db2e7a0bfedd6b52a23d80e06fb6a71d` (tree equal to `staging`) was built off-host, transferred, verified by label and deployed. The operator, the OnflowLabs business with its Admin, the "Evaluador" role and the evaluator account were registered. ADR-0006 remains `Proposed` until the team vote.
- [ ] 10 product-owner tasks: link the real WhatsApp number (rotate or disable the evaluator credential first) and run the real tests. Groq live evaluation after #280 is not repeated (no single-version certification), so the agent stays off.

## Decisions

- D1A: images are built off-host from a clean `git archive` of one commit, tagged and labelled with its full SHA, and streamed with `docker save | ssh docker load`; there is no registry and nothing is compiled on the VPS.
- The Compose project name `agendoxa` adopts the existing PostgreSQL service, volume and network. The definition is kept identical so that `up` does not recreate the container.
- No origin port is published (ADR-0006). WAHA reaches the API through the private `messaging` network; the public webhook path returns 404 at the edge.
- The checkpoint runtime is a dedicated role without business access, because the provisioning check rejects shared roles. Maintenance and console principals are separate.
- Runtime business grants are DML on all `public` tables, re-applied on every release (no default privileges). Narrowing them per table is recorded as debt.
- Operator console: a named POSIX account per person, with a sudo rule for one fixed launcher that runs the release image with the operator's UID and the host passwd database. The operator cannot read the console credential or use Docker. This deviates from the runbook's "no sudo" wording; see the deployment runbook §7.
- Agent: kept disabled through the production provider rule (`AGENT_OPENAI_PAID_ENABLED=false`, no key, so the provider is `disabled`) plus tenant AI off by default. It stays off because the AGT-04 manual WhatsApp checklist is open and the graph change in #280 requires repeating the affected live evaluations.
- Evaluation access (product owner request): a shared evaluator account with a limited role in the OnflowLabs business, with a password chosen by the product owner. The repository is public, so the password must be rotated or the account disabled before a real WhatsApp number is linked.

## Validation

| Check | Result |
|---|---|
| `develop` (`f68fa1f`) tree equals tested PR #281 head (`00a0530`) | Equal (`eb9bd42d`) |
| `pnpm install --frozen-lockfile` | Passed |
| Web `lint` and `typecheck` (next.config change) | Passed |
| `pnpm format:check` | Passed |
| `build-release.sh` (clean export, pinned bases) | API and web images built and labelled with the commit SHA |
| Clean install on an isolated Docker-in-Docker host: `configure.sh` → `deploy.sh` | Migrations 0000–0024, pg-boss v46, checkpoints provisioned, API/web healthy, internal smoke 3/3 |
| `verify-privileges.sh` | 14/14 effective-privilege checks passed |
| Local HTTPS edge emulating the tunnel ingress + `smoke.sh` | 11/11 (HSTS, routing, `no-store`, webhook 404, `/health` 404, cross-origin 403) |
| CRM sign-in through the edge | 200, `__Host-agendoxa_session` HttpOnly/Secure/SameSite=Lax, `no-store`; wrong password 401 |
| Operator console (named account, sudo launcher, TTY) | Business + first Admin, account creation and membership with a CRM-created role succeeded with the console grants |
| Idempotency purge with `agendoxa_maintenance` | `idempotency-purge ok deleted=0 batch=500 backlog=none`, exit 0 |
| Limited evaluator role | Sign-in 200; admin-only roles/memberships 403; foreign tenant 404 |
| Browser tour of the CRM against the real API (production build) | Login, business profile and staff access work. Agenda, bookings, customers, catalog, calendars, policies and WhatsApp pages answer 404 outside their mock flags (TD-08, frontend lanes). Messaging private API accepts the Identity session (TD-11 fixed in code). Public business page 200 |
| Recovery drill: backup → change → `restore-db.sh` → `deploy.sh --skip-migrations` | Change reverted, previous database kept, restore 3.4 s, smoke passed |
| Cloudflare rules `--validate-only`, then applied | Passed; only `agendoxa-*` rules in the four phases |
| WAHA volume persistence on the host | Passed |

### Production (2026-12-11, `642d217`)

| Check | Result |
|---|---|
| Promotion CI (#285, #288) | `quality` and `database-integration` passed |
| Existing configuration compatibility before `configure.sh` | Migrator, jobs and runtime URLs consistent with `roles.env`; PostgreSQL service equivalent; database without tables. `configure.sh` only appended the missing role passwords and the messaging key |
| `deploy.sh` | Backup → roles/ACLs → Drizzle → business grants → pg-boss → checkpoints → API/web → connector in 22 s; internal smoke 3/3; PostgreSQL not recreated |
| `verify-privileges.sh` | All privilege checks passed |
| Idempotency purge timer | Installed; first run `deleted=0 backlog=none` |
| External `smoke.sh https://agendoxa.onflowlabs.com` | 12/12, including the HTTP→HTTPS 301 |
| Tunnel | Four registered connections |
| Admin sign-in through HTTPS + role creation | 200 / 201 |
| Evaluator through HTTPS | Sign-in 200, `__Host-` cookie HttpOnly/Secure/SameSite=Lax; roles/memberships 403; foreign tenant 404; browser login lands in the OnflowLabs CRM |
| Other projects | onflowlabs web/umami, galcoa and butaca healthy, not restarted |

Resources measured on the host (3.9 GiB RAM, 2 GiB swap):

| | Before | After |
|---|---|---|
| Available memory | 2179 MiB | 1939 MiB |
| Swap used | 64 MiB | 64 MiB |
| Disk used | 23 GB (71 GB free) | 23 GB (71 GB free) |
| Load average (1 min) | 0.08 | 0.19 |

| Container | Memory / limit |
|---|---|
| api | 102 MiB / 640 MiB |
| web | 63 MiB / 384 MiB |
| cloudflared | 18 MiB / 128 MiB |
| postgres | 56 MiB / 512 MiB |
| WAHA | 272 MiB / 512 MiB |

Images: API 552 MB, web 391 MB. Sockets beyond loopback are only the pre-existing SSH and port 80.

Not checked: a production restore drill (validated in the isolated environment only), WhatsApp linking and real messages (product owner), and the agent (disabled).

## Final implementation outcome

Deployed and verified; the plan remains active. OPS-01/OPS-02 stay open until ADR-0006 is voted and the product owner completes the WhatsApp tasks. OPS-03 is partial.
