# Backend module reference: `catalog` public services

> **Status:** Implemented in [REP-03 #16](https://github.com/nanonoir/Agendoxa/issues/16) as the first concrete module. It follows proposals that are still **in review**: [CON-01 modules](../design-docs/modules.md), [CON-02 API contracts](../design-docs/api-contracts.md) and [DOM-02 tenancy](../design-docs/tenancy.md). If they change, this guide and the code change with them; this guide does not ratify them.
> **Purpose:** Show, with one real and small use case, how a request travels through the layers and which conventions a new module should copy. It is a reference, not a framework: copy the decisions, not the file count. [§14](#14-backend-work-lanes-bef-01) records where the two backend lanes start and which surfaces they share.

## 1. What the module does

`GET /api/v1/public/businesses/{slug}/services` (`listPublicServices`, [CON-02 §7.2](../design-docs/api-contracts.md#72-tenants-and-the-public-endpoints)) returns the active services of the business a landing slug names, ordered by name. It is read-only, needs no session and exposes no booking capability ([API-DM-01](../design-docs/api-contracts.md#api-dm-01-no-public-booking-the-public-api-is-read-only-landing-information)).

It was chosen because it is real (the landing needs it), crosses every layer with a mandatory tenant filter, and does not require authentication, which `identity` does not provide yet. Its limit: it has almost no business rules, so it shows the layering but not a rich domain. [MOD-DM-11](../design-docs/modules.md#mod-dm-11-bookings-is-the-conceptual-reference-module) keeps `bookings` as the conceptual reference for rule-heavy modules.

| Response | When |
|---|---|
| `200 { items: PublicService[] }`, `Cache-Control: public, max-age=300` | The slug names a business. `items` may be empty |
| `400` problem, `code: validation`, `errors[].path: /slug` | The slug does not match `slugSchema` |
| `404` problem, `code: not_found` | No business has that slug |

Problems carry `requestId` (the incoming `X-Request-Id` when valid, otherwise a UUID), are sent as `application/problem+json` and use `Cache-Control: no-store`.

## 2. The request path

```mermaid
flowchart LR
    page["web: businesses/[slug]/page.tsx"] -->|"fetch, parse with shared schema"| ctrl
    subgraph api [apps/api]
        ctrl["catalog adapters/in/http<br/>PublicServicesController"] -->|"findBySlug"| lookup["tenants contracts<br/>PublicTenantLookup"]
        lookup -.implemented by.-> tadapter["tenants adapters/out/persistence"]
        ctrl -->|"execute({ tenantId })"| uc["catalog application<br/>ListActiveServices"]
        uc -->|"port"| port["ServiceCatalogRepository"]
        port -.implemented by.-> cadapter["catalog adapters/out/persistence<br/>DrizzleServiceCatalogRepository"]
    end
    tadapter --> db[(PostgreSQL)]
    cadapter --> db
```

1. **Web.** [`page.tsx`](../../apps/web/src/app/%28public%29/businesses/%5Bslug%5D/page.tsx) is a Server Component. It calls [`listPublicServices`](../../apps/web/src/lib/api/public-catalog.ts), which fetches the API at `API_BASE_URL` and parses the body with `publicServiceListSchema`. A `404` or `400` becomes `notFound()`. The web only formats what the API returns.
2. **Inbound HTTP adapter.** [`PublicServicesController`](../../apps/api/src/modules/catalog/adapters/in/http/public-services.controller.ts) validates the slug with the shared `slugSchema` through `parseRequest`. It resolves the tenant once through the `tenants` public contract, calls the use case and maps the result to the HTTP view with `publicServiceListSchema.parse`. It holds no business rules.
3. **Tenant lookup.** [`PublicTenantLookup`](../../apps/api/src/modules/tenants/contracts/public-tenant-lookup.ts) is the `tenants` public contract. Its Drizzle implementation reads `Tenant` by `slug` and returns only the ID ([TEN-DM-07](../design-docs/tenancy.md#ten-dm-07-every-entry-point-has-one-source-of-tenant-context), "Public routing").
4. **Use case.** [`ListActiveServices`](../../apps/api/src/modules/catalog/application/use-cases/list-active-services.ts) receives `{ tenantId }`, rejects an empty context and asks its port.
5. **Outbound persistence adapter.** [`DrizzleServiceCatalogRepository`](../../apps/api/src/modules/catalog/adapters/out/persistence/drizzle-service-catalog-repository.ts) queries `services` filtered by `tenant_id` and `is_active`, ordered by `name` and then `id`, and maps rows to the `ActiveService` read model.

## 3. Structure

```text
apps/api/src/
├── platform/http/                       # HTTP conventions, no business rules
│   ├── configure-http.ts                # /api/v1 prefix (except /health) + problem filter
│   ├── problem-details.filter.ts        # Every error as RFC 9457 problem details
│   └── request-validation.ts            # parseRequest(sharedSchema, value, pointer)
└── modules/
    ├── tenants/
    │   ├── contracts/public-tenant-lookup.ts                  # Public contract: interface + token
    │   ├── adapters/out/persistence/drizzle-public-tenant-lookup.ts
    │   ├── tenants.module.ts                                  # Nest composition
    │   └── index.ts                                           # Composition export
    └── catalog/
        ├── application/
        │   ├── ports/service-catalog-repository.ts            # Port + read model + token
        │   └── use-cases/list-active-services.ts (+ .spec.ts)
        ├── adapters/
        │   ├── in/http/public-services.controller.ts
        │   └── out/persistence/drizzle-service-catalog-repository.ts
        ├── catalog.module.ts                                  # Composition root of the module
        └── index.ts                                           # Composition export
```

This applies [modules §7.1](../design-docs/modules.md#71-folder-and-public-contract-conventions). Folders exist only because this use case needs them. What is missing on purpose:

| Not created | Why | Create it when |
|---|---|---|
| `catalog/domain/` | See [§4](#4-why-there-is-no-domain-folder) | A rule that must hold whatever the entry point |
| `catalog/contracts/` | No other module consumes `catalog` yet | The first consumer appears, for example `bookings` reading compatibility or agent tools listing services ([MOD-DM-10](../design-docs/modules.md#mod-dm-10-a-modules-public-surface-separates-contracts-from-nest-composition)) |
| `tenants/application/`, `tenants/domain/` | The lookup has no rule: the adapter implements the public contract directly | `tenants` gets a rule or a command, such as updating the profile |
| Mappers, base repositories, generic use-case classes | One mapping in one place is clearer than an abstraction | Never by default; only when duplication actually hurts |
| A transaction runner | A single read needs no transaction | The first multi-statement command ([MOD-DM-08](../design-docs/modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction)) |

## 4. Why there is no `domain/` folder

`domain/` holds rules that are true about the business regardless of who asks or how data is stored. Examples are invariants, state transitions and calculations, which are pure functions or entities with no framework, ORM or HTTP imports ([modules §7.2](../design-docs/modules.md#72-layer-rules)).

This use case has none:

- **"Only active services"** is a selection criterion of this query, not an invariant of `Service`. It is cheaper and more correct as a `WHERE is_active` in SQL than as an in-memory filter on rows loaded for nothing.
- **"Ordered by name"** is part of the HTTP contract (CON-02), not business behavior.
- **Tenant scoping** is an isolation rule that every adapter applies ([TEN-DM-09](../design-docs/tenancy.md#ten-dm-09-application-and-database-constraints-are-required-rls-is-evaluated-in-rep-02)), not a catalog rule.
- **Duration > 0, price ≥ 0** are already enforced by database checks, and nothing here writes services.

A `Service` entity that only repeated the row's fields would be ceremony: one more type to keep in sync, with no behavior to test. The use case returns `ActiveService`, a read model declared next to its port, because that is the shape the application reads.

**Create `catalog/domain/` with the first operation that has a rule the database cannot express, or that must be checked before persisting.** Likely first cases in `catalog`:

| Future operation | Domain content |
|---|---|
| Create or update a service (`POST`/`PATCH /services`) | Validation of name, duration and price as business rules, with errors the API maps to `422 rule_violation`; "a new price applies to new bookings only" |
| Effective booking policy ([MOD-DM-03](../design-docs/modules.md#mod-dm-03-booking-policies-belong-to-catalog)) | Per-field resolution resource > service > tenant, with inherit, set and disable: a pure function, tested without a database |
| Effective windows ([MOD-DM-05](../design-docs/modules.md#mod-dm-05-catalog-supplies-windows-bookings-finds-free-slots)) | Weekly rules, blocks and openings combined in the tenant timezone |

When it is created, `domain/` imports nothing outside itself, application code depends on it, and adapters translate rows to and from it.

## 5. Ports: when to create one

A port exists only where a dependency must be swapped or kept out of the application ([modules §7.2](../design-docs/modules.md#72-layer-rules)).

| Dependency | Port? | Reason |
|---|---|---|
| Persistence of `services` | **Yes**, `ServiceCatalogRepository` | Keeps Drizzle out of the application and lets the use case be tested with an in-memory fake |
| Tenant resolution | **Yes**, `PublicTenantLookup`, owned by `tenants` | `Tenant` belongs to `tenants` ([MOD-DM-02](../design-docs/modules.md#mod-dm-02-every-entity-has-one-owner-only-the-owner-touches-its-tables)); `catalog` must not read or join the `tenants` table. The edge `catalog → tenants` is allowed ([modules §5.1](../design-docs/modules.md#51-dependency-diagram)) |
| The use case, for the controller | No | The controller is its only caller; Nest injects the class itself |
| Clock, IDs, logging | No | The use case does not need them |

Ports, read models and DI tokens are plain TypeScript (`Symbol` tokens), so the application and the `contracts/` surface import neither Nest nor Drizzle.

## 6. Tenant context

**Today (no authentication).** The only entry point is the public landing. Its tenant comes from the slug, resolved by the server through `tenants` (TEN-DM-07, "Public routing"). The slug **selects what to display and authorizes nothing**. The resolved `{ tenantId }` is passed explicitly to the use case, which rejects an empty value (`MissingTenantContextError`, a defect that becomes `500`). The adapter filters every query by `tenant_id`. No header, query parameter or body field chooses a tenant, and nothing imitates a session.

**Later.**

| Entry point | Resolves `tenantId` from | Reuses |
|---|---|---|
| CRM `GET /tenants/{tenantId}/services` | The caller's active membership in the path tenant, revalidated per request ([API-DM-07](../design-docs/api-contracts.md#api-dm-07-the-tenant-is-a-path-segment-revalidated-on-every-request)); without it, `404` | The same use case, once `identity` exists. That endpoint also lists inactive services, so it gets its own query |
| Agent tools ("services and prices") | The validated WhatsApp connection ([BR-AGT-02](../product-specs/uc-03/business-rules.md#13-ai-agent-agt-and-human-handoff-hnd)) | The same use case through a future `catalog/contracts` facade ([API-DM-15](../design-docs/api-contracts.md#api-dm-15-the-agent-reuses-module-use-cases-in-process-not-the-http-api)) |

The use case never learns which entry point called it; that is why it takes `tenantId` and not `slug`.

RLS is not active ([REP-02](../design-docs/rep-02-core-persistence.md)). Only the explicit filter, and the two-tenant integration test that guards it, keep reads isolated.

## 7. HTTP conventions

- **`configureHttp(app)`** sets the `/api/v1` prefix, excluding `GET /health`, and the problem filter. `main.ts` and every HTTP test call it, so tests serve the same contract as production.
- **Validation:** request parts are validated with the shared schemas through `parseRequest(schema, value, '/pointer')`. A failure becomes a `400 validation` problem with JSON Pointer paths. `apps/api` does not depend on `zod` directly: it only uses schemas exported by `@agendoxa/shared`.
- **Errors:** throw Nest's HTTP exceptions (`NotFoundException`, …) or `RequestValidationException`. The filter maps the status to the CON-02 `code`. Other client errors of the framework keep their HTTP status: `413` becomes `validation` / `payload_too_large` (`file_too_large` is reserved for an uploaded file the application identifies; nothing produces it yet), `415` becomes `validation` / `unsupported_media_type`, `429` becomes the `rate_limited` code with no reason, and any other `4xx` becomes `validation` without a reason. The filter never writes `Retry-After`: if a rate limiter already set it, it stays; otherwise the header is absent. The mapping is the table in [API-DM-09](../design-docs/api-contracts.md#api-dm-09-one-problem-format-with-stable-codes-and-reasons). Three platform errors are mapped by type, so every module gets them without catching: `TenantNotFoundError` (`platform/transactions/transaction-runner.ts`) becomes `404 not_found`; `PermissionDeniedError` (`platform/context/tenant-context.ts`) becomes `403 forbidden` / `missing_permission`, without naming the permission; and a PostgreSQL lock timeout (`55P03`, searched through the `cause` chain because Drizzle wraps the driver error) becomes `409 conflict` / `resource_busy`. Only errors declared in `platform/` are mapped by type; a business module's error is translated by its own inbound adapter. The `title` is fixed per status; an exception message is never copied. Any other error, including an unlisted `5xx`, becomes a generic `500 internal` that is logged and never exposes stack traces or SQL. Problems are `no-store`, which overrides a `@Header` cache policy that Nest applies before the handler runs.
- **Responses** are built from the use-case result field by field, then parsed with the shared schema, so a contract drift fails loudly instead of leaking extra fields such as `tenant_id`.

- **Idempotent POSTs** (PLT-01 [#85](https://github.com/nanonoir/Agendoxa/issues/85), [API-DM-10](../design-docs/api-contracts.md#api-dm-10-state-changing-posts-require-an-idempotency-key)). Opt-in: `platform/http/idempotency` covers only a controller that calls `HttpIdempotency.execute`; nothing is applied to a route because it sends the header. The first adopter is the private catalog (`POST /tenants/{tenantId}/services` and `/resources`), composed with `httpIdempotencyProvider` next to `catalogAdminServiceProvider`; `AppModule` registers neither.
  - **Adoption contract.** The command's final answer (`2xx` status and JSON body, or a client error) must be known before its transaction commits. The owner resolves the session and tenant as for any route, calls `describeRequest(request)` (exactly one valid header, bound to method, route and query) and passes the payload as received. The use case exposes an in-scope participant that receives the `TransactionScope`, opens no transaction and never commits; the runner is opened once by `execute`, with `requireInScope` repeated inside it. Replays repeat both authority checks, so a revoked session, membership or permission is refused instead of served.
  - **Storage and scope.** One row in `http_idempotency_records` per `(tenant, user, operation, key)` for 24 hours (expired rows are replaced when the key is reused and physically purged by the one-shot maintenance command below). It holds a SHA-256 fingerprint of tenant, target and payload and an allowlisted result (status and JSON body, or validation issues). It never holds the request body, headers, cookies, tokens or credentials, and the response is rebuilt from status and body only. The row commits in the same transaction as the effect.
  - **Outcomes.** Same key and fingerprint replays the stored status and body; another fingerprint is `409 idempotency_key_reused`. A concurrent attempt is refused without waiting as `409 idempotency_request_in_progress`: a `pg_try_advisory_xact_lock` on the same connection, taken before the tenant guard through `runInTenant(..., { admit })`, so the tenant guard stays the first waiting lock. A `4xx` `HttpException` thrown by the command (including schema validation, which therefore runs inside `run`) is recorded with its effects undone by a savepoint; only its status and validation issues are replayed, so a problem that needs a `reason` or extra fields must extend the allowlist first. `5xx`, `resource_busy` and any other error roll everything back and stay retryable.
  - **Not adoptable here.** Commands whose reply is assembled after the commit (for example anything that sets a cookie, such as `POST /session`, or reads the committed view before answering) cannot be replayed atomically; their owners coordinate recovery themselves. `POST /session`, `POST /session/revoke-others`, `GET`, `PUT`, `PATCH` and `DELETE` do not use it. Domain keys (payments, refunds) stay separate.
  - **Retention purge (TD-09).** `pnpm --filter @agendoxa/api idempotency:purge` (built API, `node dist/platform/http/idempotency/purge-expired-idempotency.cli.js`) is a one-shot platform maintenance command; there is no in-process scheduler, and `AppModule` never runs it. One invocation deletes at most one batch, in one statement: rows with `expires_at <= now()` (PostgreSQL clock, the same rule replay uses), oldest first through `http_idempotency_records_expires_at_idx`, `FOR UPDATE SKIP LOCKED`. Rows held by a key reuse or by another purge are skipped, never waited for, so purges and reuse are safe in parallel and fresh keys are never touched. It changes no replay behaviour and needs no migration. Output is counts only (`idempotency-purge ok deleted=N batch=M backlog=possible|none`); exit `0` only after the DELETE returned, any failure is exit `1` with a generic message.
    - **Configuration.** `IDEMPOTENCY_PURGE_DATABASE_URL` (required; `DATABASE_URL` is accepted only with explicit `NODE_ENV=development|test`), `IDEMPOTENCY_PURGE_BATCH_SIZE` (default 500, max 5000) and `IDEMPOTENCY_PURGE_TIMEOUT_MS` (default 10000, max 60000; applied as connection, `statement_timeout`, `lock_timeout` and client query deadline).
    - **Privileges.** Use a dedicated `LOGIN` role (no superuser, createdb, createrole) with only `CONNECT`, `USAGE` on `public`, and on the table `SELECT (tenant_id, user_id, operation, key, expires_at)`, `UPDATE (expires_at)` and `DELETE`. `FOR UPDATE` needs an `UPDATE` privilege, which is why the column grant exists; the role cannot read fingerprints or bodies, insert, or touch other tables. Provisioning is an operator task outside migrations; never reuse the application or a production owner credential.
    - **Scheduling and monitoring (external).** Invoke it from the existing system scheduler (cron, systemd timer, platform job) at an interval that clears the steady-state backlog, for example every 5-15 minutes; installing it is a deployment task. `backlog=possible` means the batch was full: run again or raise the batch or frequency within bounds. The authoritative signal is data, not the command's output, so a missing run cannot look healthy: alert when `SELECT count(*), now() - min(expires_at) FROM http_idempotency_records WHERE expires_at <= now()` shows an oldest expired row older than the agreed lag, in addition to alerting on non-zero exit and on absent runs. Backups and erase obligations are unchanged: physical deletion does not reach existing backups.

## 8. Composition in Nest

- `catalog.module.ts` is the only place that knows which adapter implements each port. Providers use `useFactory` with `inject`, so `ListActiveServices` and the adapters stay free of decorators.
- `CatalogModule` imports `TenantsModule` through `tenants/index.ts` (composition), while the controller imports the `PublicTenantLookup` type and token from `tenants/contracts/` (plain contract). Neither surface exports adapters or tables.
- `AppModule` imports `CatalogModule`. Every module that needs the connection imports `DatabaseModule`; Nest keeps one connection per application.
- **Transaction runner composition** (#74): `TenantsModule` composes `TRANSACTION_RUNNER` (the PostgreSQL runner with `tenants`' own `DrizzleTenantGuard`, [MOD-DM-08](../design-docs/modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction)) and exports it. A module that opens transactions imports `TenantsModule` through `tenants/index.ts` and injects the token. `tenants` is therefore the lowest business module: it imports no other module of `src/modules`, so that `identity`, `bookings` or any other module can import it without a cycle. A write whose only owner is `tenants` uses the runner composed in its own module. A multi-owner operation, such as the onboarding of #30 (CU-20: tenant, ADMIN role and first membership in one transaction), is opened by a coordinator in `workflows/` that imports `TenantsModule` and the barrels of the other owners ([CON-01 §4](../design-docs/modules.md#4-operations-by-module), [MOD-DM-08](../design-docs/modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction)). `tenants` does not host it.
- **Module graph check:** [`module-graph.spec.ts`](../../apps/api/src/module-graph.spec.ts) runs in `pnpm test` without PostgreSQL. It reads the `imports` metadata of `AppModule` and of every `src/modules/*/*.module.ts` and fails on a cycle, on any `forwardRef`, on an `undefined` import and on a business import missing from its `allowedImports` table ([§14.3](#143-when-to-coordinate)).

**Registering a new module** (checked in BEF-02 [#41](https://github.com/nanonoir/Agendoxa/issues/41) against the current code):

1. `<module>.module.ts` imports what it uses. That means `DatabaseModule` if it has persistence adapters, `TenantsModule` if it opens transactions, plus the composition barrel (`index.ts`) of each lower module it consumes, within the DAG ([MOD-DM-07](../design-docs/modules.md#mod-dm-07-dependencies-only-point-to-lower-levels)). It exports only the contract tokens other modules may inject, never adapters. Add the module and the business modules it may import to `allowedImports` in `module-graph.spec.ts`; the check fails until it is listed.
2. Add one line to `AppModule.imports` with `./modules/<module>/index.js`. A module that is only reached through another module's imports does not need its own line: `TenantsModule` is in that situation today, through `CatalogModule`.
3. Provider factories do no I/O while being built. `database.module.spec.ts` and every E2E test compile the full `AppModule`, and the E2E tests replace `DATABASE_CONNECTION` with `{}`, so a connection is used only when a method runs.
4. A global guard, interceptor or pipe (`APP_GUARD`, `APP_INTERCEPTOR`, `APP_PIPE`) applies to every route, including the public catalog. Adding one is a shared change, not a module-local one ([DOC-03 §1](../design-docs/governance.md#1-niveles-de-decisión)).
5. `apps/api/src/workflows/` ([modules §7.1](../design-docs/modules.md#71-folder-and-public-contract-conventions)) is created together with the first multi-owner coordinator. It registers in `AppModule` the same way and imports the barrels of the owners it coordinates. No owner imports it.

## 9. Persistence adapter

IAM-03 global session writes lock the user, not a synthetic tenant. A global session lock timeout (`55P03`) is sanitized and translated at the Identity boundary to the existing `503 external_dependency` session response, not the `409 resource_busy` used by the shared tenant runner. See [API-DM-06](../design-docs/api-contracts.md#api-dm-06-the-crm-uses-an-opaque-server-side-session-cookie).

- It uses Drizzle's relational query API (`db.query.services.findMany`) with the operators passed to its callbacks, and only the owner's adapter names its tables. A query the relational API cannot express, such as the row lock of `DrizzleTenantGuard`, uses the query builder.
- **Drizzle operators** ([ADR-0004](../design-docs/decisions/ADR-0004-drizzle-orm-in-api-adapters.md), proposed): adapters import operators and SQL helpers (`eq`, `and`, `sql`, …) from `drizzle-orm`, which `apps/api` declares with `"drizzle-orm": "catalog:"`. The version lives once, in the pnpm catalog of `pnpm-workspace.yaml`, so `apps/api` and `@agendoxa/database` share one instance. `@agendoxa/database` re-exports no operator, and none is added there. Only persistence adapters, `platform/transactions` and the tests that build query-builder queries import `drizzle-orm`.
- Inside a runner transaction, an adapter runs every statement on `transactionOf(scope)` from `platform/transactions/drizzle-transaction-runner.ts`, never on the pool. Only persistence adapters import that file.
- Server code opens transactions through `runTransaction(pool, work)` of `@agendoxa/database` (the runner and the development seed already do), not `db.transaction()`. In drizzle-orm 0.45.4 `db.transaction()` on a pool checks out a client before the block that releases it, so a failed `BEGIN` leaks it, and a failed `ROLLBACK` replaces the work's error. `runTransaction` reuses the client only after a successful `COMMIT` or after a successful `ROLLBACK` of failed work. It destroys it when `BEGIN`, `COMMIT` or `ROLLBACK` fails, rethrows the work's own error when the work failed, and never retries.
- It filters by `tenant_id` first, selects only the needed columns, orders deterministically (`name`, then `id`) and maps `duration` → `durationMinutes`. `price` stays the exact decimal string node-postgres returns.
- Schema and migrations stay in `packages/database`; this module changed neither.

## 10. Tests

| Level | File | Proves | Command |
|---|---|---|---|
| Use case, isolated | [`list-active-services.spec.ts`](../../apps/api/src/modules/catalog/application/use-cases/list-active-services.spec.ts) | Tenant passed through; empty context rejected before persistence. No Nest, HTTP or Drizzle | `pnpm --filter @agendoxa/api test src/modules/catalog` |
| HTTP contract, in memory | [`public-services.e2e-spec.ts`](../../apps/api/test/public-services.e2e-spec.ts) | 200 body and cache header; 404 and 400 problems; an oversized JSON body answered `413` / `payload_too_large`; `/health` outside the prefix. Ports overridden with fakes | `pnpm --filter @agendoxa/api test:e2e test/public-services.e2e-spec.ts` |
| Problem details over HTTP | [`problem-details.e2e-spec.ts`](../../apps/api/test/problem-details.e2e-spec.ts) | A test-only controller: `429` as `rate_limited` with and without `Retry-After`, and a `500` that hides its message. No application module | `pnpm --filter @agendoxa/api test:e2e test/problem-details.e2e-spec.ts` |
| Module graph, no database | [`module-graph.spec.ts`](../../apps/api/src/module-graph.spec.ts) | No import cycle, `forwardRef` or `undefined` import among `AppModule` and every `src/modules` module, and business imports only as `allowedImports` lists. Negative cases include an artificial `identity` ↔ `tenants` cycle | `pnpm --filter @agendoxa/api test src/module-graph.spec.ts` |
| Platform errors over HTTP | [`platform-errors.e2e-spec.ts`](../../apps/api/test/platform-errors.e2e-spec.ts) | A test-only controller with overridden `TRANSACTION_RUNNER` and `PERMISSION_CHECKER`: `TenantNotFoundError` → `404`, `PermissionDeniedError` → `403 missing_permission`, a wrapped `55P03` → `409 resource_busy`; no SQL, stack, permission or tenant ID in the body. The real lock timeout is checked through the filter in `transaction-runner.integration-spec.ts` | `pnpm --filter @agendoxa/api test:e2e test/platform-errors.e2e-spec.ts` |
| PostgreSQL integration | [`public-services.integration-spec.ts`](../../apps/api/test/public-services.integration-spec.ts) | Real `AppModule`, migrations and HTTP against a unique child database. Two tenants alternated A/B/A/B on one reused connection, an inactive service that would sort first, an empty tenant and an unknown slug | `pnpm db:test:up`, then `pnpm --filter @agendoxa/api test:integration` |

The integration test creates `agendoxa_api_it_<uuid>` from `DATABASE_URL_TEST`, applies the versioned SQL with `packages/database/scripts/migrate.ts`, and drops the database afterwards. Removing the `tenant_id` filter from the adapter makes it fail, which was checked when it was written.

Before the `pnpm --filter` commands, build the workspace dependencies (`pnpm --filter @agendoxa/shared build` and `pnpm --filter @agendoxa/database build`), or run them through Turbo.

## 11. Running the flow locally

```bash
pnpm db:up && pnpm db:migrate && pnpm db:seed   # demo-barber and demo-club
pnpm dev                                         # web :3000, API :3001
```

Open `http://localhost:3000/businesses/demo-barber` or `…/demo-club`, or call `http://localhost:3001/api/v1/public/businesses/demo-barber/services`. The web reads `API_BASE_URL` from `apps/web/.env.local`, defaulting to `http://localhost:3001`.

## 12. Checklist for the next use case

1. Read the owner in [MOD-DM-02](../design-docs/modules.md#mod-dm-02-every-entity-has-one-owner-only-the-owner-touches-its-tables) and the contract in CON-02. The endpoint goes in the owner's `adapters/in/http`, or in `workflows` for a multi-owner command.
2. Add the shared Zod schemas the endpoint uses to `packages/shared/src/contracts/<owner>.ts`, and only those.
3. Write the use case as a plain class with an explicit tenant context. Add `domain/` only for real rules ([§4](#4-why-there-is-no-domain-folder)).
4. Declare a port only for persistence or a replaceable provider; implement it in `adapters/out/…`, scoped by `tenant_id`.
5. Wire with `useFactory` in `<module>.module.ts`. Cross-module access uses the other module's `contracts/` and its `index.ts`, and respects the DAG ([MOD-DM-07](../design-docs/modules.md#mod-dm-07-dependencies-only-point-to-lower-levels)).
6. Test the use case with fakes, the HTTP contract with overridden ports, and PostgreSQL behavior with two tenants.
7. Check the boundaries: `grep -rlsE "@nestjs|drizzle|@agendoxa/database|express" apps/api/src/modules/*/application apps/api/src/modules/*/domain apps/api/src/modules/*/contracts` must print nothing.

## 13. Known limits

- `GET /public/businesses/{slug}` is served by `composition/public-business-profile.module.ts`. Its `location` is always `null`: where the public address is stored is open ([API-Q-10](../design-docs/api-contracts.md#13-decisions-and-open-questions), D-6).
- `PublicService` has no currency, so the page shows amounts without a symbol.
- Rate limiting is not implemented: `429` / `rate_limited` is defined in the contract and the filter, but no operation declares it.
- `/businesses/[slug]` is a provisional landing route: TEN-DM-07 leaves public routing open.
- Import boundaries are checked by review and the grep above, not by lint ([MOD-Q-03](../design-docs/modules.md#10-decisions-and-open-questions)).

## 14. Backend work lanes (BEF-01)

> **Source:** [BEF-01 #40](https://github.com/nanonoir/Agendoxa/issues/40) of [EPIC-06 #39](https://github.com/nanonoir/Agendoxa/issues/39), checked against `develop` on 2026-12-04. Functional ownership (which module owns each table and operation) stays in [CON-01](../design-docs/modules.md#3-data-ownership). Decision levels and how to coordinate a shared change stay in [DOC-03](../design-docs/governance.md). This section only says where each lane starts and when to talk to the other lane.

### 14.1 Lanes and first deliveries

People take responsibility for concrete deliveries, not for modules or folders ([DOC-03 §2](../design-docs/governance.md#2-ownership-y-responsabilidades)). A lane is where someone starts, not a fence: anyone may change any module by respecting CON-01 and coordinating the impact.

| Lane | Person | First delivery | Starts in |
|---|---|---|---|
| Operational backend: catalog, bookings, service–resource compatibility | Gonza (@gonzaloogv) | [#31](https://github.com/nanonoir/Agendoxa/issues/31) | `modules/catalog/` (exists) and `modules/bookings/` (to be created) |
| Platform backend: identity, memberships, tenant context | Nahuel (@nanonoir) | [#30](https://github.com/nanonoir/Agendoxa/issues/30) | `modules/identity/` (to be created) and tenant creation in `modules/tenants/` (exists) |
| Preparation before the functional lanes | Nahuel (@nanonoir) | BEF-02 [#41](https://github.com/nanonoir/Agendoxa/issues/41), BEF-03 [#42](https://github.com/nanonoir/Agendoxa/issues/42), BEF-04 [#43](https://github.com/nanonoir/Agendoxa/issues/43), BEF-05 [#44](https://github.com/nanonoir/Agendoxa/issues/44) | See [§14.4](#144-left-for-bef-02-bef-03-and-bef-04) |

- The `agent` module (LangGraph) belongs to the platform lane and starts later; nothing in it is planned now.
- Gonza tests #31 against a test double of the identity and tenant context. The real implementation from #30 plugs into the same contract later. The contract and the double are BEF-04.
- A preparation ticket waiting for review does not block other independent preparation tickets ([EPIC-06](https://github.com/nanonoir/Agendoxa/issues/39)).

### 14.2 Paths and surfaces

"Responsible" means responsible for that delivery; afterwards, whoever's delivery changes the surface is responsible for that change. "Coordinate with" is who must hear about it before merging, through the Issue or the PR ([DOC-03 §4](../design-docs/governance.md#4-proponer-revisar-e-integrar)).

**Verified paths (exist in `develop`):**

| Path or surface | Today | Initial scope | Responsible for the delivery | Coordinate with |
|---|---|---|---|---|
| `apps/api/src/main.ts`, `apps/api/src/app.module.ts` | Bootstrap; `AppModule` imports `DatabaseModule` and `CatalogModule` | Each new module is added to the `imports` list ([§8](#8-composition-in-nest)) | Nahuel (BEF-02); then whoever registers a module | The other lane: both lanes edit the same list |
| `apps/api/src/database/database.module.ts` | `DATABASE_CONNECTION` token, lazy pool. No transaction runner | Unchanged until the runner exists ([§14.4](#144-left-for-bef-02-bef-03-and-bef-04)) | Nahuel (BEF-04 dependency) | Both lanes |
| `apps/api/src/platform/http/` | `configureHttp`, problem filter, `parseRequest`. No session, actor or tenant context | Neither lane needs to change it to start | Whoever needs a change | The other lane |
| `apps/api/src/platform/context/tenant-context.ts` | BEF-04 contract: `TenantContext` (validated tenant and member actor, built only through `verifiedTenantContext`), `PermissionChecker` with `PERMISSION_CHECKER` and `PermissionDeniedError`. No session, role or permission list | #31 receives the context in its use cases and checks permissions through the interface. #30 implements the membership resolution and the checker | Nahuel (#30) for the real implementation | Gonza before changing the contract |
| `apps/api/src/platform/transactions/transaction-runner.ts` | BEF-04 contract: `TransactionRunner.runInTenant(tenantId, work)` with an opaque `TransactionScope` ([MOD-DM-08](../design-docs/modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction)). Implemented by `drizzle-transaction-runner.ts` ([#62](https://github.com/nanonoir/Agendoxa/issues/62)): one transaction on a dedicated pooled connection (`runTransaction`, which returns or discards it even when `BEGIN` or `ROLLBACK` fails), `SET LOCAL lock_timeout` of 5 s and the tenant row locked first through `tenants`' `DrizzleTenantGuard` (`tenant-guard.ts` port). `TenantsModule` exports it as `TRANSACTION_RUNNER` | The initiating use case imports `TenantsModule`, injects the token and calls the runner; participants receive the scope and their adapters use `transactionOf(scope)`. Per-operation facades and lock order stay in #31 ([API-DM-24](../design-docs/api-contracts.md#api-dm-24-multi-owner-commands-have-a-minimum-contract-here-code-level-participant-contracts-belong-to-31)). The creation of a tenant that has no row yet stays in #30 | Nahuel (#62) | Both lanes |
| `apps/api/test/doubles/` | `memberContext`, `FakePermissionChecker` (allowed and denied) and `RecordingTransactionRunner` (records the tenant guard, the scope used and commit or rollback). Test code only; the build excludes `test/` | Both lanes use them in unit tests | Each delivery's author | The other lane before changing a double |
| `apps/api/src/modules/tenants/` | `PublicTenantLookup` contract and Drizzle adapter only | #30 adds tenant creation. Writers in #31 will take the tenant lock ([MOD-DM-08](../design-docs/modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction)) | Nahuel (#30) | Gonza |
| `apps/api/src/modules/catalog/` | Public services read; reference module of this guide | #31 adds the service–resource compatibility writes | Gonza (#31) | Nahuel when the change alters a convention this guide documents or a `contracts/` surface another module consumes |
| `packages/database/src/schema/identity.ts` | `tenants`, `users`, `roles`, `permissions`, `role_permissions`, `tenant_memberships` | Tables for #30 | Nahuel (#30) | Gonza for any change to `tenants` |
| `packages/database/src/schema/catalog.ts`, `availability.ts`, `bookings.ts` | Services, resources, compatibility, calendars, policies, bookings, claims, events | Tables for #31 | Gonza (#31) | Nahuel when a change touches references to `tenants` or identity tables |
| `packages/database/src/schema/customers.ts` | `customers` | No lane yet | Whoever needs it first | Both lanes |
| `packages/database/drizzle/` (SQL, `meta/_journal.json`, snapshots) | One history: 0004 holds the last-Admin and released-claims triggers, 0005 adds CAT-01 query indexes, and 0006 adds IAM-03 sessions | Both lanes add migrations | Each migration's author | The other lane before generating; BEF-03 sets the procedure |
| `packages/database/scripts/seed.ts`, `packages/database/test/` | Seed and integrity tests for tables of both lanes | Each lane adds its own fixtures and cases | Each delivery's author | The other lane when editing shared fixtures |
| `packages/shared/src/contracts/` and `src/index.ts`; `docs/design-docs/api-contracts.md` and `.openapi.yaml` | Common, problem and public-service schemas | One schema file per owner ([§12](#12-checklist-for-the-next-use-case), step 2); `index.ts` and the OpenAPI file are edited by both | Each delivery's author | The other lane and the web consumers |
| `apps/api/test/`, `apps/api/vitest.config*.ts` | E2E and PostgreSQL integration specs; shared configurations | Each lane adds its own spec files | Each delivery's author | The other lane for configuration changes |

**Proposed paths (do not exist yet):**

| Path or surface | Initial scope | Responsible for the delivery | Coordinate with |
|---|---|---|---|
| `apps/api/src/modules/identity/` | Memberships, roles, last-Admin handling (#30) | Nahuel (#30) | Gonza for its `contracts/` surface |
| `apps/api/src/modules/bookings/` | Atomic booking writes and occupancy (#31) | Gonza (#31) | Nahuel when it consumes identity or tenant contracts |
| `apps/api/src/workflows/` | Multi-owner coordinators, such as onboarding CU-20 ([CON-01 §4](../design-docs/modules.md#4-operations-by-module)) | Whoever needs it first; place and registration in [§8](#8-composition-in-nest) | The other lane: the first coordinator sets the convention |
| How an inbound adapter obtains the `TenantContext` (session, path tenant, active membership) | #30 resolves it. The HTTP mapping of `PermissionDeniedError` to `403 missing_permission` already exists in the problem filter ([§7](#7-http-conventions), #74); #30 only throws it through the real checker | Nahuel (#30) | Gonza |

### 14.3 When to coordinate

The trigger is the effect of the change, as [DOC-03 §1](../design-docs/governance.md#1-niveles-de-decisión) classifies it, not the folder. In these lanes, the usual cases are:

- Before generating a migration, until BEF-03 defines the procedure for concurrent branches.
- Adding a module to `AppModule`, or an export to `packages/shared/src/index.ts` or the OpenAPI file.
- Changing `modules/tenants/`, `platform/`, `database.module.ts` or a `contracts/` surface the other lane consumes.
- Creating `workflows/` or the first coordinator.

Work inside your own lane's modules that does not change contracts, schema or shared conventions is level 1 and needs no coordination.

**Module imports** (#74). `TenantsModule` composes the transaction runner, so it imports no business module, and every module that opens transactions imports it ([§8](#8-composition-in-nest)). [`module-graph.spec.ts`](../../apps/api/src/module-graph.spec.ts) checks this for `identity`, `bookings` and every later module, through its `allowedImports` table ([MOD-DM-07](../design-docs/modules.md#mod-dm-07-dependencies-only-point-to-lower-levels)). Adding an entry there is part of registering a module; widening an existing entry is a change to the DAG and is coordinated with the other lane.

`forwardRef` is treated as the sign of a cycle, not as a fix. When two modules would need each other, the operation moves to a coordinator in `workflows/` ([CON-01 §7.1](../design-docs/modules.md#71-folder-and-public-contract-conventions)) that imports both. Any exception is discussed with the team, in the Issue or the PR, before the check is relaxed.

### 14.4 Left for BEF-02, BEF-03 and BEF-04

| Ticket | Open dependency recorded by BEF-01 |
|---|---|
| BEF-02 [#41](https://github.com/nanonoir/Agendoxa/issues/41) | Resolved without code changes: the current composition already lets both lanes add modules. Registration and the place of `workflows/` are in [§8](#8-composition-in-nest) |
| BEF-03 [#42](https://github.com/nanonoir/Agendoxa/issues/42) | How two branches generate, review and test migrations without colliding in `drizzle/meta`; who edits each schema file, the seed and the integrity tests |
| BEF-04 [#43](https://github.com/nanonoir/Agendoxa/issues/43) | Resolved: the contracts are in `platform/context/` and `platform/transactions/`, and the doubles in `test/doubles/` ([§14.2](#142-paths-and-surfaces)). The PostgreSQL runner is [#62](https://github.com/nanonoir/Agendoxa/issues/62). The real context and permission check and their resolution in inbound adapters remain for #30. The HTTP mapping of `PermissionDeniedError`, `TenantNotFoundError` and the lock timeout is done ([§7](#7-http-conventions), #74) |

BEF-05 [#44](https://github.com/nanonoir/Agendoxa/issues/44) checks that both lanes test in isolation, in [`lane-independence.spec.ts`](../../apps/api/test/doubles/lane-independence.spec.ts).

- **Operational lane:** a consumer uses the context, the permission check (allowed and denied) and the runner double without the `identity` implementation.
- **Platform lane:** a consumer uses the runner double without catalog or bookings.
- **Imports:** the contracts and doubles import only `platform/context`, `platform/transactions` or Node, never a business module, Nest or the database package.

These are unit tests against doubles: they do not exercise rollback, locks or concurrency against PostgreSQL.
