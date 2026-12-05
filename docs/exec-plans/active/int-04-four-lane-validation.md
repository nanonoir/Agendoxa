# INT-04 — Validate the four work lanes

## Objective

For [#55](https://github.com/nanonoir/Agendoxa/issues/55), show that Nahuel, Gonza, Agus and Nuria can each start their part from the same `develop` commit without waiting for another lane's code. Reuse the existing BEF-05 test and FEF-05 rehearsal; no new demos, suites, contracts, product code or CI changes. Done when all four results are recorded on one `develop` SHA that contains #65 and #67.

## Context

- Backend lanes: [§14 of the backend module reference](../../references/backend-module-reference.md#14-backend-work-lanes-bef-01). BEF-05 ([PR #61](https://github.com/nanonoir/Agendoxa/pull/61), merged) added [`lane-independence.spec.ts`](../../../apps/api/test/doubles/lane-independence.spec.ts).
- Frontend lanes: [§7.1 of the target architecture](../../design-docs/target-architecture.md#71-frontend-work-lanes-and-entry-points-fef-01). FEF-05 ([PR #68](https://github.com/nanonoir/Agendoxa/pull/68), draft) documents the Operation/Settings probe rehearsal with the FEF-04 catalog mock.
- Frontend prerequisites still open: [#65](https://github.com/nanonoir/Agendoxa/pull/65) (routes and layouts, FEF-02) and [#67](https://github.com/nanonoir/Agendoxa/pull/67) (HTTP client and mock, FEF-04).

## Scope

The rehearsal proves that work can start in parallel against test doubles and mocks. It does not prove session, real permissions or booking writes. Those are integration work and do not block starting with mocks:

| Needs real integration | Resolved in |
|---|---|
| Business creation with its first Admin, memberships, real `PermissionChecker` | [#30](https://github.com/nanonoir/Agendoxa/issues/30) |
| PostgreSQL `TransactionRunner` with tenant lock (rollback, lock timeout) | [#62](https://github.com/nanonoir/Agendoxa/issues/62) / [PR #63](https://github.com/nanonoir/Agendoxa/pull/63) |
| Atomic booking and catalog writes and their concurrency | [#31](https://github.com/nanonoir/Agendoxa/issues/31) |
| Sign-in, business selection and `GET /tenants/{tenantId}/me` for the CRM layout | No issue yet (see Decisions) |

Excluded: INT-05's full onboarding guide ([#56](https://github.com/nanonoir/Agendoxa/issues/56)) and copying the BEF/FEF instructions.

## Lanes before running

| Person | Can test alone | Needs real integration | Resolved in |
|---|---|---|---|
| Nahuel (platform backend) | Membership changes through `TransactionRunner` and `TenantContext` doubles, without catalog or bookings | Persisted business creation, last-Admin guard, real checker | #30; runner in #62/#63 |
| Gonza (operational backend) | Permission check, lock → catalog → bookings flow and denial without a transaction, against identity doubles | Real context and permissions, PostgreSQL writes and concurrency | #31; #30 for the checker; #62/#63 for the runner |
| Agus (Operation) | Their `/crm/[tenantId]` page consuming the catalog through the shared client and the mock, without Nest or PostgreSQL | Session and role from `/me`, private operation endpoints, booking writes | Session: no issue yet; writes: #31 |
| Nuria (Settings) | Their `/crm/[tenantId]/settings` page with the same mock, without touching Operation or the layout | Real session check in the shared layout, settings endpoints | Session: no issue yet; memberships: #30 |

## Execution plan

1. Record the table above and run the BEF-05 test as preliminary evidence on current `develop`.
2. When #65 and #67 are on `develop`, record that SHA and use it for all four runs.
3. Nahuel and Gonza: run `pnpm --filter @agendoxa/api test test/doubles/lane-independence.spec.ts` on that SHA.
4. Agus and Nuria: if FEF-05 recorded its repeat on the same SHA, link it. Otherwise run the FEF-05 rehearsal once with Node 24: the Operation-only probe and the Settings-only probe, each from the same clean base, without the other's change and without touching the layout; then remove the probes.
5. Fill in the matrix, close this plan in the same PR, switch it from `Refs #55` to `Closes #55` and mark it ready for review.

## Progress

- [x] Reviewed #55, BEF-05 (PR #61), FEF-05 (PR #68) and the status of #65 and #67 (both open on 2026-12-05).
- [x] Prepared the lane table.
- [x] Preliminary BEF-05 run on `develop` `b1081da6280a60372cdb342a81da56a813fcfec4`.
- [ ] #65 and #67 merged into `develop`; SHA recorded.
- [ ] Four runs on that SHA.
- [ ] Plan closed and PR switched to `Closes #55`.

## Decisions

- The matrix lives in this plan rather than in the README or the lane guides, so INT-05 can link it without duplicating the BEF/FEF instructions.
- Pending question, not a blocker: no open issue covers sign-in, business selection or `GET /tenants/{tenantId}/me`. The target architecture assigns the real session check to Nuria; the frontend lanes start with mocks until that issue exists.

## Validation

### Four-lane matrix

| Person | Evidence | Base | Result |
|---|---|---|---|
| Nahuel | [`lane-independence.spec.ts`](../../../apps/api/test/doubles/lane-independence.spec.ts), "platform lane (#30) without catalog or bookings" and "what each lane loads" | `b1081da` (preliminary; before #65/#67) | Passed, 7/7 in the file, without PostgreSQL (Docker was not running) |
| Gonza | Same file, "operational lane (#31) without the identity implementation" and "what each lane loads" | `b1081da` (preliminary) | Passed in the same run |
| Agus | FEF-05 Operation-only probe ([PR #68](https://github.com/nanonoir/Agendoxa/pull/68)) | Disposable local base `6753f50` (`develop` + #65 + #67), not a `develop` SHA | Recorded by FEF-05 on Node 24.23.0: Operation 200 with «Corte de prueba», Settings 200 without it. Pending on integrated `develop` |
| Nuria | FEF-05 Settings-only probe (same PR) | Same disposable base | Recorded by FEF-05: Settings 200 with «Corte de prueba», Operation 200 without it. Pending on integrated `develop` |

The "what each lane loads" cases check that both contracts and both doubles import only `platform/context`, `platform/transactions` or Node, so neither backend lane loads the other's production code, Nest or the database package.

Not checked yet: all four results on one integrated `develop` SHA. The local machine has Node 26, so the frontend run needs Node 24 (`.nvmrc`) installed first.

## Final implementation outcome

Pending until #65 and #67 are on `develop` and the four runs are repeated there.
