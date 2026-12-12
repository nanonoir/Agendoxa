# CAT-03 — Booking policies and resource assignment

## Objective

Deliver [CAT-03 #90](https://github.com/nanonoir/Agendoxa/issues/90), P0 in [EPIC-10](https://github.com/nanonoir/Agendoxa/issues/76). Authorized personnel can manage policies at tenant, service and resource scope, preview the effective value and source of each field, and configure any-resource assignment. CRM and WhatsApp booking commands use the same policy lookup before acquiring occupancy.

| #90 acceptance criterion | Change and evidence |
| --- | --- |
| Inheritance and overrides are tested | Build the field resolver and a scoped reader over REP-02 storage. Test mixed sources, nulls, explicit zeros, disabled deposits, override deletion and tenant isolation through the private HTTP contract and PostgreSQL. |
| A no-deposit booking cannot bypass a required deposit | Replace the policy inputs to the RES-01 preparation callback with a catalog read in its booking transaction. Give RES-05 the same read for HOLD and confirmation. A required deposit yields `deposit_required` before a new claim, confirmation or success event. Prove this with stored policy rows and a concurrent policy edit. |
| CFG-04 has contracts and fixtures | Deliver Zod, OpenAPI and reproducible fixtures first under T-6. Check the actual mock and web client against them and agree on the differences before switching CFG-04 to live writes. |

## Context

- The planning branch starts at `origin/develop` commit `1a738e0`. [CAT-01 #165](https://github.com/nanonoir/Agendoxa/pull/165) added guarded catalog mutations. [RES-01 #164](https://github.com/nanonoir/Agendoxa/pull/164) merged as `5e96154`. Its [CRM coordinator](../../../apps/api/src/workflows/application/use-cases/create-prepared-crm-booking.ts) still receives policy facts from a caller callback. Its [ExecPlan](res-31-atomic-booking-writes.md) tracks the remaining integration.
- Read the [#90 issue](https://github.com/nanonoir/Agendoxa/issues/90) and [roadmap](../../references/roadmap.md), then the [UC-03 rules](../../product-specs/uc-03/business-rules.md) and [invariants](../../product-specs/uc-03/invariants.md), [CON-02 §7.3](../../design-docs/api-contracts.md#73-catalog-services-resources-compatibility-and-policies) and [§11.2](../../design-docs/api-contracts.md#112-next-contract-increment), [ERD DM-06](../../design-docs/erd.md), [REP-02 T-05](../../design-docs/rep-02-core-persistence.md#t-05-calendar-and-policy-subset), the [policy schema](../../../packages/database/src/schema/availability.ts) and [tenant assignment fields](../../../packages/database/src/schema/identity.ts), [TD-03](../tech-debt-tracker.md) and the [backend module reference](../../references/backend-module-reference.md).
- [CFG-04 #169](https://github.com/nanonoir/Agendoxa/pull/169) merged as `fad3f6b`. [AGT-02 I8/I9](agt-02-authorized-agent-tools.md) needs real catalog and booking facades. Its dependency notes predate the RES-01 merge. [CAT-02 #191](https://github.com/nanonoir/Agendoxa/pull/191) is editing the catalog module in parallel.

## Scope and dependencies

- Deliver catalog policy CRUD, effective reads and the narrow assignment settings access used by bookings. Wire the RES-01 policy participant independently of the CRM HTTP rollout. Give [RES-02 #91](https://github.com/nanonoir/Agendoxa/issues/91) and [RES-05 #95](https://github.com/nanonoir/Agendoxa/issues/95) the scoped contracts and test the handoff. RES-02 owns slot search, candidate selection and rotation advancement. RES-05 owns the HOLD lifecycle and expiry. Payment collection, verified allocations, Admin deposit exceptions, cancellation and rescheduling behavior, reminder delivery and customer-facing tool changes are separate deliveries.
- CAT-01 and [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74) supply the existing tenant guard, catalog selection checks and platform error mapping. Start shared contracts, domain, PostgreSQL persistence, internal integration and isolated HTTP tests with BEF-04 doubles. Keep the private controllers out of the default application routes until [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81) supplies the real active membership and permission checks, with real session and CSRF protection. Repeat the endpoint tests with two tenants, two users and revoked access before live wiring.
- [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85) gates live keyed `POST /bookings` and replay tests in RES-01. CAT-03 uses GET, replacement PUT and DELETE under API-DM-10/11. Repeating a PUT or DELETE converges on the same state, and those endpoints require no idempotency key. Shared `idempotencyKeySchema` and `instantSchema` remain with the booking transport where they apply. CAT-03 uses the existing UUID, money and problem schemas.

## Decisions

### Effective fields

Resolve each field independently under BR-SEN-02 and ERD DM-06. A missing row or a null override field inherits. The first valid value wins in resource > service > tenant order. For the two tenant-only policy fields, start at tenant. A missing or null tenant field uses the §7.3 fallback with source `DEFAULT`. An explicit value equal to the fallback still records its actual source. The possible sources are `RESOURCE`, `SERVICE`, `TENANT` and `DEFAULT`. Scope targets and the three partial unique indexes already exist.

| Field | Storage | Allowed explicit values and scope | Fallback and meaning |
| --- | --- | --- | --- |
| `noticeMinutes` | `notice` | Nonnegative integer at any scope. Zero is explicit. | 600 minutes per BR-CAN-01. Stored as the booking notice snapshot. The notice window governs late consequences. |
| `reminderLeadMinutes` | `reminder_lead` | Nonnegative integer at any scope. Zero means at the start if reminder delivery is introduced. | `null` means no reminder scheduled under the current CON-02 proposal. CAT-03 stores and resolves the field. |
| `deposit` | `deposit_mode` and `deposit_value` | Under BR-SEN-03, set `FIXED` at any scope with exact positive money or `PERCENTAGE` with an exact decimal from `0.01` through `100.00`. `{ mode: "DISABLED", value: null }` explicitly disables an inherited deposit requirement. Resolve mode and value together. | `DISABLED` with `value: null` and source `DEFAULT` per the CON-02 proposal. A whole field of `null` inherits, including on a resource with a service-level deposit. |
| `depositRefundPolicy` | `deposit_refund_policy` | `NO_MONEY_BACK` or `REFUND_POSSIBLE` at any scope. Resolved independently of the deposit. | `null` means unconfigured. The result may carry a refund policy when the effective deposit is disabled. |
| `rescheduleLimit` | `reschedule_limit` | Nonnegative integer at any scope. Zero permits zero reschedules. | `null` at tenant/default means unlimited. With an inherited limit configured, an override can inherit or set a count. §7.3 supplies no explicit unlimited override. |
| `bookingLeadMinutes` | `booking_lead` | Tenant only. Nonnegative integer. | 0 minutes per BR-DISP-09. A start before the trusted clock is always refused. A start exactly at the lead threshold passes this check. |
| `futureBookingLimit` | `future_booking_limit` | Tenant only. Positive integer. | `null` turns the cap off. Under BR-CLI-10, bookings atomically count the requester's future occupying bookings in this tenant, including third-party bookings, active HOLDs, confirmed bookings, and occupying review, correction or partial-deposit wait states as those flows become available. Cancelled, expired, completed, no-show and released bookings are excluded. Rescheduling excludes the booking being moved. |

BR-DISP-05 assignment is a separate tenant-only setting. `tenants.resource_assignment_mode` defaults to `PREFERENCE_ORDER` and also accepts `ROTATION`. The same-tenant `resource_rotation_cursor` is nullable and internal. It has no bearing on policy precedence.

### Internal contracts and transaction boundaries

- Publish `EffectiveBookingPolicyReader` and its injection token in `apps/api/src/modules/catalog/contracts/`. The plain TypeScript operation is `read(scope: TransactionScope, input: { tenantId, serviceId, resourceId })`. The caller passes its verified tenant and a concrete pair. Return a discriminated result with either the pair, the seven effective values and their seven sources, or a typed selection failure using CAT-01's `not_found`, `inactive_service`, `inactive_resource` and `incompatible_resource` reasons. Missing and foreign IDs share `not_found`. A missing policy row for a valid pair uses inheritance. Malformed stored deposit configuration fails closed.
- Catalog owns policy storage and the pure per-field resolver. The scoped persistence adapter uses existing `tenantTransactionOf(scope, tenantId)` and filters targets and all policy rows by tenant. Participants open no nested transaction and use no pooled fallback. Live writes use `runInTenant` after authorization, covering target validation and upsert/delete under the same guard. Advisory HTTP preview reuses the resolver and reads the pair, compatibility and applicable rows from one tenant-scoped database snapshot. It acquires no occupancy.
- In RES-01, inject the reader into `CreatePreparedCrmBooking`. Within its existing `runInTenant`, read the policy for the concrete pair before occupancy. Remove `depositRequired`, `bookingLeadMinutes` and `futureBookingLimit` from `CrmBookingPreparation`. Populate the notice and refund-policy snapshots from the effective result. Preserve other preparation responsibilities until their owners are wired. Keep the `FULL_PREPAYMENT` restriction an independent gate even if the policy deposit is disabled. A fixed or percentage rule takes the existing `deposit_required` path, exposed as `422 rule_violation` when the CRM POST goes live. Failed attempts leave no booking, claim or creation event. Keep existing confirmed bookings and their snapshots when policies change.
- In RES-02, advisory search can apply the tenant lead threshold and read candidate policy under the verified tenant and resource scope. Bookings owns the assignment meaning ([MOD-DM-06](../../design-docs/modules.md#mod-dm-06-shared-rows-have-one-row-owner-and-named-field-owners)). Tenants alone reads and writes the row through a narrow scope-aware settings contract. Expose `read(scope, { tenantId })` returning `{ mode, rotationCursorResourceId }`, and a guarded `setMode` for the settings operation. RES-02 adds guarded cursor advancement when implementing claims. Under the same booking scope, recheck compatibility, channel scope, windows, policy and occupancy for the actual candidate. An explicit resource bypasses automatic selection. The proposed RES-02 behavior is to sort preference order ascending with nulls last and UUID as the tie-breaker. For rotation, use a stable UUID order of active compatible resources within the authorized scope, skip unavailable candidates and wrap. Start at the first eligible resource when the cursor is missing or outside that order, and preserve the cursor when switching modes. Advance it only with a committed automatic rotation claim in the same transaction. Preview, refusal, rollback and replay leave it unchanged. RES-02 #91 owns the final ordering, missing or invalid cursor behavior and mode changes.
- In RES-05, read on the initiating scope before HOLD acquisition and before confirming an eligible HOLD. The no-deposit path returns a typed refusal for any applicable deposit or `FULL_PREPAYMENT` and leaves escalation to the caller. A new refusal creates neither an artificial payment state nor a success notice. If a policy change makes a deposit required after a valid HOLD, refuse confirmation without a deposit and let the existing HOLD expire normally, per the roadmap DoD. Agreed terms of an already confirmed booking stay snapshotted.
- AGT-02 uses these facades through RES-02/RES-05 and existing authorized tool entry points. Verified connection context supplies tenant, requester and permitted resource scope. The model supplies neither authority nor policy inputs. Reuse the existing customer-safe refusal/projection and handoff, with no CRM source metadata, settings writes or private HTTP calls in the tool. Track catalog discovery and other I8/I9 dependencies in AGT-02.

### TD-03 and migration ordering

Reject zero in shared schemas, in domain writes and when decoding legacy records for booking. Close TD-03 with a forward PostgreSQL migration before exposing real policy writes. Tighten the check to accept only inherited `NULL/NULL`, disabled `DISABLED/NULL`, fixed with a present finite amount greater than zero, or percentage with a present finite amount greater than zero and at most 100. Use explicit NULL checks so PostgreSQL cannot accept an unknown CHECK result for a malformed pair. The existing finite-value constraint remains. Policy CRUD and assignment need no new columns.

Preflight existing policies for zero or inconsistent mode/value pairs on a populated database. Healthy databases require no data backfill. If invalid rows exist, agree on a correction that preserves the owner's policy intent before validating the migration. Zero must never be converted silently to `DISABLED` or inheritance. Exercise both a fresh install and an upgrade, including a legacy invalid row and a valid disabled/inherited pair. Update TD-03 when the storage constraint is verified.

Develop includes CAT-02 `0007_availability-history` ([#199](https://github.com/nanonoir/Agendoxa/pull/199)). [TD-03 #203](https://github.com/nanonoir/Agendoxa/pull/203) and [PLT-01 #194](https://github.com/nanonoir/Agendoxa/pull/194) both propose `0008`. Reconfirm the numbers when generating the migrations and check [T-5](../../references/roadmap.md), PLT-01 and CLI-01 under the [parallel schema guide](../../../packages/database/README.md#cambios-de-esquema-en-paralelo). Refresh `origin/develop` before preparing SQL, snapshot and journal. Check next `idx`, strictly increasing `when` and the snapshot's `prevId`. Regenerate only unpublished work on a discardable database. Keep published migrations immutable. The contracts and scoped reader can proceed while the migration order is settled.

## Execution plan

### PR 1 — HTTP contracts and fixtures (T-6)

Publish shared Zod schemas in the existing catalog contract surface, export them from `packages/shared/src/index.ts`, synchronize CON-02 and its [OpenAPI spec](../../design-docs/api-contracts.openapi.yaml), and publish fixtures in `packages/shared/fixtures/`. Paths below are relative to `/api/v1/tenants/{tenantId}`.

| Operation | Contract |
| --- | --- |
| GET `/booking-policies` | `200 { items: BookingPolicy[] }`. Return only stored rows, with stable ordering by scope and target. Each item has `id`, `scope`, nullable `serviceId` and `resourceId`, and scope-specific `fields`. A new tenant can have no stored policy row. |
| PUT `/booking-policies/tenant` | Strict complete `TenantPolicyFields` body, including both tenant-only fields. Upsert and return the stored `BookingPolicy` at `200`. |
| PUT `/booking-policies/services/{serviceId}` and `/booking-policies/resources/{resourceId}` | Strict complete `OverridePolicyFields` body. Reject tenant-only fields even when null. Upsert and return the stored `BookingPolicy` at `200`. |
| DELETE at either override URL | `204` with no body. All fields inherit again for that target. Repeated deletion of an existing tenant-owned target remains `204`. Missing or foreign target returns `404`. |
| GET `/booking-policies/effective?serviceId&resourceId` | Two required UUIDs. `200 EffectiveBookingPolicy` with both IDs, seven resolved fields and `sources` keyed by field. Invalid input returns `400`. Missing, inactive or incompatible selection returns `404` for the administrative preview, consistent with how CFG-04 selects compatible resources. Booking commands retain their typed selection errors. |
| GET and PUT `/settings/resource-assignment` | `200 { mode }`. PUT requires the same strict body with either enum value. Document GET and PUT in CON-02 §7.3 and §11.2. GET matches the CFG-04 reader. Keep the cursor private. |

Use `schedule.view` for reads and `policies.manage` for writes, including assignment. IAM-02 confirms the final permission key under API-Q-02. Require a session on private routes and CSRF for writes. Reuse `parseRequest` and RFC 9457 problem responses. Cover `400 validation`, `401 session_required`, `403 missing_permission`, `404 not_found` and `409 resource_busy` for guarded write timeouts. Private responses use `no-store`. Align numeric limits with the mock and database (integer maximum 2,147,483,647 and exact money scale). Model the stored scope and deposit variants strictly in both Zod and OpenAPI.

**CFG-04 handoff.** The [mock](../../../apps/web/scripts/mock-booking-policies.mjs), [validators](../../../apps/web/src/lib/api/policy-contract.mjs) and [web client](../../../apps/web/src/lib/api/mock-booking-policies.ts) already agree with the proposed paths, full replacement bodies, nullable fields, deposit strings, effective sources and assignment `{ mode }`. Publish fixture cases for no stored tenant policy, inheritance across all three scopes, explicit disable, required fixed/percentage deposits, both assignment modes and authorization errors. Validate the examples against Zod and OpenAPI, and let the mock consume the shared fixtures and schemas for the common shape.

Review these differences with Nuria during the CFG-04 handoff.

- The demo always seeds a tenant policy, blocks changes to deposit/refund fields with `409 state_changed` and refuses override DELETE. CON-02 keeps complete replacement PUT with last-write-wins and defines DELETE to restore inheritance. CFG-04 keeps deposit/refund controls read-only in the no-deposit increment. A stale complete form can overwrite newer fields. Track an `expectedRevision` precondition for the first deposit editor, following [API-DM-18](../../design-docs/api-contracts.md#api-dm-18-money-operations-rely-on-state-guards-and-caps-the-cash-close-and-adjustments-add-a-revision-precondition).
- The demo bypasses the real session, CSRF and permission checks. Move the web client to the live transport only after the IAM gate, and verify both editable and read-only cases. Record any agreed differences in CON-02/OpenAPI and the fixture handoff.

### PR 2 — Scoped policy reader and RES-01 handoff

This cut builds on the merged [policy contracts #192](https://github.com/nanonoir/Agendoxa/pull/192) and [CRM windows wiring #202](https://github.com/nanonoir/Agendoxa/pull/202). `CatalogModule` exports the [reader token](../../../apps/api/src/modules/catalog/contracts/effective-booking-policy-reader.ts). The reader checks the concrete service and resource through CAT-01, reads only those policy layers on the caller's tenant scope, and resolves the seven fields with their sources. The adapter rejects an invalid stored deposit pair before it can become an effective value.

The [CRM coordinator](../../../apps/api/src/workflows/application/use-cases/create-prepared-crm-booking.ts) reads the effective policy within its existing transaction, applies the deposit, lead time and requester cap, and supplies the notice and refund snapshots to Bookings. `FULL_PREPAYMENT` remains an independent refusal. The contract is available to RES-02, RES-05 and AGT-02 as those owners wire their use cases.

### PR 3 — Deposit constraint

Implement TD-03 and its upgrade path once the migration sequence is agreed. Verify the check against direct SQL writes, test seed and valid legacy data, and record the result in the debt tracker.

### PR 4 — Policy administration and assignment settings

Add tenant-scoped list and preview, guarded PUT/DELETE with the existing partial indexes and stable policy IDs, and the bookings-owned assignment settings use case over the tenants-owned adapter. Test the controllers in an isolated Nest app with the project doubles. Verify policy writes, assignment updates and claim-side readers use the same tenant lock. Assignment read/write and policy CRUD may be separate small PRs if their review differs.

### PR 5 — Real integration and closure

Wire the private routes after IAM-02 and validate live CFG-04 against PostgreSQL with Nuria. Confirm the CRM no-deposit route rejects stored deposit requirements once RES-01's IAM-02 and PLT-01 HTTP wiring lands. Verify the RES-02/05 and AGT-02 handoffs with real facades as those flows become available. Keep the issue open while an acceptance criterion is only demonstrated through a substitute for the affected dependency.

### Project delivery workflow

Follow [CONTRIBUTING](../../../CONTRIBUTING.md), the [PR template](../../../.github/PULL_REQUEST_TEMPLATE.md) and the [roadmap DoD](../../references/roadmap.md#8-definición-de-terminado-del-incremento). Use small PRs into `develop` with `Refs #90` for partial delivery, a scope and validation record, and pending integrations called out explicitly. The contracts-first precedent is [CLI-01 #166](https://github.com/nanonoir/Agendoxa/pull/166). The guarded core with routes held back is the [CAT-01 #165](https://github.com/nanonoir/Agendoxa/pull/165) and [RES-01 #164](https://github.com/nanonoir/Agendoxa/pull/164) pattern.

Treat shared HTTP and in-process contracts, catalog composition and migration ordering as [DOC-03 level 2](../../design-docs/governance.md#1-niveles-de-decisión). Communicate the actual overlaps and integration order to Nuria (CFG-04), the CAT-02 owner and Nahuel (IAM, PLT and AGT-02) in the related issue or PR. Use the repo's focused local checks for task PRs because CI runs on promotion PRs to `staging` and `main`. Obtain another contributor's approval and address blocking findings before integration. Record the outcome and move this plan to `completed/` in the final delivery PR. Verify the merge and update the issue and Project only when real integration satisfies the DoD.

### Open product question

- What rule should apply to percentage deposits for a zero-price service once collection is available? In this increment the booking flow rejects that combination.

## Progress

- [x] Review #90, its required sources, the current repository delivery workflow and the adjacent merged and parallel work.
- [x] Approve the plan and record the decisions on permissions, CFG-04 replacement writes, HOLD confirmation, assignment and migration order.
- [x] Publish the T-6 contracts, shared fixtures and CFG-04 mock alignment in [#192](https://github.com/nanonoir/Agendoxa/pull/192).
- [ ] Coordinate live CFG-04 integration with Nuria.
- [x] Implement the scoped reader and connect it to CRM booking creation for draft review.
- [x] Land the TD-03 constraint in `0008_booking-policy-deposit-rule`.
- [x] Implement policy administration and assignment settings with real IAM, PLT-01 and the live CFG-04 client.

## Validation

The planning stage verified UTF-8/LF, relative links and anchors, repository commands, acceptance coverage and the staged diff.

PR 1 passed shared lint, typecheck and build, API lint and typecheck, and 519 API unit tests. The CFG-04 mock test passed after the shared build. Zod and OpenAPI agreed on all 12 fixture entries and 47 total checks (27 accepted and 20 rejected). Redocly 2.78.0 reported zero errors and the existing info-license warning. Scoped Prettier and git diff --check passed. PostgreSQL, live HTTP and browser integration belong to the subsequent cuts.

PR 2 passed shared, database and API lint, typecheck and build, plus 575 API unit tests, 16 HTTP E2E tests, 97 database tests and 123 API PostgreSQL integration tests in isolated Compose. PostgreSQL verified stored fixed and percentage refusals, exact lead time, the requester cap and both lock orders between a policy edit and booking creation. It also checked invalid tenant scopes and preservation of the winning booking's snapshots. Scoped Prettier included the outbound persistence adapters. Live HTTP authorization and CFG-04 integration are pending.

The private HTTP integration covers delegation, session, Origin and CSRF, replay, cross-tenant targets, restoring inheritance and preserving the rotation cursor. It also verifies that a saved lead time filters free slots and rejects early bookings, and that a saved deposit requirement refuses CRM creation until a compatible override disables it. Chromium against the real API and isolated PostgreSQL verified base and service edits, effective sources, assignment changes and read-only access. After CLI-01 took `0026`, this cut regenerated the policy permission as `0027`. An isolated PostgreSQL upgrade from `0025` through both migrations preserved seeded policies and customers and a restriction written after `0026`. Reapplying the migration chain preserved the same permission and history.

| Cut | Checks planned |
| --- | --- |
| Contracts | Shared lint, typecheck and build. Lint OpenAPI with the Redocly workflow used by CLI-01, and check positive and negative fixture parity with Zod and OpenAPI. Run `node --test apps/web/scripts/mock-booking-policies.test.mjs` after building shared, and use the documented CFG-04 mock to verify preview and round-trip writes. |
| Resolver and booking | API lint, typecheck, build and targeted Vitest for catalog, the CRM coordinator and the module graph. Cover missing/all-null rows, mixed per-field origins, 0 versus null, explicit disable over a required deposit, inheritance restored after deletion, valid `0.01` and maximum fixed amounts, `0.01` and `100.00` percentages, invalid `0.00`, `100.01` percent and mismatched modes/values, exact lead boundary and one millisecond below it, and a policy/refund edit leaving prior snapshots intact. |
| Persistence and races | Run `pnpm db:check`, migrate and seed an existing disposable database, and run `pnpm db:test:up`, `pnpm test:db` and `pnpm --filter @agendoxa/api test:integration` against isolated PostgreSQL. A committed policy edit first must affect the waiting booking. A booking committed first must retain its snapshots after the waiting edit. Exercise rollback, concurrent scope upserts, foreign targets, mismatched/expired scopes, and progress on a different tenant while one tenant is locked. Verify cap counting at and below the limit by requester, including third-party bookings and expired HOLD cleanup with RES-05. |
| HTTP and consumers | Run affected Supertest E2E, web lint, typecheck and build, and CFG-04 browser checks with real IAM after wiring. Verify forged tenant/actor fields, cross-tenant IDs, revoked membership, CSRF, missing permission and repeat PUT/DELETE. In RES-02/05, exercise tied preferences, explicit resource, rotation wraparound and stale cursor, two competing automatic claims, cursor rollback, scoped WhatsApp selection, and no HOLD or confirmation bypass. Verify PLT-01 replay through the CRM POST in RES-01. |

## Final implementation outcome

CFG-04 uses the private API for policy configuration, effective previews and the resource assignment mode. Reads require `schedule.view`. Writes require the delegable `policies.manage` permission, added by `0027_policies-manage-permission`, and run under the tenant guard with PLT-01 replay. A mode change preserves the rotation cursor. The no-deposit booking path and free-slot search use the same stored policy resolver as the preview. CFG-04 retains the development mock and displays deposit and refund terms as read-only. Team review and coordination with CFG-04 are pending.
