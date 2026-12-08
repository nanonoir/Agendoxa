# RES #31 — Atomic booking and catalog writes

## Objective and scope

Keep booking state, occupancy and history consistent with the tenant's catalog. RES-01 covers an internal CRM booking with no deposit and the catalog unlink protocol. The CRM entry point and its real preparation and authorization depend on the other tickets in the functional roadmap.

- [Issue #31](https://github.com/nanonoir/Agendoxa/issues/31), [REP-02 handoff](../../design-docs/rep-02-core-persistence.md#application-acceptance-criteria), [CON-01 transaction protocol](../../design-docs/modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction) and [CON-02 participant contracts](../../design-docs/api-contracts.md#api-dm-24-multi-owner-commands-have-a-minimum-contract-here-code-level-participant-contracts-belong-to-31).
- The first PR is a draft against `develop` on base `b230997`. The base includes the runner from [PR #63](https://github.com/nanonoir/Agendoxa/pull/63) and the three INF-01 changes from PRs [#136](https://github.com/nanonoir/Agendoxa/pull/136), [#137](https://github.com/nanonoir/Agendoxa/pull/137) and [#138](https://github.com/nanonoir/Agendoxa/pull/138). [Issue #74](https://github.com/nanonoir/Agendoxa/issues/74) still shows open.
- `catalog` owns the compatibility decision, while `bookings` owns the booking, claim and event. The coordinator in `workflows` uses the verified context to check `bookings.create` before opening a transaction.
- The roadmap allocates cancellation and rescheduling to [#93](https://github.com/nanonoir/Agendoxa/issues/93), outcomes and private reuse to [#94](https://github.com/nanonoir/Agendoxa/issues/94), expiry to [#95](https://github.com/nanonoir/Agendoxa/issues/95) and payment review transitions to [#134](https://github.com/nanonoir/Agendoxa/issues/134).

## Transaction order and decisions

Each initiating use case checks permission before opening the transaction. The runner acquires the tenant guard before any participant work. Every participant uses the supplied scope and propagates write failures to the runner.

| Operation | Inside the tenant guard |
| --- | --- |
| CRM creation | Resolve the requester, restriction, policy and selected resource through the trusted preparer. Check the restriction and deposit requirement, then validate the start and lead time and derive the end from the service duration. Check service–resource compatibility and continuous coverage by effective open windows. Count the requester's future occupying bookings if a cap applies. Write the booking, claim and creation event. The active-claim exclusion maps to `slot_unavailable`. |
| Catalog unlink | Read the selection and remove the link if present. The new-booking path checks the same link under the same tenant guard. For CON-02 API-Q-04, book first and the booking is preserved. Unlink first and the new booking fails. |

## Progress and validation

- [x] Implemented the internal commands. The doubles check permissions, scoped read/write order, unlink behavior in either sequence and failure propagation.
- [x] Connected booking inserts and catalog compatibility/unlink to the real runner. The PostgreSQL tests cover tenant filtering, incompatible selections, refusal when the preparer reports a deposit requirement, rollback after an event write fails, both unlink race outcomes and exclusion of overlapping bookings.
- [x] Implemented the booking checks and the persisted requester cap under the tenant lock, including the race across different slots. Added the shared no-deposit CRM request and confirmed response schemas and fixtures matching the existing OpenAPI examples.
- [x] Draft validation passed with 235 API unit tests, 12 existing HTTP E2E tests, and 24 PostgreSQL 18.6 integration tests, including 10 cases for RES-01. API and shared lint and typecheck, API build, and changed-file formatting passed. Repository-wide formatting reports 12 unchanged files with CRLF in this Windows checkout.
- [ ] Connect the real preparation from [CAT-01 #88](https://github.com/nanonoir/Agendoxa/issues/88), [CAT-02 #89](https://github.com/nanonoir/Agendoxa/issues/89), [CAT-03 #90](https://github.com/nanonoir/Agendoxa/issues/90) and [CLI-01 #96](https://github.com/nanonoir/Agendoxa/issues/96). The booking coordinator needs current customer and restriction, calendar windows, catalog duration and price, and the effective policy on the same scope. The internal write receives a concrete resource. Automatic resource selection belongs to [RES-02 #91](https://github.com/nanonoir/Agendoxa/issues/91).
- [ ] Expose the CRM endpoint with real tenant authorization from [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81) and idempotency from [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85). Verify results and error mappings through the entry point.

The PostgreSQL tests use the real scope, adapters and migrated schema. They use doubles for CRM permission and preparation, including the result of resolving the effective deposit policy. The shared schemas describe the no-deposit subset of the CRM contract. Payment and notification workflows follow the roadmap for their own increments.
