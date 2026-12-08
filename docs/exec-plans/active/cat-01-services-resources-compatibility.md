# CAT-01 — Services, resources and compatibility

## Objective and scope

[CAT-01 #88](https://github.com/nanonoir/Agendoxa/issues/88) delivers tenant-scoped catalog administration according to [CON-02 §7.3](../../design-docs/api-contracts.md#73-catalog-services-resources-compatibility-and-policies) and BR-CAT-01–06. [CFG-02 #104](https://github.com/nanonoir/Agendoxa/issues/104) can use the shared contracts and examples for the CRM.

## Progress

- [x] Publish the shared request and response schemas and [seven fixtures](../../../packages/shared/fixtures/catalog-admin.examples.json) for administrative lists, compatibility, creation and updates.
- [x] Implement tenant-scoped list, detail, creation and updates, with deactivation through `PATCH`. `schedule.view` allows reads and `catalog.manage` allows changes. Price changes apply to the catalog. An existing booking's agreed price belongs to the Admin operation that owns it.
- [x] List, link and unlink service-resource associations with the existing composite foreign keys. `PUT` and `DELETE` are idempotent and return an empty `204`. The PostgreSQL tests cover duplicate concurrent requests and preservation of the confirmed booking, its agreed price and its active claim.
- [x] Use the existing tenant guard for all six catalog writes. Check permissions before opening the transaction. Keep the association existence checks and mutation on the same transaction scope.
- [ ] Consolidate the two unlink implementations when integrating [RES-01 #31](https://github.com/nanonoir/Agendoxa/issues/31) and [PR #164](https://github.com/nanonoir/Agendoxa/pull/164). Re-run the PostgreSQL races between booking creation and unlinking against the final catalog path. Also verify the race between booking creation and catalog deactivation.
- [ ] Wire the controller into `CatalogModule` with real context, permissions and write protection from [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81). Apply [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85) to the creation POSTs. The controller currently validates the `Idempotency-Key` header. Register the routes after those integrations and repeat the HTTP checks with real sessions and replay.

## Decisions

- Reuse `services`, `resources` and `service_resources` from REP-02. Migration `0005_catalog-query-indexes.sql` indexes tenant, visibility and association keys and leaves sorting by name to the query. Existing names can exceed the API length limits. Limit `preferenceOrder` to a nonnegative PostgreSQL `integer` and reject NUL in name and description inputs.
- The general service and resource lists hide inactive entries by default. The administrative compatibility list includes stored links with their `isActive` state so the CRM can inspect and remove links to inactive resources. These reads keep their existing connection path. Booking eligibility checks the active service, active resource and stored link when booking writes are integrated.

## Validation

- PostgreSQL 18 accepted the migration on a database initialized from `develop` with a legacy service and resource name of 5,040 bytes each. All three indexes were found. The existing records and association survived the upgrade and applying the development seed. `pnpm db:check` passed and `pnpm db:generate` generated no additional migration.
- The tenant-guard change passed 225 API unit tests, 12 E2E tests and 24 integration tests on PostgreSQL 18.6, including 10 catalog integration tests. The unit tests verify that all six writes use the verified tenant's scope. Denied writes and reads open no transaction.
- Three PostgreSQL scenarios hold a tenant row with `SELECT … FOR NO KEY UPDATE`. PostgreSQL reports both deactivation operations and unlink waiting on that exact connection. The same operation for another tenant completes before the lock is released. The integration app uses the real runner and adapters with context and permission doubles, and verifies that the administrative routes stay out of `AppModule`.
- Shared and database builds, API lint and typecheck, and scoped Prettier passed for the tenant-guard change. The database suite's 90 tests and the seven fixture validations against OpenAPI were recorded for the initial catalog increment in `f5540a9`, which contains the migration and contracts.
