# CLI-01 · Customers, identity, and restrictions

**Status** Active · **Issue** [#96](https://github.com/nanonoir/Agendoxa/issues/96) · **Priority** P0 · **Epic** [EPIC-10 #76](https://github.com/nanonoir/Agendoxa/issues/76)

## Objective

Manage CRM customers per tenant and resolve WhatsApp requesters under T-2. The booking backend enforces restrictions, and the CRM shows restriction history and indicators. Publish contracts, fixtures, and doubles first for OPE-04 and AGT-02.

| #96 acceptance criterion | Change and expected evidence |
|---|---|
| The same phone number in two tenants means two independent customers (BR-CLI-02). | Reuse tenant-local phone uniqueness and scope every read, write, and reference to the validated tenant. Reproduce EJ-03 on PostgreSQL with the same E.164 number in A and B and history and a block only in A. Exercise foreign customer IDs over HTTP. |
| `BLOCKED` prevents WhatsApp bookings, and the CRM shows the BR-CLI-09 warning. | Check the restriction in the RES-01/05 transaction that admits or confirms a booking. Verify WhatsApp rejection without new occupancy or disclosure of internal labels. OPE-04 shows the restriction and OPE-02 prompts for acknowledgement at booking creation. With `bookings.create` and `acknowledgeBlockedCustomer: true`, record `blockedException` and the actor when the remaining booking rules pass. Without acknowledgement, return `422 customer_blocked_requires_acknowledgement`. |
| Verifiable identities are deduplicated and names never link customers. | Within a tenant, link a verified E.164 phone to the existing customer with that phone, including a CRM-entered contact. Reuse the stored customer for a sender already linked to a conversation. Test repeated delivery, cross-connection convergence, conflicting evidence against an existing link, homonyms, identical opaque IDs in different scopes, and different tenants. |
| Contracts and mocks for OPE-04 (#100) and AGT-02 (#119). | Publish Zod, OpenAPI and fixtures for the CRM and an in-process identity double for AGT-02. Validate the same HTTP examples against both schemas and exercise the mock scenarios. |

## Context

- Sources in reading order are [issue #96 and its comment](https://github.com/nanonoir/Agendoxa/issues/96#issuecomment-7490379257), the [roadmap (CLI-01, T-2, T-5 and T-6)](../../references/roadmap.md), [UC-03 BR-CLI-01–12](../../product-specs/uc-03/business-rules.md) and its [invariants](../../product-specs/uc-03/invariants.md), [CON-02 §7.6](../../design-docs/api-contracts.md#76-customers-customers-restrictions-and-incidents), the [customer schema](../../../packages/database/src/schema/customers.ts), and the [backend module reference](../../references/backend-module-reference.md).
- The branch starts at `origin/develop` commit `b230997`. `customers` already has nullable names and E.164 phones, a partial unique index on `(tenant_id, phone)`, notice preferences and deletion status. The [booking schema](../../../packages/database/src/schema/bookings.ts) already has the tenant-scoped requester reference, `NO_SHOW`, `blockedException`, the creation actor and `BookingEvent.lateChangeKind`.
- [CON-01](../../design-docs/modules.md) gives `customers` ownership of customer and restriction data and `bookings` ownership of bookings and events. [OpenAPI](../../design-docs/api-contracts.openapi.yaml) already defines the customer paths.

## Scope

- CRM list, search, create, detail and update. CRM creation requires a name and accepts an optional phone. An update can add a phone if none is set. Expose the current restriction, its history and derived indicators. Booking history comes from `GET /bookings?customerId=…` in [RES-03 #92](https://github.com/nanonoir/Agendoxa/issues/92).
- WhatsApp requester resolution from the authenticated sender. Keep the requester separate from the attendee and reuse the captured requester name (BR-CLI-03/11). `FULL_PREPAYMENT` requires 100% verified and allocated. The increment without payments refuses confirmation and uses `deposit_required` on the CRM booking path. The Admin payment exception belongs to the deferred payment flow.
- G-4 defers notice preference changes. Existing preference and deletion fields remain readable, and DAT-01 owns the deletion procedure. Manual customer linking and `CustomerIdentity` are deferred. `CustomerIncident` is documented in CON-02 §7.6 and deferred to a separate delivery gated by API-Q-19. Its schemas, paths and fixtures are outside this delivery. BR-CLI-10 is enforced atomically by Reservations under its booking policy.

### Dependencies and doubles

| Dependency | Work with doubles | Real integration |
|---|---|---|
| [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74) | Use `RecordingTransactionRunner` in isolated tests. | Code is on `develop` via #136–#138. PRs #164 and #165 have exercised writes on PostgreSQL. Writes and integration tests can proceed. Confirm closure of #74 and reuse `TRANSACTION_RUNNER` and `transactionOf(scope)`. |
| [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81) | Exercise HTTP with BEF-04 `memberContext` and `FakePermissionChecker` overrides. | Resolve session, active membership, actor and effective permissions per request before enabling CRM routes in the normal app. |
| [MSG-01 #110](https://github.com/nanonoir/Agendoxa/issues/110) | PR 1 doubles model the identity rule below using [MSG-02's `ExternalSenderIdentity`](../../../apps/api/src/modules/messaging/application/ports/messaging-transport.port.ts) with optional `verifiedPhoneE164`. | Confirm the T-2 interpretation with Messaging and exercise actual sender evidence and durable intake in 4c. [ADR-0002](../../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md) and [ADR-0003](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md) remain `Proposed`. |
| [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85) and Reservations | Contract and mock the `Idempotency-Key` header, CRM problems, and the booking indicator read. | PLT-01 owns replay. Integrate booking writes with RES-01/05 and the indicator facts with RES-04a/04b. |

## Execution plan

### PR 1 · Contracts and mocks (T-6)

Publish portable Zod schemas from `packages/shared/src/contracts/customers.ts` and aligned OpenAPI examples backed by fixtures in `packages/shared/fixtures/`. The CRM routes start at `/api/v1/tenants/{tenantId}`.

| Operations | Contract and fixtures for OPE-04 |
|---|---|
| `listCustomers` | `GET /customers`, `schedule.view`, name fragment or `+` phone prefix, opaque cursor and limit 1–100 (default 25). Return `CustomerPage` with `CustomerSummary` items and nullable `nextCursor`. Cover populated, empty, search and subsequent pages. |
| `createCustomer`, `getCustomer`, `updateCustomer` | `POST /customers` returns `201`, detail GET and PATCH return `200 CustomerDetail`. Writes require `customers.manage`, reads `schedule.view`. Publish the name and phone inputs, nullable reads, derived `CustomerIndicators`, deletion and preference fields. Cover invalid E.164, `409 phone_already_registered` and `422 phone_change_not_supported`. |
| `listCustomerRestrictions`, `applyCustomerRestriction`, `removeCustomerRestriction` | GET and POST on `/{customerId}/restrictions`, and POST on `/{customerId}/restrictions/current/removal`, under `/customers`. `schedule.view` reads history newest first and `customers.restrict` applies/removes. Publish `RestrictionList`, `Restriction`, reason inputs, actor and effective dates, one active `BLOCKED` or `FULL_PREPAYMENT`, and `409 no_active_restriction`. |

- Document the three mutating POSTs' `Idempotency-Key` header. Preserve cookie, exact Origin and CSRF requirements, and CON-02 problem responses for validation, missing session, permissions and foreign tenant/customer. Supply fictional fixtures for the web mock, including restriction, indicator and error states. Verify contract parity and keep the CRM booking acknowledgement on the Reservations contract.
- Give AGT-02 an in-process double with repeat sender, verified-phone CRM match, cross-connection reuse, no-phone continuity, conflicting evidence and cross-tenant scenarios. Exercise the rule in Decisions. [CON-03](../../design-docs/integration-contracts.md) supplies authenticated context and customer-safe results. The tool-facing projection excludes restriction labels, indicators, actor and reasons. API-Q-10 is independent of PR 1.

### PR 2 · CRUD and read composition

Add customer use cases and adapters with explicit tenant scope, per-operation permissions, stable pagination and unique-phone conflict handling. Compose the reads above the owner modules. Follow CON-02 `responseComposition` for create and update: the owner command commits on its own, then the detail composition reads. If the read fails, return `500`. API-Q-06 makes no promise to replay the response. PLT-01 owns replay. Test with a booking-read double while integration is pending.

### PR 3 · Restrictions and migration

Persist and expose `CustomerRestriction`. Apply or replace within one transaction and close the active row on removal. Record actor and reason for each change. Exercise tenant isolation, rollback and competing writes. Give RES-01/05 a tenant-scoped restriction lookup within its booking transaction so WhatsApp `BLOCKED` and `FULL_PREPAYMENT` refusals apply before confirmation.

### PR 4 · Integrations by dependency

- **4a · CRM.** Wire IAM-02 and PLT-01, enable the routes, and prove membership and permission checks with two users and two tenants. Verify the warning and CRM booking exception with OPE-02 and RES-01.
- **4b · Indicators.** Derive `noShowCount` from current `NO_SHOW` bookings by requester, including bookings for someone else. Set `problematic` from two no-shows. Count executed customer-requested late cancellations and reschedules separately, once per change, using booking events. Verify corrections, history and exclusion of business-caused changes and retries.
- **4c · WhatsApp.** Implement the T-2 interpretation in Decisions through authenticated intake and `Conversation.customer_id`. Resolve/reuse the customer and persist the association atomically per tenant under the owner boundaries. Verify repeat delivery, verified-phone reuse, conflicting evidence, tenant isolation and real booking refusal.

Use `Refs #96` for partial deliveries. Collect evidence for all acceptance criteria before moving this plan to `completed/`.

### Migration and ordering

| Change | Treatment |
|---|---|
| `CustomerRestriction` | New table and enum with same-tenant composite foreign keys to customer and applying/removing memberships, reasons and effective dates. Partial unique index on `(tenant_id, customer_id)` for rows with `effective_to IS NULL`. Existing customers start with no active row. |
| CRM CRUD, indicators and CRM exception | Reuse the existing customer, booking and event fields. Calculate indicators on read. No columns or backfill are required. |
| WhatsApp identity | Reuse Messaging's `Conversation.customer_id` for durable continuity. CLI-01 adds no identity table or verification backfill. |

[PR #165](https://github.com/nanonoir/Agendoxa/pull/165) owns `0005_catalog-query-indexes`. Generate the restriction migration after #165 is integrated and after refreshing `origin/develop`. Use `0006` if it is still next in the journal. Coordinate any other migrations with Platform under T-5 and [the parallel schema guide](../../../packages/database/README.md#cambios-de-esquema-en-paralelo). Check `idx`, `prevId` and `when`, schema drift and PostgreSQL application on fresh and populated databases.

## Progress

- [x] Review the upstream sources and branch from updated `origin/develop`.
- [x] Incorporate the owner's decisions and translate this plan to English.
- [x] Prepare and validate PR 1 contracts and doubles (`e6ba5f1`, `920688a`).
- [ ] Review and integrate the contract handoff with OPE-04 and AGT-02.
- [ ] Deliver customer operations, restrictions, and the integrations with IAM, Messaging and Reservations.

## Decisions

- **T-2 interpretation to confirm with Messaging (#110).** Resolve by the existing `Conversation.customer_id` first. Without a stored link, a provider-verified E.164 number links to the existing customer with that number in the same tenant, including a number entered as a CRM contact. This preserves `(tenant_id, phone)` uniqueness and makes other connections converge on the same customer. With no verified phone, keep continuity through `Conversation.customer_id` within the sender's authenticated scope. Never use the display name as evidence.
- **Accepted risk.** An incorrect CRM phone can associate that customer record with a different person when the provider verifies that number. If a sender already linked to a customer provides verified evidence pointing to a different customer, retain the original link and histories and write a technical record free of personal data. Implement this in 4c and mirror it in the PR 1 doubles. Manual linking and `CustomerIdentity` stay deferred.
- **Restrictions and indicators.** Represent `NONE` with the absence of an active restriction. Record application and removal with an authorized actor and a reason. Indicators remain advisory.

### Open team proposal

- **API-Q-10.** Place read-only cross-owner compositions in `apps/api/src/compositions/`, above the owning modules. Keep them outside `workflows/`. The location awaits a team decision and does not gate PR 1.

## Validation

- Plan revision checks passed for local links, UTF-8 and `git diff --cached --check`.
- PR 1 verification passed for shared/API/web lint, typecheck and build, database build as an API dependency, and formatting on touched files. API suites passed with 209 unit tests and 12 E2E tests. The mock passed 21 HTTP checks covering listing, search, pagination, editing, restrictions and tenant isolation.
- Redocly 2.78.0 reported zero errors and the existing `info-license` warning. Ajv validated 24 fixtures, 15 matching OpenAPI examples and 9 Zod/OpenAPI boundary cases. PostgreSQL runtime checks and real Messaging and IAM verification belong to the implementation cuts.
- For implementation cuts, use the focused commands in [AGENTS.md](../../../AGENTS.md#focused-validation). Reuse database `db:check` and integration tests against PostgreSQL 18, customer contract E2E and the module graph check. Exercise retries, rollback, competing writes, A/B/A isolation and requester attribution.
- Close only after verifying all acceptance criteria with the real dependencies and the [Definition of Done](../../../CONTRIBUTING.md#definition-of-done). Record actual validation and the implementation outcome in this file.

## Final implementation outcome

Pending.
