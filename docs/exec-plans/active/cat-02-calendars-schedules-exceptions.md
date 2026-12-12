# CAT-02 — Calendars, schedules and exceptions

## Objective

Deliver the nine calendar operations in CON-02 §7.4 and one catalog reader for effective resource windows. CFG-03 can build against the shared contract, and booking commands can use current hours under their existing transaction guard. The reader supplies the same schedule to CRM and WhatsApp. Bookings combines it with compatibility, policy and claims. [CAT-02 #89](https://github.com/nanonoir/Agendoxa/issues/89) · [EPIC-10 #76](https://github.com/nanonoir/Agendoxa/issues/76) · [CON-02 §7.4](../../design-docs/api-contracts.md#74-catalog-calendars-hours-blocks-and-openings)

| Issue acceptance criterion | Planned change and evidence |
| --- | --- |
| BR-DISP-01 inheritance and BR-DISP-06 openings respect blocks and claims | Resolve weekly hours and exceptions in catalog. Prove inheritance, override, return to inheritance and block precedence with domain and PostgreSQL tests. Prove an unblocked opening can be booked by the same booking core used by both channels, and an occupying claim still prevents a second booking. |
| INV-DISP-08 authorization is recorded for blocks and openings | Require `availability.manage` and record the acting membership and timestamp on creation and logical deletion for both kinds. Test attribution, retention after membership deactivation and rejection without writes for a denied or foreign actor. |
| Timezone and day crossings are tested | Expand weekly wall-clock rules in the business's IANA zone. Keep exception and booking bounds as UTC instants. Test overnight rules, local date queries that cross UTC dates, and the DST gaps and folds specified below. |

## Context

- The branch started at `c2aaad3` and merged `origin/develop` at `1a738e0`. CAT-01 serializes catalog mutations through `runInTenant`. Reuse the shared millisecond `instantSchema` and `idempotencyKeySchema`. The base includes `0006_user-sessions` and the OPE-01 agenda contract. [Roadmap](../../references/roadmap.md) · [CAT-01 ExecPlan](cat-01-services-resources-compatibility.md) · [PR #189](https://github.com/nanonoir/Agendoxa/pull/189)
- RES-01 PR #164 is merged. The trusted `prepare(scope, context)` callback supplies `CrmBookingPreparation.openWindows`, passed through as `CrmOccupancyChecks.openWindows`. The coordinator computes the end after preparation. The integration reads the schedule for that exact interval within the reservation's existing scope. [RES-01 ExecPlan](res-31-atomic-booking-writes.md) · [PR #164](https://github.com/nanonoir/Agendoxa/pull/164)
- REP-02 supplies the calendar, rule and exception tables. Catalog owns them. Tenants owns the timezone. Bookings owns claim checks, booking history and any release intent. [UC-03 BR-DISP](../../product-specs/uc-03/business-rules.md#6-availability-disp) · [UC-03 availability invariants](../../product-specs/uc-03/invariants.md#3-availability-and-concurrency) · [ERD calendar structures](../../design-docs/erd.md#availabilitycalendar) · [Drizzle schema](../../../packages/database/src/schema/availability.ts) · [MOD-DM-05](../../design-docs/modules.md#mod-dm-05-catalog-supplies-windows-bookings-finds-free-slots) · [Backend module reference](../../references/backend-module-reference.md)

## Scope and dependencies

Implement catalog configuration, preview and the reservation read contract. Schedule changes preserve confirmed bookings and their claims. Waitlist matching, workers and automatic reevaluation or conflict resolution for existing bookings stay outside #89 (BR-DISP-08). RES-02 owns free slots and assignment, and CAT-03 owns policies. Publish fixtures for CFG-03 and the schedule/exception parts of the agenda for OPE-01. OPE-01 obtains free slots and reservation state through RES-02/03. [CFG-03 #105](https://github.com/nanonoir/Agendoxa/issues/105) · [OPE-01 #97](https://github.com/nanonoir/Agendoxa/issues/97) · [RES-02 #91](https://github.com/nanonoir/Agendoxa/issues/91) · [RES-03 #92](https://github.com/nanonoir/Agendoxa/issues/92)

| Dependency | Work and release condition |
| --- | --- |
| CAT-01 #88 / INF-01 #74 | CAT-01's tenant-guard pattern and INF-01's runner composition and problem mappings are in the base. Reuse them for real writes and verify the INF-01 gate with the owner before enabling writes. #74 is still open even though PRs #136–138 are in develop. |
| IAM-02 #81 | Build and test against the BEF-04 context and permission ports now. Register live tenant routes once the real session and active-membership resolution and per-operation permission checks are available. Re-run two-tenant HTTP tests with real identities, including revoked membership and permission on the next request. |
| PLT-01 #85 | All calendar writes use the platform replay implementation and a real actor scope. PUT and DELETE use keyed replay in addition to their idempotent effect. Verify replay, changed target or body conflicts, missing keys and tenant isolation. |
| RES-01 #31 | The write core and the real reader from [PR #199](https://github.com/nanonoir/Agendoxa/pull/199) are in develop. PR 4 rechecks windows in the booking transaction. Opening deletion checks active occupancy in a separate cut. |

Mocks live in tests or the web mock server. A review can happen with doubles. Closing #89 requires the integrated behavior and evidence under the [roadmap DoD](../../references/roadmap.md#8-definición-de-terminado-del-incremento) and [CONTRIBUTING](../../../CONTRIBUTING.md#definition-of-done). [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74) · [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81) · [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85)

## Decisions

### Effective windows

1. Read the tenant's IANA timezone through a tenants-owned port. Select the whole active resource calendar when it exists. Otherwise use the tenant calendar. An empty custom calendar or an unconfigured weekday has no regular hours. PUT creates an empty custom calendar and DELETE restores inheritance. CFG-03 must warn before creation that the resource will lose its regular hours until rules are added and will need its own extraordinary openings. [CON-02 §7.4](../../design-docs/api-contracts.md#74-catalog-calendars-hours-blocks-and-openings)
2. Treat weekly ranges as half-open local wall times. Map weekday names to the stored `0..6` convention (Sunday `0`). Require `startTime < endTime`, reject same-day overlaps and allow touching ranges. Split overnight hours across consecutive days, such as Friday `22:00–24:00` plus Saturday `00:00–02:00`. Only the end of a `WeeklyRules` entry accepts `24:00`. Normalize it to `00:00` on the next local date before conversion. Exceptions can span dates through their UTC instant bounds.
3. Expand rules date by date in the tenant zone. Resolve each bound to one UTC instant. A nonexistent local time maps to the first valid instant after the forward transition. A repeated time maps to its first occurrence. Drop a range when both bounds resolve to the same instant. For HTTP preview, resolve the start of the first local date and the start of the date after the last by the same policy. Advance dates by calendar days and measure booking duration in elapsed minutes. An invalid stored timezone is a configuration error.
4. Tenant `BLOCK` exceptions apply to every resource. Tenant `OPENING` exceptions apply only to resources that inherit. Resources with custom calendars use their own openings and blocks along with tenant blocks. Read active exceptions where `startAt < to` and `endAt > from`. Compute `(regular hours ∪ applicable openings) − applicable blocks`. Bookings applies active claims on top of this schedule.
5. Clip to the query, sort and merge overlapping and adjacent nonempty UTC windows, including split overnight pieces. A booking needs continuous coverage of its whole half-open interval. An end exactly at closing is valid. A start at closing, a one-millisecond gap or an end one millisecond past closing fails the check.

### Timezone implementation

Nahuel confirmed server-side Temporal. Pin `temporal-polyfill@1.0.9` in the API. Its npm package is about 1.02 MB unpacked, compared with about 2.98 MB for `@js-temporal/polyfill@0.5.1` before transitive dependencies. FullCalendar's release changelog tracks the Temporal specification and Test262 updates, and its current release is more recent. The API imports the bundled implementation from one domain module, `catalog/domain/timezone.ts`. That module is the only integration point for switching to native Temporal. [FullCalendar polyfill](https://github.com/fullcalendar/temporal-polyfill) · [FullCalendar changelog](https://github.com/fullcalendar/temporal-polyfill/blob/main/polyfill/CHANGELOG.md) · [JS Temporal polyfill](https://github.com/js-temporal/temporal-polyfill)

Use the earlier candidate when it round-trips to the requested wall time. For a nonexistent time, take the next transition from that earlier candidate. This snaps Santiago's skipped `00:30` to `01:00`. Temporal's `compatible` would shift by the whole gap to `01:30`. Preview bounds and recurring rules use the same conversion. [Temporal disambiguation](https://tc39.es/proposal-temporal/docs/timezone.html)

### Internal contract and transaction ownership

Publish a plain `EffectiveResourceWindowsReader` interface and injection token in `apps/api/src/modules/catalog/contracts/`. Its scoped operation is `read(scope: TransactionScope, input)`. Input has the validated `tenantId`, a concrete `resourceId` and finite millisecond-precision `Date` bounds `from < to`. Return a typed missing-resource outcome for a missing or foreign ID, or readonly `windows` of `{ startAt: Date, endAt: Date }`. A known closed resource returns an empty list. Compatibility and active-resource eligibility remain separate catalog checks. The caller supplies the same verified tenant to the runner and reader.

- The catalog adapter and the tenants timezone adapter use `tenantTransactionOf(scope, tenantId)` for all scoped reads. The reader uses the caller's transaction and guard. Its contract exposes neither Drizzle nor the CRM permission model. The test-only HTTP preview checks `schedule.view` before opening the tenant scope, then uses a local-date entry point on the same reader. Advisory RES-02 searches can reuse the domain calculation through a tenant-scoped read path. Booking commands re-read the schedule under the guard before any claim is written. [MOD-DM-08](../../design-docs/modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction) · [Runner contract](../../../apps/api/src/platform/transactions/transaction-runner.ts)
- In RES-01, the coordinator derives the end from the prepared duration. `CreateCrmBookingOccupancy` checks compatibility first and reads the actual `[startAt, endAt)` on the existing scope. A missing resource still gives the `not_found` selection error, and failed continuous coverage gives `outside_open_hours`. The active-claim exclusion still maps `23P01` to `409 slot_unavailable`. Booking, claim and event commit together. [RES-01 ExecPlan](res-31-atomic-booking-writes.md)
- RES-02 owns subtracting active claims, checking policies and service duration, filtering compatible resources and choosing a resource. Advisory searches create no claims and do not advance rotation. Availability checks in an actual assignment or booking use the scoped reader for the candidate resource inside the caller's transaction. Both channels use the same window contract. [RES-02 #91](https://github.com/nanonoir/Agendoxa/issues/91)
- RES-02 can adapt AGT-02's `AvailabilityReadPort` by resolving `FindFreeSlotsInput` local dates in the tenant timezone and expanding the requested resource selection to eligible concrete IDs. It combines effective UTC windows with service duration, policy and occupancy, then projects slots back to the agent's instant-string output. PR 1 publishes a scoped catalog double before the real reader. [AGT-02 ExecPlan](agt-02-authorized-agent-tools.md)

### Agenda handoff to OPE-01

`agendaExceptionSchema` extends the existing catalog `availabilityExceptionSchema` with `resourceId`. A resource ID places the exception on that resource. A null ID identifies the tenant calendar. Coordinate with OPE-01 #97 to fetch `GET /calendars` for the same tenant under `schedule.view` and join its active RESOURCE calendars to the agenda's resource IDs. Resources absent from that set inherit. Then show tenant blocks for all listed resources and tenant openings only on inheriting ones. If calendar lookup fails, leave tenant-opening placement unresolved rather than assuming inheritance. This reuses CFG-03's source and keeps the agenda payload unchanged. A future per-resource indicator could give the agenda both facts in one response if two reads prove insufficient. [OPE-01 #97](https://github.com/nanonoir/Agendoxa/issues/97) · [Agenda contract proposal](https://github.com/nanonoir/Agendoxa/commit/5c83e95)

### Mutations and exception deletion

- Follow CAT-01. Check permissions before taking the tenant guard and use the guarded scope for dependent reads and writes. Ensure an active resource calendar idempotently and replace the rules atomically. Deleting a resource calendar with active exceptions returns `409 calendar_has_exceptions`. Otherwise remove its rules and archive the calendar in one transaction, which restores inheritance and keeps the parent FK for removed exceptions. A later PUT creates a new empty calendar. Repeat deletion for a known resource with no active calendar is a no-op.
- For both `BLOCK` and `OPENING`, record `TenantContext.actor.membershipId` and the stored creation time. Keep the same-tenant membership FK, retain the author when the member is deactivated and reject caller-controlled tenant/actor fields. Coordinate administrative audit events with AUD-01 #87. A block can cover time that a confirmed booking already occupies. New bookings respect it, and the existing booking and claim are preserved.
- Logically delete both exception kinds by setting `removed_at` from the server clock and `removed_by_membership_id` from the verified actor in one update. Return `204`. Repeating DELETE for a removed exception in the same tenant returns `204` and preserves attribution. Missing or foreign IDs return `404`. Lists, effective windows and calendar conflict checks use active exceptions. Removal metadata stays internal.
- For an opening, a workflow coordinates catalog and bookings under the tenant guard. Catalog supplies the active exception interval and affected resource IDs. A resource opening affects only its resource. A tenant opening affects resources currently inheriting the tenant calendar. Bookings checks same-tenant `ACTIVE` claims for those resources, including active private remainders. An overlap (`claim.startAt < opening.endAt` and `claim.endAt > opening.startAt`) returns `409 opening_in_use` and leaves the opening active. Current overlap applies even if regular hours also cover the claim. Closed claims and intervals that merely touch allow removal.
- For a block, the guarded removal preserves existing bookings. Nahuel approved deferring the bookings-owned reevaluation intent with the waitlist under G-4. This deviates from CON-02 §7.4 and API-DM-24, which require recording the intent atomically even when there is no prior booking or round. Update CON-02 and record the follow-up with the PR that implements removal. [CON-02 §7.4](../../design-docs/api-contracts.md#74-catalog-calendars-hours-blocks-and-openings) · [CON-01 §6.3](../../design-docs/modules.md#63-events-and-durable-intents) · [Roadmap G-4](../../references/roadmap.md)

### Migration and numbering

- Existing tables cover calendar/rule/exception CRUD, single-calendar scope, positive exception ranges and same-tenant author attribution. PostgreSQL `time` already supports the end-of-day boundary with the existing `start_time < end_time` check. Verify insert and read-back of `24:00` against PostgreSQL 18. Keep whole-set overlap validation in the use case under the tenant guard. Add a tenant/calendar index for rule lookup and a tenant/calendar/start index for interval reads only if representative query plans justify either one. Account for both optional-calendar list scans and end-overlap filtering when measuring.
- Ensure a tenant calendar is created during onboarding. The current unique index enforces at most one, and the demo seed already creates one. Migration `0007` idempotently inserts an empty TENANT calendar for each tenant that lacks one and preserves existing calendars, rules and IDs. Coordinate future timezone changes with the same tenant-guard protocol.
- Add nullable `removed_at` (`timestamptz`) and `removed_by_membership_id` (UUID) to `availability_exceptions` in one CAT-02 migration. Use a restrictive FK from `(tenant_id, removed_by_membership_id)` to `tenant_memberships(tenant_id, id)` and a CHECK requiring both fields to be null or both to be present. Existing rows start active. Retain creation attribution and calendar references.
- In the same migration, add nullable `archived_at` to calendars for RESOURCE scope and narrow the resource unique index to active rows. The existing restrictive exception FK applies to removed rows too. Archiving the parent preserves their history while allowing a fresh active calendar. Operational calendar selection and rule writes exclude archives. The opening check uses the existing claim schema.
- CAT-02 uses `0007_availability-history` after `0006_user-sessions`. CAT-03 will take `0008` once this migration is integrated. Verify the next journal `idx`, increasing `when` and snapshot `prevId` against the integration base. Regenerate only unpublished work if branches collide. Verify a fresh database and an upgrade on populated PostgreSQL, including seed and schema drift. [Parallel schema guide](../../../packages/database/README.md#cambios-de-esquema-en-paralelo)

## Execution plan

### PR 1 — Publish T-6 contracts, fixtures and scoped reader interface

Extend `packages/shared/src/contracts/catalog.ts`, reuse the existing `availabilityExceptionSchema`, export through `packages/shared/src/index.ts` and update [OpenAPI](../../design-docs/api-contracts.openapi.yaml). Publish `packages/shared/fixtures/catalog-calendars.examples.json` for CFG-03 and OPE-01, plus `EffectiveResourceWindowsReader` and a scoped RES-02 test double. Use the existing CFG-03 wire shape and document differences with its completed mock in the PR body for Nuria. The mock and browser integration stay with CFG-03. [CFG-03 completed plan](../completed/cfg-03-calendar-settings.md)

All paths below are relative to `/api/v1/tenants/{tenantId}`. Reads require `schedule.view` and mutations require `availability.manage`. Publish shared problem details for validation (400), invalid session (401), missing permission or CSRF failures (403), missing tenant membership or foreign/missing records (404), and operation-specific conflicts. Use CRM session, origin/CSRF and cache conventions. Include the guarded-write `409 resource_busy` response where applicable.

| Method and path | Request and success | Fixture cases |
| --- | --- | --- |
| GET `/calendars` | `200 CalendarList` with scoped `Calendar` items. TENANT has `resourceId: null`. RESOURCE has a resource UUID. | Tenant calendar, custom calendar and an inherited resource identified by the absence of a custom calendar. |
| PUT `/resources/{resourceId}/calendar` | Bodyless. `201 Calendar` for a new empty calendar, `200 Calendar` on repeat. | Stable active ID, empty regular hours and the CFG-03 warning. |
| DELETE `/resources/{resourceId}/calendar` | `204` without a body, `409 calendar_has_exceptions` with active exceptions. | Both outcomes and restored inheritance when only removed exceptions remain. |
| GET / PUT `/calendars/{calendarId}/rules` | `200 WeeklyRules`. PUT takes the entire `{ rules }` list (max. 70). Only `endTime` accepts `24:00`. Invalid or overlapping rules return `400`. | Empty rules, split overnight, touching ranges and rejected overlaps, inverted bounds or `24:00` as start. |
| GET `/availability-exceptions` | Required UTC `from` and `to`, optional UUID `calendarId`. Return `200 AvailabilityExceptionList` with overlapping active records ordered by start and ID. | Scoped/unscoped results, removed exception excluded, empty overlap and invalid range. |
| POST `/availability-exceptions` | `CreateAvailabilityExceptionRequest` with calendar, kind, UTC bounds and optional nullable reason (max. 500). Require the shared key. `201 AvailabilityException` includes membership attribution and nullable reason. | Both kinds, forged actor and malformed/missing key (400), plus PLT-01 replay and both idempotency conflict reasons (409). |
| DELETE `/availability-exceptions/{exceptionId}` | `204` for logical removal, `409 opening_in_use` for overlapping active occupancy on an affected resource. | Both kinds removed, repeat `204`, active overlap and missing exception. |
| GET `/resources/{resourceId}/windows` | Required inclusive `from` and `to` **local dates** in the tenant timezone (same-day allowed, max. 31 days). `200 ResourceWindows` with UTC half-open windows. | Inherited, custom, empty, midnight and DST previews. Include an occupied opening that still appears in these schedule windows. |

Validate real dates, UUIDs, strict write bodies, range order and timestamp precision. Scope the end-time schema to `WeeklyRules` because the public profile also uses `WeeklyHours`. CFG-03 gets the timezone from tenant context or the business profile contract. Validate fixtures and examples against Zod and OpenAPI, and exercise cross-field overlap and ordering in Zod and HTTP. [T-6 and team lanes](../../references/roadmap.md) · [CFG-03 mock PR #168](https://github.com/nanonoir/Agendoxa/pull/168)

### PR 2 — Migration and effective-window reader

Add removal and archival fields, the scoped catalog adapter and the tenants-owned timezone lookup. Use the selected timezone implementation for expansion and keep union and subtraction in `catalog/domain/`. Export the reader token through `CatalogModule` and connect preview. Exercise the date fixtures, exception precedence and same-scope reads. Keep the reader usable by #164 and #91 independently of CRM HTTP exposure.

### PR 3 — Calendar and exception commands

Add catalog use cases and adapters for ensure/archive calendar, full-rule replacement and exception list/create. Reuse `findOverlappingWeeklyRuleIndexes` from `@agendoxa/shared` for overlap validation in the replacement use case under the tenant guard. The HTTP schema calls the same function. Exercise real persistence and the existing runner with permission and context doubles. Run HTTP contract tests with test-only registration until IAM-02 and PLT-01 are available for the respective routes.

### PR 4 — CRM booking windows wiring

Wire the RES-01 core to the catalog reader from PR 2. Remove `openWindows` from `CrmBookingPreparation` and `CrmOccupancyChecks`. Verify inheritance, openings, blocks, an empty custom calendar, millisecond closing boundaries and both lock orders for schedule changes and booking writes. CAT-03's second cut builds on this wiring and replaces the prepared policy fields.

### Follow-up — Attributed exception deletion

Add attributed logical removal and the cross-owner active-occupancy check for opening deletion. Update CON-02 §7.4 and API-DM-24 with the approved waitlist deferral for the block-removal intent.

### PR 5 — Live HTTP integration

Bind the tested endpoints to real tenant membership, permissions and session protection. Enable the exception POST with PLT-01 replay. Verify real authorization, attribution, isolation, conflicts and retries, and run the CFG-03 contract smoke flow. Record actual results and outcome before moving this file to `docs/exec-plans/completed/` in the delivering PR, following [PLANS.md](../../PLANS.md).

## Validation

| Layer | Cases to verify during implementation |
| --- | --- |
| Domain / timezone | Full-calendar inheritance, empty overrides and missing weekdays, tenant openings for inheritors only, tenant blocks on both scopes, resource-only openings and blocks, and multiple blocks splitting a window. Cover overnight adjacency, weekday and year rollover, exact midnight, process timezone independence, and 31 versus 32 inclusive dates. |
| HTTP / contracts | All nine operations, Zod/OpenAPI fixture parity, invalid dates and intervals, timestamp format and precision, CFG-03 warning and overnight edit/reload. Check missing and foreign IDs, status distinctions, active-only lists and previews, and repeat DELETE retaining the original remover. |
| PostgreSQL / bookings | Verify the paired removal CHECK, same-tenant remover FK and retention of creation/removal attribution after membership deactivation. Archive a calendar after removing all active exceptions, keep history and recreate with a new ID. Test both lock orders for booking versus rule replacement, block creation and opening removal. Booking first preserves the claim and causes 409 on opening removal. Removal first rejects a booking that needs the opening. Cover closed, touching, unaffected and foreign claims, active private remainders, exactly closing and one millisecond past, independent tenants and rollback. |

- **`America/Argentina/Buenos_Aires`.** Use the same civil dates as Santiago to verify normal UTC−03:00 conversion, a local day spanning two UTC dates and a single merged overnight window from the `24:00` split.
- **`America/Santiago`, April 4–5, 2026.** April 4 local `23:15–23:45` maps to one window on April 5 at `02:15–02:45Z`, the first occurrence. Check the 25-hour April 4 local day and an overnight rule that spans the transition.
- **`America/Santiago`, September 6, 2026.** Local `00:30–01:30` maps to `04:00–04:30Z`. Both bounds of `00:15–00:45` resolve to `04:00Z`, yielding no window. The local day begins at `01:00` and lasts 23 hours. [Chile DGAC 2026 clock changes](https://aipchile.dgac.gob.cl/dasa/aip_chile_con_contenido/ais/AIC%20PDF%20VOL%20I/AIC%202026/AIC%20-%2001%202026%20Dias%20Festivos%20y%20Horarios%20Verano-Invierno%202026.pdf)

Run focused checks from the repository root. Build shared and database before filtered API checks. Run `pnpm --filter @agendoxa/api lint`, `typecheck`, `build`, `test` (target catalog, the affected booking/workflow modules and module graph), `test:e2e` and `test:integration` using the API filter. Run lint, typecheck and build for shared and for web if the web mock changes. Run `pnpm --filter @agendoxa/web mock:api` to smoke-test fixture consumers, and lint OpenAPI plus validate examples. For migrations, run `pnpm db:check`, verify `pnpm db:generate` produces no extra migration once snapshots match, run `pnpm db:test:up` and `pnpm test:db`, and apply `pnpm db:migrate` followed by `pnpm db:seed` against a disposable populated database. Record results per cut.

Plan review verified the required sections, local paths and heading links, command names against package scripts, valid UTF-8 and `git diff --cached --check`. Implementation typecheck, lint, build and tests await the corresponding code.

PR 1 passed shared lint, typecheck and build, plus API lint, typecheck and all 506 unit tests with two workers. Zod and the dereferenced OpenAPI contract validated all 18 payload fixtures. Ajv checked 21 operation examples and five additional schema boundaries. Redocly reported zero errors and the existing `info-license` warning. CFG-03's existing mock test passed. The payload comparison confirmed that the mock accepts standard weekly times and rejects the newly supported `24:00` end. The real controller, database behavior and booking integration are covered by the later cuts.

The #191 review follow-up reproduced the missed second overlap in nested ranges. The shared validator now keeps the greatest end time per weekday and reports original input indices. Regression cases cover unsorted, nested, duplicate and midnight ranges. Shared lint, typecheck and build, all 509 API unit tests, the 18 fixtures against Zod and OpenAPI, and the CFG-03 mock test passed again.

PR 2 passed shared, database and API lint, typecheck and build. All 538 API unit tests, 16 HTTP E2E tests, 111 API PostgreSQL integration tests and 97 database integration tests passed on PostgreSQL 18.6 where applicable. The same-scope test changes the tenant timezone and a weekly rule before reading, then rolls back and verifies the original windows in a new scope. The database suite covers a fresh migration and a fixture populated on the develop migration chain through `0006`. Applying `db:migrate` and `db:seed` to a separate populated upgrade database preserved existing calendar IDs and repeating the backfill inserted zero rows. `db:check` passed and `db:generate` found no schema drift. Redocly reported only the existing `info-license` warning.

PR 4 passed shared, database and API lint, typecheck and build, plus Prettier for the changed TypeScript files. All 538 API unit tests, 16 HTTP E2E tests, 97 database integration tests and 117 API integration tests passed. The PostgreSQL suites used an isolated PostgreSQL 18.6 Compose project. A Vitest worker exited unexpectedly during the first API integration run. The full error was saved and the full suite passed on a verbose rerun.

The live CFG-03 cut exercises the deployed HTTP composition with real sessions and an isolated PostgreSQL project. The tests save weekly rules and exceptions through the CRM endpoints, then check the resulting `GET /free-slots` response. They also cover a keyed retry, a reused key on a different resource, calendar archival, and opening removal with and without an active claim on an affected resource. A local browser smoke test uses the real API to create a resource calendar, save a rule ending at `24:00`, reload it and restore inheritance.

The onboarding follow-up verified the operator console with the production PostgreSQL grants. Retrying the same slug kept the original empty calendar, and rolling back a failed audit left no calendar behind. Two executions of the development seed preserved the backfilled calendar ID and the number of weekly rules. The authenticated calendar response exposed the active resource calendar and excluded the archived one when used by the RES-03 consumer.

## Progress

- [x] Read #89 and its owning sources. Merge current develop and check the RES-01 integration seam, the agenda contract and the migration tip.
- [x] Draft the ExecPlan for review.
- [x] Record the December 9, 2026 decisions on inheritance, midnight, DST policy and logical deletion.
- [x] Prepare shared schemas, OpenAPI, fixtures and the scoped reader double for review in PR 1.
- [x] Confirm server-side Temporal and the G-4 intent deferral with Nahuel.
- [x] Prepare migration `0007`, the scoped windows reader and the test-only HTTP preview in PR 2.
- [x] Connect the real scoped windows reader to CRM booking creation and cover the schedule and booking race.
- [x] Deliver calendar commands and guarded exception deletion.
- [x] Integrate real IAM and PLT-01 protection and connect CFG-03 to the real API.
- [x] Provision an empty base calendar when IAM-01 creates a business and reuse the existing calendar when seeding demo hours.
- [ ] Verify the deployed CFG-03 flow.

## Final implementation outcome

CRM bookings and free-slot searches read the saved calendars. CFG-03 uses the private catalog API. Migration `0025` installs the delegable `availability.manage` permission and backfills missing tenant calendars. Upgrade verification from migration `0024` preserved the existing tenant calendar ID and added the one missing calendar. The operator console uses IAM-01 onboarding to create the empty tenant calendar in the same transaction as the business, first Admin and audit events. The console's calendar grant only permits inserting the tenant and scope columns. The dev seed reuses the base calendar if one already exists.

RES-03 parses `GET /calendars` with `calendarListSchema` and builds a set from each active `RESOURCE` item's `resourceId`. `AgendaView` uses this set to place tenant openings only on inheriting resources. Tenant blocks apply to every resource. [RES-03 PR #287](https://github.com/nanonoir/Agendoxa/pull/287)
