# RES-04b — Booking outcomes, no-shows and private remainders

## Objective

Let authorized CRM personnel record or correct a booking outcome and create a walk-in inside a private remainder. Preserve original booking and claim history, prevent overlapping active occupancy, and keep a valid walk-in in place after either direction of correction. Prove the transitions against PostgreSQL, publish the contracts and fixtures for OPE-03, and supply current no-show counts to CLI-01. [RES-04b #94](https://github.com/nanonoir/Agendoxa/issues/94) · P1 · [EPIC-10 #76](https://github.com/nanonoir/Agendoxa/issues/76)

## Context

- The base is `origin/develop` at `862439a`. RES-01 has a guarded no-deposit CRM write workflow and a Bookings occupancy participant. RES-03 has booking and history readers. Its booking projection selects the active or latest closed `BOOKING` claim, so retaining that row preserves the scheduled interval after an outcome. The merged RES-02 availability reader subtracts every active claim, including `PRIVATE_REMAINDER`. [RES-01 #31](https://github.com/nanonoir/Agendoxa/issues/31) · [RES-03 #92](https://github.com/nanonoir/Agendoxa/issues/92) · [RES-02 ExecPlan](res-02-availability-assignment.md)
- REP-02 has both claim kinds, a PostgreSQL exclusion constraint across active ranges per tenant/resource, a partial unique index for ordinary active booking claims and a trigger that requires closing and replacing a claim to change its interval. `BookingEvent` is append-only. Plan to use the existing schema and preserve the precision of persisted claim boundaries when deriving or splitting ranges. [ERD section 6.6](../../design-docs/erd.md#66-module-4--bookings-occupancy-and-waitlist) · [Occupancy and history migration](../../../packages/database/drizzle/0001_occupancy-history.sql)
- OpenAPI already defines `RecordOutcomeRequest`, `CorrectOutcomeRequest`, `RemainderWalkInRequest` and their operations. The 2026-12-10 check of [OPE-03 #99](https://github.com/nanonoir/Agendoxa/issues/99), published branches and PRs, and `packages/shared` found no additional outcome or walk-in schemas or fixtures from Agus. Adopt the existing OpenAPI operations and reuse `BookingDetail`, `BookingEventList` and applicable primitives from the [OPE-02 shared booking contracts](../../../packages/shared/src/contracts/bookings.ts). Recheck Agus's work before PR 1 and reuse any matching artifacts published in the meantime. [OpenAPI](../../design-docs/api-contracts.openapi.yaml) · [CON-02 section 7.5](../../design-docs/api-contracts.md#75-bookings-free-slots-agenda-and-lifecycle-commands)

## Scope and dependencies

| Dependency | Effect on delivery |
| --- | --- |
| RES-01 #31 and [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74) | The CRM write foundation and tenant transaction runner are on the base. Reuse their tenant-first transaction protocol and error mapping. |
| RES-02 [#240](https://github.com/nanonoir/Agendoxa/pull/240) | Outcome work can proceed now. Recheck the integrated `BOOKING_CLAIM_PREPARER` before composing the walk-in. Reuse validation and acquisition with an explicit resource and no assignment cursor advancement. |
| RES-04a [#241](https://github.com/nanonoir/Agendoxa/pull/241) and RES-05 [#239](https://github.com/nanonoir/Agendoxa/pull/239) | Coordinate booking guards, shared exports and problems with RES-04a. Exercise cross-command races as the real transitions land. RES-05 owns HOLD confirmation and expiry. HOLD claims compete for resource occupancy under the same exclusion constraint. |
| [CLI-01 #96](https://github.com/nanonoir/Agendoxa/issues/96) | Use its customer resolution and restriction boundary for existing and new walk-in customers, with doubles until real persistence and checks are available. CLI-01 consumes Bookings' indicator facts. [CLI-01 ExecPlan](cli-01-customers-identity-restrictions.md) |
| [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81) | Exercise each permission with BEF-04 doubles. Real route activation requires an authenticated session, active membership in the path tenant, effective permissions and the CRM Origin/CSRF checks. |
| [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85) | All three POSTs require `Idempotency-Key`. PLT-01 owns scoped fingerprints and replay. Test business races independently in PostgreSQL and verify keyed replay before activating the mutations. |
| [Payments follow-up #134](https://github.com/nanonoir/Agendoxa/issues/134) | Eligible outcomes can be recorded and corrected regardless of payment state. Deliver the no-deposit path for walk-ins. Enforce effective deposit and `FULL_PREPAYMENT` rules. Refuse a walk-in that needs payment processing or an Admin deposit exception without confirming it or consuming the remainder. Keep the full CON-02 payment shapes as the target and document the supported no-deposit subset in the CRM fixtures. Follow the existing no-deposit creation boundary for unsupported input and return `deposit_required` when policy requires funds. Charges, collection, evidence, exceptions, allocations, refunds and payment-review scenarios follow the payments increment. |

OPE-03 owns CRM screens and quick actions. “Complete and collect” is an outcome command plus a separate payment command under the target contract. RES-04b supplies the backend for non-collection actions. “Complete with balance due” records completion and retains any outstanding balance. Waitlist automation and expiry stay with their respective work items. [Roadmap](../../references/roadmap.md) · [CU-10](../../product-specs/uc-02/use-cases.md#cu-10) · [UC-03 BR-RES-10–14/17](../../product-specs/uc-03/business-rules.md#7-booking-lifecycle-res)

## Decisions

### Outcome and correction

Use the latest scheduled `BOOKING` claim and a trusted server instant captured after acquiring the tenant guard and reloading the booking and its claim. The timing thresholds are inclusive.

| Command | Allowed source | Destination and earliest instant | Occupancy |
| --- | --- | --- | --- |
| Record | `CONFIRMED` | `COMPLETED` at scheduled start, or `NO_SHOW` at scheduled start + 15 elapsed minutes | Close the active `BOOKING` claim with its original range intact. If the outcome is early, insert an active `PRIVATE_REMAINDER` on that tenant/resource for `[effective outcome instant, scheduled end)`, using the proposed remainder cutoff. At or after the scheduled end, close the original claim without creating a remainder. |
| Correct | `NO_SHOW` or `COMPLETED` | Switch to the other outcome and apply its own threshold against the original scheduled start | Update the original booking's status. Preserve the existing claim history, active private fragments and the separate booking and claim of each walk-in. |

Commit status, occupancy changes and one append-only `BookingEvent` together. Record the verified `MEMBER`, timestamp, prior and new status, and the mandatory correction reason. Use stable event types and the existing history shape. Treat a missing active claim on a `CONFIRMED` source as a persistence inconsistency and roll back. Refuse same-state or ineligible-source commands with `409 state_changed` and a premature eligible transition with `422 too_early_for_outcome`. Keep `pendingOperationalClose` derived for a `CONFIRMED` booking whose end has passed. Only explicit authorized commands record or correct outcomes. [UC-03 booking invariants](../../product-specs/uc-03/invariants.md#24-occupying-states)

### Private remainder and reuse

- Keep all unconsumed fragments active and private. Ordinary CRM and WhatsApp booking and availability treat them as occupied. Keep them out of public availability and waitlist offers. Use half-open `[start, end)` ranges and retain the original scheduled interval in history. [UC-03 availability invariants](../../product-specs/uc-03/invariants.md#3-availability-and-concurrency)
- The walk-in coordinator opens one guarded transaction. Resolve the source in the verified tenant, recheck its terminal outcome, and use the original resource for the requested service. Require the server-derived service interval to fit in one current `ACTIVE PRIVATE_REMAINDER` owned by that source. Return `422 not_in_private_remainder` for a range outside the remaining fragments. An unknown or foreign source is `404 not_found`. Reuse normal CRM checks for customer, restriction and acknowledgement, deposit, timing and lead time, effective windows/blocks, active compatible resource/service and future-booking cap. Preserve the existing restriction and actor attribution for acknowledged `BLOCKED` customers.
- In the Bookings participant, close only the consumed fragment within that transaction and use the fixed-resource claim preparer with ordinary overlap checks. Recheck containment against the final prepared interval before acquisition. Create the distinct CRM walk-in, its `BOOKING` claim and `CREATED` event. Insert each positive-length leftover fragment under the source booking and append an event to the source's history for the reuse. A later refusal or failure rolls back the whole operation, including customer creation and fragment closure. Keep the existing PostgreSQL exclusion as the final arbiter.
- For example, no-show recorded at 10:15 for a booking from 10:00 to 11:00 leaves `[10:15, 11:00)` private under the proposed cutoff. A walk-in from 10:30 to 10:45 leaves `[10:15, 10:30)` and `[10:45, 11:00)` private. A subsequent correction preserves both fragments and the walk-in. Adjacent ranges may touch, subject to the same checks.

### No-show indicators

Expose a Bookings-owned tenant-scoped read for CLI-01. Count current `NO_SHOW` bookings once each by `Booking.customer_id`, including when someone else was the attendee. Return zero when none match. Compose customer views above the owners. A committed correction to `COMPLETED` drops the count by one and a correction to `NO_SHOW` adds one. CLI-01 exposes `noShowCount` and the advisory `problematic` indicator from two. `CustomerIncident`, restrictions, and late cancellation and reschedule counters have their own sources. [UC-03 BR-CLI-06/07](../../product-specs/uc-03/business-rules.md#4-customers-requesters-and-attendees-cli) · [CLI invariants](../../product-specs/uc-03/invariants.md#8-customers-and-restrictions)

### CRM contract

All paths below are POSTs under `/api/v1/tenants/{tenantId}/bookings/{bookingId}`. Resolve tenant and actor through session and active membership. Use shared strict request validation and the existing problem format.

| Path | OpenAPI operation / permission | Request and success |
| --- | --- | --- |
| `/outcome` | `recordBookingOutcome` / `bookings.record_outcome` | `{ outcome }` returns `200 BookingDetail`, composed after the Bookings command commits. |
| `/outcome-correction` | `correctBookingOutcome` / `bookings.correct_outcome` | `{ outcome, reason }` returns `200 BookingDetail`, composed after commit. Keep the OpenAPI `Reason` bounds of 1–500 characters and align shared and OpenAPI validation for a meaningful reason. |
| `/remainder-walk-ins` | `createRemainderWalkIn` / `bookings.create` | `RemainderWalkInRequest` takes `customer` (existing ID or new customer with name and optional phone), `serviceId`, `startAt` and optional `attendeeName` and `acknowledgeBlockedCustomer` for the no-deposit path. The source supplies the resource and service duration determines the end. Return `201 BookingDetail` for the new `CONFIRMED` walk-in from the guarded workflow result. |

Use RES-03 detail and `GET /bookings/{bookingId}/events` under the tenant prefix for refresh and history. If the post-commit outcome detail read fails, the command may already have taken effect. Have the CRM reload detail and history before repeating the action and coordinate the response/replay boundary with PLT-01. API-DM-25 gives no replay guarantee for that failure. Exercise `400 validation`, `401 session_required`, `403 missing_permission`, `404 not_found`, `409 state_changed` or `slot_unavailable` where applicable, keyed conflicts, retryable `resource_busy`, and each operation's `422` refusals. [CON-02 problems and replay](../../design-docs/api-contracts.md#api-dm-09-one-problem-format-with-stable-codes-and-reasons) · [Response composition](../../design-docs/api-contracts.md#api-dm-25-a-response-carries-another-owners-facts-only-if-it-is-composed-above-the-owners)

### Open questions for Gonzalo

1. **Remainder cutoff.** Approve starting the remainder at the guarded server instant when either outcome is first recorded. The current request carries no actual finish time. If staff should report a different finish time, settle the semantics and contract before implementing the claim changes.
2. **Remainder discovery in OPE-03.** `BookingDetail` has the original scheduled interval and normal free slots hide private fragments. Can the CRM submit the operator's proposed start and handle `not_in_private_remainder`, or must it display live fragments before submission? If it needs to display them, agree with Agus on the authorized read projection and permission.
3. **Stale CRM actions.** Should these commands carry a precondition tied to what the operator saw, such as RES-04a's source-slot check and an outcome revision for correction, or should they use the freshly locked state under the current schema? This affects commands sent after rescheduling or repeated corrections from a stale tab. The transactional state and timing guards apply either way.

## Execution plan

1. **PR 1 — OPE-03 contracts and fixtures.** Translate missing request schemas from the existing OpenAPI to `packages/shared/src/contracts/bookings.ts` and reuse booking detail, event and problem shapes. Publish mock fixtures for success and refusals, including both outcomes and correction directions, premature transition, missing or blank reason, stale state, missing permission and a slot outside the remainder. Follow the [booking fixtures](../../../packages/shared/fixtures/bookings.examples.json) and coordinate common exports with RES-04a. Validate the new fixtures against Zod and OpenAPI.
2. **PR 2 — Bookings outcome writes and CLI-01 read.** Add outcome/correction use cases and owner persistence in `apps/api/src/modules/bookings/`. Reuse `TransactionRunner.runInTenant`, tenant-scoped adapters and one scope for all writes. Expose events through the existing history and counts through a Bookings read contract for CLI-01. Verify permissions with doubles and transitions, private occupancy, rollback and counts with PostgreSQL.
3. **PR 3 — Atomic remainder walk-ins.** Compose the coordinator in `apps/api/src/workflows/` using RES-01 and the integrated RES-02 claim preparation. Bookings owns containment and claim replacement. Use CLI-01 for customer identity and restrictions. Verify isolation, races and rollback in PostgreSQL, including preservation of walk-ins after corrections in both directions.
4. **PR 4 — Real CRM wiring.** Build the HTTP adapters against `configureHttp`, shared schemas and the existing problem filter. Use test composition until IAM-02 and PLT-01 can serve the routes. Enable the three commands with real authorization and replay. Verify the CLI-01 consumer and exercise the OPE-03 flow against the real API. Close this ExecPlan in the delivery PR after recording validation, and reconcile #94 after real integration.

Use the existing Nest composition and module graph. Keep application/domain code independent of Nest and Drizzle. Cross-owner collaboration uses module contracts, and transaction participants use the coordinator's scope. [Backend module reference](../../references/backend-module-reference.md) · [CON-01 transactions](../../design-docs/modules.md#62-transactions)

### Issue acceptance mapping

| Criterion from #94 or #31 | Planned change and evidence |
| --- | --- |
| Early completion and no-show retain private occupancy. Authorized CRM reuse without overlaps must be proven in PostgreSQL. | PR 2 closes the original claim and creates private occupancy. PR 3 splits the private claim on authorized reuse. Assert original history, persisted ranges, ordinary availability and exclusive acquisition. |
| A later correction never displaces the walk-in. | PR 2 limits corrections to booking status and history. PR 3 proves that both directions preserve the walk-in, active claim and remaining fragments. |
| Cover races and rollback of transitions. | PRs 2–3 use PostgreSQL with controlled concurrency and failures. PR 4 proves keyed retries with PLT-01. Payment-review exceptions from #31 remain in #134 and HOLD expiry remains in #95. |
| Provide contracts and fixtures for OPE-03. | PR 1 adopts CON-02 and supplies shared schemas and mock data. PR 4 proves the permission, timing, success and problem responses at the real CRM boundary. |
| Apply BR-RES-10–14/17, BR-CLI-06/07 and INV-DISP-05. | PRs 2–4 prove timing, manual close, reason and history, the no-show count, and current service/resource compatibility. BR-RES-14 payment actions follow #134. |

## Progress

- [x] Read #94 and the transfers from #31, verify the base and published contracts, and draft the ExecPlan.
- [ ] Resolve the open questions that affect implementation.
- [ ] Deliver PRs 1–4 and record evidence against the acceptance mapping.

## Validation

**Planning.** Verified UTF-8, relative links and anchors, referenced command and fixture paths, and `git diff --check`. Typecheck, lint, tests and builds belong to the implementation cuts.

**Required evidence for implementation**

- **Contracts and unit tests.** Build Shared and Database before filtered API commands. Run Shared `typecheck` and `build` with `pnpm --filter @agendoxa/shared` and check valid/invalid fixtures against Zod and OpenAPI. Run API `test`, `lint`, `typecheck` and `build` with `pnpm --filter @agendoxa/api`, plus `pnpm format:check` and `git diff --check`. Include the module graph and fixed-clock cases just before and exactly at both thresholds, bookings shorter than the no-show grace period, recording after end, and stale/ineligible sources. Verify history and counts crossing two in both directions, including third-party attendees, foreign tenants, valid cancellations and expiry.
- **PostgreSQL 18.** Use `pnpm db:test:up` with an isolated test project and `DATABASE_URL_TEST`, then `pnpm --filter @agendoxa/api test:integration`. Cover full reuse, one or two leftover fragments, empty tails, range overrun, new customers without a phone, closed/incompatible resources, `BLOCKED` acknowledgement and deposit refusal. Repeat successful reuse for both initial outcomes. Use transaction barriers for simultaneous outcomes, corrections, competing or disjoint walk-ins, correction vs. reuse, and outcome vs. cancel/reschedule once RES-04a writes land. Assert one winner for two requests for the same subrange and success for disjoint requests that remain eligible after the first split. Check ordinary availability and competing CRM/HOLD claims. Inject failures after fragment closure, booking/state changes and before history writes. Inspect committed booking, claim and event rows and confirm rollback of any new customer. If a schema change proves necessary, also run Database lint/typecheck/build, `pnpm db:check` and `pnpm test:db`.
- **HTTP and integration.** Run `pnpm --filter @agendoxa/api test:e2e`. Check permission separation, cookie/Origin/CSRF policy, two tenants and actors, success bodies, history refresh and targeted problems. With real IAM-02 and PLT-01 on PostgreSQL, verify one effect for concurrent same-key calls, replay of the original result, mismatched fingerprints and rollback retries. Exercise post-commit detail failure and refresh without repeating the effect. Record the CLI-01 indicator and OPE-03 integration results.

## Final implementation outcome

Implementation is pending. Record the integrated behavior, deviations, remaining work and validation evidence in the delivery PR, then move this file to `docs/exec-plans/completed/`.
