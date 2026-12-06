# Current architecture

Agendoxa is a workspace foundation with a first core-persistence increment and one end-to-end reference module, not an implemented booking system. This document describes observable code; the [design docs index](docs/design-docs/index.md) catalogs the target direction and persistence boundaries.

## Runtime boundaries

The web and API are separate applications. Both depend on `@agendoxa/shared`; only the API depends on the server-only `@agendoxa/database`.

```text
apps/web  ---> packages/shared <--- apps/api

apps/web  --HTTP /api/v1--> apps/api

apps/api  ---> packages/database ---> PostgreSQL
```

The web reaches data only over HTTP; it never imports API internals or the database package.

- **Web:** `apps/web/src/app/layout.tsx` defines the root layout (`lang="es"`), fonts, and the Agendoxa title and description. `page.tsx` renders a Next.js starter page and parses a local sample with the shared health schema. `(public)/businesses/[slug]/page.tsx` is a Server Component that fetches the public services endpoint through `src/lib/api/public-catalog.ts` (server-only `API_BASE_URL`, default `http://localhost:3001`) and lists the business's active services. The route is provisional and is not the landing: there is no business profile yet. `(public)/layout.tsx` is the public area's layout and passes its pages through unchanged. The CRM skeleton is `crm/[tenantId]/layout.tsx`, one private layout with links to Operation (`/crm/[tenantId]`) and Configuration (`/crm/[tenantId]/settings`) that keep the `tenantId`; `/login` and `/select-business` are static entries. None of them has a session, a route guard or authenticated calls: the `tenantId` in the URL grants nothing and the pages show no private data. Lanes and the planned sign-in flow are in [the frontend map](docs/design-docs/target-architecture.md#71-frontend-work-lanes-and-entry-points-fef-01). `globals.css` supplies Tailwind, neutral semantic color tokens for light and dark mode, and visible keyboard focus; `src/components/` holds the shared `SectionHeader` and `NavLink`, used by both CRM sections and their navigation.
- **API:** `main.ts` loads the repository-root `.env` when present, applies `configureHttp` (`/api/v1` prefix except `GET /health`, and RFC 9457 problem details for every error) and enables shutdown hooks. `AppModule` imports `DatabaseModule`, which supplies one lazy connection per application and closes its pool on shutdown, and `CatalogModule`. `GET /health` still returns `{ "status": "ok" }` without querying PostgreSQL; it is a liveness check.
- **Modules:** `apps/api/src/modules/catalog` implements `GET /api/v1/public/businesses/{slug}/services` with an inbound HTTP adapter, a use case, a persistence port and a Drizzle adapter. `modules/tenants` only resolves a public slug to a tenant ID through its `contracts/` surface. `platform/http` holds the shared HTTP setup. `platform/context` declares a plain contract for a validated tenant and actor context with a permission check; it has no production implementation yet. `platform/transactions` declares a tenant-guarded transaction runner with an opaque scope. `DrizzleTransactionRunner` implements it: it runs one PostgreSQL transaction through `runTransaction` of `@agendoxa/database`, which returns the pooled connection or discards it even when `BEGIN` or `ROLLBACK` fails, with `SET LOCAL lock_timeout` (5 s) and first locks the tenant row `FOR NO KEY UPDATE` through `tenants`' `DrizzleTenantGuard`. `TenantsModule` provides it as `TRANSACTION_RUNNER`; no use case calls it yet. Test doubles for both contracts are in `apps/api/test/doubles`. The structure and its rationale are in the [backend module reference](docs/references/backend-module-reference.md).
- **Shared contracts:** `packages/shared/src/index.ts` exports `healthResponseSchema` and re-exports the CON-02 schemas created so far from `src/contracts/`: `uuidSchema`, `moneySchema`, `slugSchema`, `publicServiceSchema`, `publicServiceListSchema` and `problemSchema`, with their inferred types. Consumers resolve the package's compiled `dist/index.js` and declarations, not another app's source.
- **Persistence:** `packages/database` exports the Drizzle/node-postgres connection and 17-entity core schema. Versioned migrations enforce same-tenant references, scope uniqueness, monetary/range checks, active-occupancy GiST exclusion and history safeguards. Migration/seed scripts are explicit. [The increment design](docs/design-docs/rep-02-core-persistence.md) lists deferred fields, partial T-01/T-05 coverage and the RLS evaluation. Only the `services` read and the public tenant lookup have adapters; authorization, policy resolution and full lifecycle use cases are not implemented.
- **Local PostgreSQL:** Compose provides a persistent development service and a separate tmpfs integration profile, with loopback ports. Database integration tests create unique child databases, not development tables.

There are no implemented booking use cases, authentication, tenant authorization, messaging/AI integrations, payment processing or background jobs. The public catalog's tenant comes from the slug and selects what to display; it authorizes nothing. Database integrity is not authorization or RLS; constraints do not filter reads, so every adapter filters by `tenant_id`. The starter page's external links are not product integrations; its Geist fonts are bundled from the `geist` package, so the web build does not download fonts.

## Build and verification boundaries

pnpm discovers `apps/*` and `packages/*`. Turbo tasks depend on dependency builds through `^build`. Shared and database emit JavaScript/declarations through TypeScript, API builds through Nest, and web through Next.js. Database also supplies migration, seed and integration commands.

API uses ESM with NodeNext resolution and `.js` relative imports; web uses bundler resolution with `@/*` mapped to `src/*`. Workspace TypeScript strictness comes from `tsconfig.base.json`, with local overrides. No cross-app runtime imports are present.

API unit tests check health, provider disposal, the catalog use case with an in-memory port and the context and transaction-runner test doubles, without PostgreSQL. Supertest E2E overrides the database provider and ports, and checks the health response and the public services contract, including problem responses. Dedicated database/API integration configurations test real PostgreSQL constraints, migrations, seed, concurrency, Nest connection/shutdown, the public services endpoint against two tenants and the transaction runner (tenant guard, serialized writers of one tenant, missing tenant, rollback, lock timeout and pool recovery when `BEGIN`, `COMMIT` or `ROLLBACK` fails) in unique child databases. No browser tests exist. `.github/workflows/ci.yml` runs the root checks (`quality`) and both PostgreSQL suites against an ephemeral PostgreSQL 18 service (`database-integration`) on pull requests to `staging` and `main`; see the [DOC-02 design](docs/design-docs/doc-02-quality-ci.md). See [AGENTS.md](AGENTS.md) for commands.

## Current implementation versus target direction

[The preserved architecture proposal](docs/design-docs/target-architecture.md) describes the modular monolith, domain/application/adapter boundaries, feature-first web and shared booking use cases. Durable jobs, messaging/AI and production deployment remain target direction under review. The bounded persistence increment is documented separately and does not implement the complete architecture.

Keep portable contracts separate from server-only code; do not interpret the proposal's illustrative tree as a requirement to create empty packages or layers. Read the [product catalog](docs/product-specs/index.md) for expected behavior and deferred decisions before implementing business features.
