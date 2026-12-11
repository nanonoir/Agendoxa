# INT-04 — Validate the four work lanes

## Objective

For [#55](https://github.com/nanonoir/Agendoxa/issues/55), show that Nahuel, Gonza, Agus and Nuria can each start their part from the same `develop` commit without waiting for another lane's code. Reuse the existing BEF-05 test and FEF-05 rehearsal; no new demos, suites, contracts, product code or CI changes. Done when all four results are recorded on one `develop` SHA that contains the frontend prerequisites (#65, #67) and the merged backend/platform increments through the validation base.

## Context

- Backend lanes: [§14 of the backend module reference](../../references/backend-module-reference.md#14-backend-work-lanes-bef-01). BEF-05 ([PR #61](https://github.com/nanonoir/Agendoxa/pull/61), merged) added [`lane-independence.spec.ts`](../../../apps/api/test/doubles/lane-independence.spec.ts).
- Frontend lanes: [§7.1 of the target architecture](../../design-docs/target-architecture.md#71-frontend-work-lanes-and-entry-points-fef-01). FEF-05 ([PR #68](https://github.com/nanonoir/Agendoxa/pull/68), merged; plan [fef-05-frontend-lane-independence.md](fef-05-frontend-lane-independence.md)) documents the Operation/Settings probe rehearsal with the FEF-04 catalog mock.
- Frontend prerequisites on `develop`: [#65](https://github.com/nanonoir/Agendoxa/pull/65) (routes and layouts, FEF-02) and [#67](https://github.com/nanonoir/Agendoxa/pull/67) (HTTP client and mock, FEF-04), among the integrated PR chain verified below.
- Delivery PR: [#72](https://github.com/nanonoir/Agendoxa/pull/72) on branch `docs/55-four-lane-validation`.

## Scope

The rehearsal proves that work can start in parallel against test doubles and mocks. It does not prove session, real permissions or booking writes. Those are integration work and do not block starting with mocks:

| Integration dependency | Status or owner |
|---|---|
| Business creation with its first Admin, memberships, real `PermissionChecker` | [#30](https://github.com/nanonoir/Agendoxa/issues/30) |
| PostgreSQL `TransactionRunner` with tenant lock (rollback, lock timeout) | [#62](https://github.com/nanonoir/Agendoxa/issues/62) / [PR #63](https://github.com/nanonoir/Agendoxa/pull/63) (on validation base) |
| Atomic booking and catalog writes and their concurrency | [#31](https://github.com/nanonoir/Agendoxa/issues/31) |
| Sign-in, business selection and `GET /tenants/{tenantId}/me` for the CRM layout | No issue yet (see Decisions) |
| Cycle-regression check, HTTP error mapping, and Drizzle re-exports before real #30/#31 writes | [Issue #74](https://github.com/nanonoir/Agendoxa/issues/74) (open follow-up; does not block initial parallel work) |

Excluded: INT-05's full onboarding guide ([#56](https://github.com/nanonoir/Agendoxa/issues/56)) and copying the BEF/FEF instructions.

## Lanes before running

| Person | Can test alone | Needs real integration | Resolved in |
|---|---|---|---|
| Nahuel (platform backend) | Membership changes through `TransactionRunner` double with raw `tenantId`, without catalog or bookings | Persisted business creation, last-Admin guard, real checker, `TenantContext` production path | #30; runner in #62/#63 |
| Gonza (operational backend) | Member context, allow `bookings.create` then lock → catalog → bookings → commit; deny opens no transaction, against identity doubles | Real context and permissions, PostgreSQL writes and concurrency | #31; #30 for the checker; #62/#63 for the runner |
| Agus (Operation) | Their `/crm/[tenantId]` page consuming the catalog through the shared client and the mock, without Nest or PostgreSQL | Session and role from `/me`, private operation endpoints, booking writes | Session: no issue yet; writes: #31 |
| Nuria (Settings) | Their `/crm/[tenantId]/settings` page with the same mock, without touching Operation or the layout | Real session check in the shared layout, settings endpoints | Session: no issue yet; memberships: #30 |

## Execution plan

1. Record the table above and run the BEF-05 test as preliminary evidence on current `develop`.
2. When #65 and #67 are on `develop`, record that SHA and use it for all four runs.
3. Nahuel and Gonza: run `pnpm --filter @agendoxa/api test test/doubles/lane-independence.spec.ts` on that SHA.
4. Agus and Nuria: run the FEF-05 rehearsal with Node 24 on the same SHA: Operation-only probe and Settings-only probe, each from the same clean base, without the other's change and without touching the layout. Check both routes in a browser as well, then remove the probes.
5. Fill in the matrix and archive the plan in PR #72. Link #55 for closure and request review after the checks pass.

## Progress

- [x] Reviewed #55, BEF-05 (PR #61), FEF-05 (PR #68) and prerequisite PR status.
- [x] Prepared the lane table.
- [x] Preliminary BEF-05 run on `develop` `b1081da6280a60372cdb342a81da56a813fcfec4`.
- [x] Prerequisites integrated on `develop`; validation base `cb169d7a492cbeee95baf878756c4920a0d6dcba` (`origin/develop` at validation time). PR #72 branch merged that base without conflicts (`dee8b944d758bf7a88874a73225d1200d77519f1`).
- [x] Four runs on that SHA in a clean detached temporary worktree (local controls; GitHub Actions CI not run—workflow applies to PRs targeting `staging` and `main` only).
- [x] Plan closed (moved to `completed/`).

## Integrated prerequisite ancestry (git-verified)

| PR | Integration commit |
|---|---|
| #63 | `cb169d7a492cbeee95baf878756c4920a0d6dcba` (same as validation `develop` base for platform runner work) |
| #65 | `ad839bb` |
| #66 | `be46717` |
| #67 | `26eabbb` |
| #68 | `5774b1d` |
| #69 | `e160373` |
| #70 | `61c240c` |
| #71 | `9d0c613` |

The seven merge commits are ancestors of the validation base. GitHub records `ad839bb` itself as #65's integration commit; it is also an ancestor.

## Decisions

- The matrix lives in this plan rather than in the README or the lane guides, so INT-05 can link it without duplicating the BEF/FEF instructions.
- Pending question, not a blocker: no open issue covers sign-in, business selection or `GET /tenants/{tenantId}/me`. The target architecture assigns the real session check to Nuria; the frontend lanes start with mocks until that issue exists.
- Keep [issue #74](https://github.com/nanonoir/Agendoxa/issues/74) separate. There is no current cycle, but no automated cycle check; the current HTTP filter also returns 500 for the unmapped runner and permission errors tracked there. These are not blockers for the rehearsed work.

## Validation

### Environment

| Item | Value |
|---|---|
| OS | Windows |
| Node | `24.23.0` (`.nvmrc`) |
| pnpm | `12.16.1` |
| Next.js | `16.4.6` |
| Vitest | `4.1.12` |
| PostgreSQL | `18.7` (isolated Compose test profile) |
| Validation git SHA | `cb169d7a492cbeee95baf878756c4920a0d6dcba` |
| Worktree | Clean detached temporary worktree at `origin/develop` above |

PostgreSQL for integration/database tests: `COMPOSE_PROJECT_NAME=agendoxa-int04-cb169d7`, `POSTGRES_TEST_PORT=55472`, and `DATABASE_URL_TEST` pointing to the isolated `agendoxa_test` database. Ran `docker compose -f infra/docker-compose.yml --env-file .env.example --profile test up -d --wait postgres-test`; `SHOW server_version` confirmed `18.7`. Ran Compose `down` after the tests.

Bootstrap before filtered commands: `pnpm install --frozen-lockfile`; `pnpm --filter @agendoxa/shared build`; `pnpm --filter @agendoxa/database build`.

FEF-05: `pnpm --filter @agendoxa/web mock:api` on `127.0.0.1:3101` and `pnpm --filter @agendoxa/web dev --hostname 127.0.0.1 --port 3100` with `API_BASE_URL=http://127.0.0.1:3101`. Neither the real API nor PostgreSQL was running during the rehearsal. The mock response matched the [shared JSON example](../../../packages/shared/fixtures/public-service-list.success.json) validated by the API contract unit test. The public web catalog showed the fixture for `demo-barber` (200); an unknown slug returned 404 in the web and mock.

### Repository checks (same SHA)

| Command | Result |
|---|---|
| `pnpm format:check` | Pass |
| `pnpm lint` | 6/6 tasks |
| `pnpm typecheck` | 6/6 tasks |
| `pnpm build` | 4/4 tasks (informational: no build cache only) |
| `pnpm test` | 72/72 (10 files; includes tenant context specs, permission double, transaction double, catalog-contract fixture acceptance) |
| `pnpm --filter @agendoxa/api test:e2e` | 9/9 (3 files) |
| `pnpm --filter @agendoxa/api test:integration` | 14/14 (3 files; 10 real-runner cases including BEGIN/COMMIT/ROLLBACK connection regressions, tenant guard, bounded lock wait, serialization, rejected nested/closed scope, rollback, missing tenant) |
| `pnpm test:db` | 90/90 (transactional seed idempotence regression, migrations, integrity/concurrency) |
| `pnpm db:check` | Everything's fine |

Not checked: GitHub Actions CI (local controls only).

### Nest module graph (independent reviewer)

Static Nest graph: `App` → `Catalog` / `Database`; `Catalog` → `Tenants` / `Database`; `Tenants` → `Database`; no reverse imports, no `forwardRef`, no current cycles. Real `Tenants` composes runner with `TenantGuard`; `identity` and `bookings` modules absent. **PASS.**

### Four-lane matrix

| Person | Evidence | Base | Result |
|---|---|---|---|
| Nahuel | [`lane-independence.spec.ts`](../../../apps/api/test/doubles/lane-independence.spec.ts): "platform lane (#30) without catalog or bookings" and "what each lane loads" | `cb169d7` | **Pass** — `pnpm --filter @agendoxa/api test test/doubles/lane-independence.spec.ts` **7/7**, no PostgreSQL required. Platform path uses `TransactionRunner` double with raw `tenantId`, not production `TenantContext`. |
| Gonza | Same file: "operational lane (#31) without the identity implementation" and "what each lane loads" | `cb169d7` | **Pass** — same run **7/7**. Member context; allow `bookings.create` → lock → catalog → bookings → commit; deny path opens no transaction. |
| Agus | FEF-05 Operation-only probe | `cb169d7` | **Pass** — both routes returned 200; only Operation showed «Corte de prueba». Browser at **1440×900**: Operation displayed the fixture without horizontal overflow; clicking Settings showed its unmodified page. |
| Nuria | FEF-05 Settings-only probe | `cb169d7` | **Pass** — both routes returned 200; only Settings showed «Corte de prueba». Browser at **390×844** (mobile emulation with coarse pointer): Settings displayed the fixture; clicking Operation showed its unmodified page. Neither page overflowed horizontally. |

The "what each lane loads" cases check imports in the two backend contracts and their corresponding doubles; neither scenario loads the other lane's production code, Nest wiring, or the database package.

The frontend kept the original headings, descriptions and both navigation links throughout. Browser navigation preserved the `tenantId`; the active link matched the route in the desktop Operation view and both mobile views. The probes never overlapped, the shared layout was untouched, and `git status` was clean before, between and after the probes. The browser tab, servers, disposable database and temporary checkout were removed.

## Final implementation outcome

**All four can start independently** from `cb169d7` using doubles and the FEF-04 mock. No blocker was found for that start. The real runner is integrated and verified separately; it does not implement #30 or #31. CRM session, `/me`, private endpoints and their integration were not validated. Issue #74 remains open and INT-05 ([#56](https://github.com/nanonoir/Agendoxa/issues/56)) remains separate.
