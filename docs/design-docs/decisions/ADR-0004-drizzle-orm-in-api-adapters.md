# ADR-0004 — Import Drizzle operators from `drizzle-orm` in API adapters

- **Status:** Proposed
- **Date:** 2026-12-07
- **Level:** 2 (shared)
- **Agreement:** Pending review of the PR by both backend lanes.
- **References:** [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74) (scope item 3), [backend guide §9](../../references/backend-module-reference.md#9-persistence-adapter), [modules MOD-DM-07](../modules.md#mod-dm-07-dependencies-only-point-to-lower-levels).

## Context

`@agendoxa/database` owns the Drizzle schema, the connection and `runTransaction`, and depends on `drizzle-orm`. `apps/api` had no direct `drizzle-orm` dependency: its adapters used the relational query API, whose callbacks receive the operators, and `@agendoxa/database` re-exported `eq` for the one query-builder query, the row lock of `DrizzleTenantGuard`. The re-export existed to avoid a second copy of `drizzle-orm`, whose types would not match the schema's tables.

## Problem

The writes of #30 and #31 need the query builder (row locks, conditional updates, `inArray`, `isNull`, raw `sql`), so the re-export list would grow with every new query. Each addition would be a change to a shared package for a need local to one adapter. The choice had to be made before those writes start.

## Decision

- `apps/api` declares `drizzle-orm` as a direct dependency. Both `apps/api` and `@agendoxa/database` take its version from the default pnpm catalog in `pnpm-workspace.yaml` (`"drizzle-orm": "catalog:"`), so the version is declared once.
- Code in `apps/api` imports operators and SQL helpers (`eq`, `and`, `sql`, …) from `drizzle-orm`. `@agendoxa/database` exports only its own surface: the connection, `runTransaction`, the transaction type and the schema. It re-exports no operator.
- Only persistence adapters (`modules/*/adapters/out/persistence`), `platform/transactions` and the tests that build query-builder queries import `drizzle-orm`. Application, domain and contract code never do; the boundary grep of the backend guide §12 already enforces it.

## Alternatives

- **Keep re-exporting, in one file, only what adapters use.** It keeps one manifest entry, but every new operator, helper or `SQL` type becomes a change to `@agendoxa/database` that both lanes must coordinate. Rejected because the list is expected to grow with #30 and #31.
- **Use only the relational query API.** Its callbacks provide the operators without any import, but it cannot express row locks such as `FOR NO KEY UPDATE` or most writes. Not enough.
- **Pin the same exact version in both `package.json` files, plus a test that compares them.** Equivalent result, but it adds a custom check for what the pnpm catalog provides natively.

## Consequences

- One `drizzle-orm` instance. Checked on 2026-12-07: with the same version, the lockfile resolves both importers to `drizzle-orm@0.45.4(@types/pg@8.23.1)(pg@8.23.1)`, `pnpm -r why drizzle-orm` reports one version, and the API typecheck passes with `and`, `eq` and `sql` from `drizzle-orm` applied to tables of `@agendoxa/database`.
- The remaining risk is version drift. With `0.45.2` declared in `apps/api`, pnpm installed two versions and the typecheck failed where an operator met a table (TS2345, TS2769). The catalog removes that drift, because neither manifest names a version.
- Updating Drizzle is one change to the catalog, reviewed as a shared change.
- It affects both backend lanes, because it changes `packages/database` (one export fewer) and `apps/api` (one dependency more).
- Reversible: re-adding a re-export and removing the dependency restores the previous state.

## Validation and transition

- `pnpm install --frozen-lockfile` passes and `pnpm -r why drizzle-orm` reports one version.
- The two former consumers of the `eq` re-export, `DrizzleTenantGuard` and the transaction runner integration test, import it from `drizzle-orm`. The guard's query is exercised only by the PostgreSQL integration test, which passes.

## Relations

- [Backend guide §9](../../references/backend-module-reference.md#9-persistence-adapter) states the rule for adapters and links here.
- [MOD-DM-07](../modules.md#mod-dm-07-dependencies-only-point-to-lower-levels): `drizzle-orm` is an infrastructure dependency of the adapters, not a dependency between modules; the module DAG does not change.
