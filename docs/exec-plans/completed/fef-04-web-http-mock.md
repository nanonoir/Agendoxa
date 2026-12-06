# FEF-04 — Shared web HTTP client and local mock

## Objective

Give both frontend lanes one server-only HTTP client and a loopback mock. The public page must render mock services, return 404 for a missing slug, and surface a connection failure as an error rather than 404.

## Context and scope

- [Issue #49](https://github.com/nanonoir/Agendoxa/issues/49), [frontend lanes](../../design-docs/target-architecture.md#71-frontend-work-lanes-and-entry-points-fef-01), and [OpenAPI](../../design-docs/api-contracts.openapi.yaml).
- Keep the existing catalog route, `no-store`, shared validation, and endpoint-owned 400/404 handling. No CRM routes, `/me`, auth, new dependencies, or CI changes.
- `develop` already has the consumer and public page. Open PRs #65 (routes) and #66 (styles) are not dependencies. INT-01 (#52) is open; catalog test data is embedded in backend test code.

## Execution and decisions

1. Extract transport and JSON parsing into a Next server-only helper; keep validation and status interpretation in the catalog adapter.
2. Serve the catalog route on loopback with sample data checked against the shared schema, without importing backend tests.
3. Document how to run and extend the mock, then validate and review the focused diff.

## Progress

- [x] Checked issue, PRs, base branch, architecture, contracts and existing catalog tests.
- [x] Implemented transport, adapter, mock and README instructions.
- [x] Shared build, web lint, web typecheck, web production build and focused formatting passed. Typecheck needed stale generated dev types from the previous branch moved out of the checkout. The build passed on the documented rerun with a pre-existing Next.js security advisory; the upgrade is in #65, outside this diff.
- [x] Independent review: rendered behavior, HTTP edge variants, and final diff confirmed; plan closure in the delivery PR.

## Validation

Local environment for review: Node 26 (repository documents Node 24; Node 24 not re-exercised here). Validation used the loopback mock and production Next build only—no API or database processes were started; owned processes were cleaned after checks.

| Check | Result |
|---|---|
| `pnpm --filter @agendoxa/shared build` | Pass |
| `pnpm --filter @agendoxa/web lint` | Pass |
| `pnpm --filter @agendoxa/web typecheck` (after removing stale ignored generated dev types from the checkout) | Pass |
| `pnpm --filter @agendoxa/web build` | Pass on documented rerun; pre-existing Next 16.4.3 security advisory (upgrade tracked in #65, not introduced by this diff) |
| Focused Prettier / `git diff --check` | Pass |
| Production Next + local mock: known tenant slug | 200; page shows **Corte de prueba** |
| Production Next + local mock: unknown slug | 404 |
| Mock stopped while Next still running | 500 with `ApiNetworkError` / `ECONNREFUSED` (not 404) |
| Temporary HTTP variants | 400 → 404; 404 and 500 statuses preserved with non-JSON bodies; 401 status and JSON body preserved; invalid 200 JSON distinct from shared schema failure; no automatic cookies or redirects |
| Real Nest API + PostgreSQL end-to-end | Not exercised in this closure evidence |
| Independent review | **PASS**; no material findings |

Runbook: [Web sin API ni PostgreSQL](../../../README.md#web-sin-api-ni-postgresql).

## Implementation Outcome

### Implemented

- Server-only HTTP transport helper (`apps/web/src/lib/api/http-client.ts`) with JSON parsing and network error surfacing.
- Public catalog adapter updated to use the helper while keeping shared Zod validation and catalog-specific status handling (`apps/web/src/lib/api/public-catalog.ts`).
- Loopback mock script with schema-checked sample data (`apps/web/scripts/mock-api.mjs`) and npm script wiring in `apps/web/package.json`.
- README instructions for running and extending the mock without starting the full API.

### Deviations from Design

None. Scope exclusions remain deliberate: no `/me`, CRM routes, auth, new dependencies, or CI changes.

### Follow-up

- **INT-01 (#52):** Deferred at FEF-04 closure; resolved by INT-01 ([PR #69](https://github.com/nanonoir/Agendoxa/pull/69)). The success example is no longer local to the web script: the mock and the API contract test read the shared `packages/shared/fixtures/public-service-list.success.json` and validate it with `publicServiceListSchema`. The 404 example stays local to the mock, and the mock still imports no backend test code.
- **Next.js security advisory:** Addressed separately in #65, not part of this delivery.
- **Node 24:** Align local/runtime verification with `.nvmrc` when convenient; closure evidence used Node 26.
- Delivery commit, push, and PR to `develop` (without merge) are owner-led after this plan move.
