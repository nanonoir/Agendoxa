# RES #31 — Atomic booking and catalog writes

## Objective and scope

Keep booking state, occupancy and history consistent with the tenant's catalog. This RES-01 increment covers internal CRM booking creation without a deposit and its coordination with catalog writes. The CRM entry point and its real preparation and authorization depend on the other tickets in the functional roadmap.

- [Issue #31](https://github.com/nanonoir/Agendoxa/issues/31), [REP-02 handoff](../../design-docs/rep-02-core-persistence.md#application-acceptance-criteria), [CON-01 transaction protocol](../../design-docs/modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction) and [CON-02 participant contracts](../../design-docs/api-contracts.md#api-dm-24-multi-owner-commands-have-a-minimum-contract-here-code-level-participant-contracts-belong-to-31).
- [PR #164](https://github.com/nanonoir/Agendoxa/pull/164) incorporates `develop` at `28cca17`, which includes the catalog writes from [PR #165](https://github.com/nanonoir/Agendoxa/pull/165). The base also includes the runner from [PR #63](https://github.com/nanonoir/Agendoxa/pull/63) and the three INF-01 changes from PRs [#136](https://github.com/nanonoir/Agendoxa/pull/136), [#137](https://github.com/nanonoir/Agendoxa/pull/137) and [#138](https://github.com/nanonoir/Agendoxa/pull/138). [Issue #74](https://github.com/nanonoir/Agendoxa/issues/74) still shows open.
- `catalog` owns the compatibility decision, while `bookings` owns the booking, claim and event. The coordinator in `workflows` uses the verified context to check `bookings.create` before opening a transaction.
- The roadmap allocates cancellation and rescheduling to [#93](https://github.com/nanonoir/Agendoxa/issues/93), outcomes and private reuse to [#94](https://github.com/nanonoir/Agendoxa/issues/94), expiry to [#95](https://github.com/nanonoir/Agendoxa/issues/95) and payment review transitions to [#134](https://github.com/nanonoir/Agendoxa/issues/134).

## Transaction order and decisions

Each initiating use case checks permission before opening the transaction. The runner acquires the tenant guard before any participant work. Every participant uses the supplied scope and propagates write failures to the runner.

| Operation | Inside the tenant guard |
| --- | --- |
| CRM creation | Resolve the requester, restriction, policy and selected resource through the trusted preparer. Check the restriction and deposit requirement, then validate the start and lead time and derive the end from the service duration. Check service–resource compatibility and continuous coverage by effective open windows. Count the requester's future occupying bookings if a cap applies. Write the booking, claim and creation event. The active-claim exclusion maps to `slot_unavailable`. |
| Catalog unlink and deactivation | `CatalogAdminService` removes the link or marks the service or resource inactive under the same tenant guard. The booking participant only reads compatibility. A booking that commits first retains its claim and event. If the catalog operation commits first, the new booking is rejected. The unlink behavior follows CON-02 API-Q-04. |

## Progress and validation

- [x] Implemented the internal booking command. The doubles check permissions, scoped read/write order and failure propagation.
- [x] Connected booking writes and catalog compatibility reads to the real runner. PostgreSQL tests cover both lock orders for booking creation versus catalog unlinking, service deactivation and resource deactivation through `CatalogAdminService`. They assert the stored association and active flags along with the booking, claim and event. They also cover tenant filtering, incompatible selections, required deposits, rollback and exclusion of overlapping bookings.
- [x] Implemented the booking checks and the persisted requester cap under the tenant lock, including the race across different slots. Added the shared no-deposit CRM request and confirmed response schemas and fixtures matching the existing OpenAPI examples.
- [x] Limited the no-deposit booking contract to millisecond precision and documented the request field in OpenAPI. The contract rejects a microsecond timestamp. PostgreSQL coverage accepts a booking ending exactly at closing time and rejects one ending a millisecond later. A repository unit test checks SQLSTATE `23P01` through nested causes and preserves errors for other constraints.
- [x] Review validation passed with 259 API unit tests, 12 HTTP E2E tests and 39 PostgreSQL 18.6 integration tests, including 15 booking write cases. API lint, typecheck and build, shared and database builds, and changed-file formatting passed.
- [x] Reused `instantSchema` and `phoneE164Schema` from `common.ts` after [PR #166](https://github.com/nanonoir/Agendoxa/pull/166). The booking contract rejects impossible calendar dates and precision beyond milliseconds.
- [ ] Follow up in [RES-05 #95](https://github.com/nanonoir/Agendoxa/issues/95). `countFutureBookings` still counts bookings with a future active claim in `HOLD` after their hold deadline passes, until the expiry sweep releases the claim.
- [ ] Connect the real preparation from [CAT-01 #88](https://github.com/nanonoir/Agendoxa/issues/88), [CAT-02 #89](https://github.com/nanonoir/Agendoxa/issues/89), [CAT-03 #90](https://github.com/nanonoir/Agendoxa/issues/90) and [CLI-01 #96](https://github.com/nanonoir/Agendoxa/issues/96). The booking coordinator needs current customer and restriction, calendar windows, catalog duration and price, and the effective policy on the same scope. The internal write receives a concrete resource. Automatic resource selection belongs to [RES-02 #91](https://github.com/nanonoir/Agendoxa/issues/91).
- [ ] Expose the CRM endpoint with real tenant authorization from [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81) and idempotency from [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85). Verify results and error mappings through the entry point.

The PostgreSQL tests use the real scope, adapters and migrated schema. They use doubles for CRM permission and preparation, including the result of resolving the effective deposit policy. The shared schemas describe the no-deposit subset of the CRM contract. Payment and notification workflows follow the roadmap for their own increments.
