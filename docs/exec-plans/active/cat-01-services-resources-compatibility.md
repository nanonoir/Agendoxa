# CAT-01 — Services, resources and compatibility

## Objective and scope

[CAT-01 #88](https://github.com/nanonoir/Agendoxa/issues/88) delivers tenant-scoped catalog administration according to [CON-02 §7.3](../../design-docs/api-contracts.md#73-catalog-services-resources-compatibility-and-policies) and BR-CAT-01–06. [CFG-02 #104](https://github.com/nanonoir/Agendoxa/issues/104) can use the shared contracts and examples for the CRM.

## Progress

- [x] Publish the shared request and response schemas and [seven fixtures](../../../packages/shared/fixtures/catalog-admin.examples.json) for administrative lists, compatibility, creation and updates.
- [x] Implement tenant-scoped list, detail, creation and updates, with deactivation through `PATCH`. `schedule.view` allows reads and `catalog.manage` allows changes. Price changes apply to the catalog. An existing booking's agreed price belongs to the Admin operation that owns it.
- [x] List, link and unlink service-resource associations with the existing composite foreign keys. `PUT` and `DELETE` are idempotent and return an empty `204`. The PostgreSQL tests cover duplicate concurrent requests and preservation of the confirmed booking, its agreed price and its active claim.
- [ ] Connect catalog writes to the tenant guard after [RES-01 #31](https://github.com/nanonoir/Agendoxa/issues/31) and [PR #164](https://github.com/nanonoir/Agendoxa/pull/164) are available in `develop`. The repository marks the integration with `TODO: Refs #31`. Verify unlinking versus concurrent booking creation on PostgreSQL with both writers using the same guard.
- [ ] Wire the controller into `CatalogModule` with real context, permissions and write protection from [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81). Apply [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85) to the creation POSTs. The controller currently validates the `Idempotency-Key` header. Register the routes after these integrations and the shared guard are in place. Repeat the HTTP checks with real sessions and replay.

## Decisions

- Reuse `services`, `resources` and `service_resources` from REP-02. Migration `0005_catalog-query-indexes.sql` indexes tenant, visibility and association keys and leaves sorting by name to the query. Existing names can exceed the API length limits. Limit `preferenceOrder` to a nonnegative PostgreSQL `integer` and reject NUL in name and description inputs.
- The general service and resource lists hide inactive entries by default. The administrative compatibility list includes stored links with their `isActive` state so the CRM can inspect and remove links to inactive resources. Booking eligibility is a separate check against the active service, active resource and stored link when booking writes are integrated.

## Validation

- PostgreSQL 18 accepted the migration on a database initialized from `develop` with a legacy service and resource name of 5,040 bytes each. All three indexes were found. The existing records and association survived the upgrade and applying the development seed. `pnpm db:check` passed and `pnpm db:generate` generated no additional migration.
- API passed 220 unit tests, 12 E2E tests and 21 PostgreSQL integration tests, including 7 catalog integration tests. The integration app uses the production PostgreSQL adapters with context and permission doubles. It exercises the public endpoint and asserts that `AppModule` keeps the administrative routes off while the platform dependencies are pending. The database suite passed all 90 tests.
- API, database and shared lint, typecheck and build passed. Prettier passed on the changed sources and fixture; all seven fixture entries validated against OpenAPI.
