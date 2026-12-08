# JOB-01 — Durable job queue with pg-boss

## Objective

Deliver the shared durable job scheduling and execution capability required by [JOB-01 #86](https://github.com/nanonoir/Agendoxa/issues/86) (roadmap decision [T-4](../../references/roadmap.md#23-decisiones-técnicas-tomadas-en-la-auditoría)) in reviewable increments:

1. **Unblock consumers early (before ADR acceptance):** deliver a framework- and ORM-neutral platform scheduler contract and a deterministic test double in `apps/api` so `RES-05` (`#95`), `MSG-05` (`#114`), and any optional `NOT-01` (`#117`) consumer can develop and unit-test their workflows immediately.
2. **Deliver durable PostgreSQL execution (after Level 3 ADR acceptance and Gate A):** integrate `pg-boss` `12.38.2` over the existing PostgreSQL 18 database with atomic transactional enqueueing, native `exclusive` deduplication, transactional best-effort cancellation (with pre-authorized post-commit fallback), standalone schema bootstrap/migration (`migrate: false` at runtime), an in-process NestJS worker, bounded retries, observability for `OPS-03` (`#128`), and real PostgreSQL 18 verification covering all mandatory reliability and cross-lane criteria.

Done when all criteria of [JOB-01 #86](https://github.com/nanonoir/Agendoxa/issues/86) pass against real PostgreSQL 18, [ADR-0005](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md) is `Accepted` with recorded team votes, and `ARCHITECTURE.md` and `AGENTS.md` reflect the delivered runtime.

## Review corrections (PRs #157–#163)

This is the active execution plan for the second review pass. The implementation and validation records below this section are historical until revalidated against the corrected chain.

| PR | Owns | Acceptance for this pass |
| --- | --- | --- |
| [#157](https://github.com/nanonoir/Agendoxa/pull/157) | ADR, index and plan | Document the [approval record](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md#agreement-record), distinguish DOC-03 application from general approval, verify INF-01 delivery, preserve ADR-0001–0004. |
| [#158](https://github.com/nanonoir/Agendoxa/pull/158) | Scheduler contracts | Normalize and validate UUIDs, preserve full identity and generation, reject invalid references and divergent keys; test the plain contracts. |
| [#159](https://github.com/nanonoir/Agendoxa/pull/159) | Deterministic double | Enforce open tenant scope and stored ownership; synchronize concurrent deduplication across commit and rollback without clock waits. |
| [#160](https://github.com/nanonoir/Agendoxa/pull/160) | Production adapter and migration CLI | Bind scope to tenant inside infrastructure, verify stored job ownership transactionally before cancellation, enforce migration credentials by environment, and verify on PG18. |
| [#161](https://github.com/nanonoir/Agendoxa/pull/161) | Nest worker | Opt in with `JOBS_ENABLED=true`; handle partial start, cleanup, retry and concurrent start/stop without hiding configured startup failures. |
| [#162](https://github.com/nanonoir/Agendoxa/pull/162) | PG18 reliability tests | Wait for terminal state and a subsequent metrics snapshot. Kill a test child after business commit and before ACK, recover with a fresh child, and verify one persisted effect. Run integration three consecutive times. |
| [#163](https://github.com/nanonoir/Agendoxa/pull/163) | Operational docs and validation record | Record provisioning, runtime privileges, failure recovery, lane coordination and actual acceptance evidence. Keep this plan active and #86 open until integration. |

- [x] Fetched and inspected all seven open PRs, bases and reviews; merged `origin/develop` at `b230997` into the first local branch. The index's only delta against `develop` is ADR-0005.
- [x] Recorded author vote and linked Nuria's approval. INF-01's HTTP mapping, module cycle verification and Drizzle operator rule are on `develop` via #136, #137 and #138. [#138's validation](https://github.com/nanonoir/Agendoxa/pull/138#validation) reports lint, types, unit, E2E and real PG18 integration; no missing INF-01 technical deliverable was identified. The cycle guard covers current modules and the synthetic Identity/Tenants cycle; real Identity and Bookings module wiring must still pass it when those modules land. Tracking/checklist and closure of [#74](https://github.com/nanonoir/Agendoxa/issues/74) remain with its owner.
- [x] Notified affected lanes in [#158](https://github.com/nanonoir/Agendoxa/pull/158#issuecomment-7511408991) and [#160](https://github.com/nanonoir/Agendoxa/pull/160#issuecomment-7511406117).
- [x] Merged each corrected predecessor into its successor without rewriting published history. Verified that each diff contains only its own scope and that the last head includes `develop` at `b230997`.
- [x] Validated the reconciled chain: frozen install, matching Drizzle instances, builds, lint, typecheck, format and diff checks, API unit/E2E/module checks, migration metadata, links and three consecutive final PG18 integration runs.
- [x] Completed independent architecture and acceptance review and revalidated the fixes (including the final focused check on the double).
- [x] PRs #157–#162 were merged into `develop` on 2026-12-08. PR #163 now targets `develop` and contains only the documentation handoff.
- [ ] Obtain final team review of [#163](https://github.com/nanonoir/Agendoxa/pull/163). No merge, issue closure, Projects updates, CI edits or OPS-01 work is authorized in this correction pass.

## Context

- **Base for this review pass:** `origin/develop` at `b230997` (#147), preserving the newer IAM-03 and MSG-02 work and the existing ADR-0001–0004 entries. Chained delivery branches (7 PRs):
  - PR `#157` (`docs/86-pg-boss-adr-0005` → `develop`, `Refs #86`): `ADR-0005` (`Accepted`), `decisions/README.md`, and this ExecPlan.
  - PR `#158` (`feat/86-scheduler-port-contracts` → `docs/86-pg-boss-adr-0005`, `Refs #86`): platform contracts and `SchedulerPort` (`apps/api/src/platform/jobs/`).
  - PR `#159` (`test/86-scheduler-double` → `feat/86-scheduler-port-contracts`, `Refs #86`): deterministic test double and specs (`apps/api/test/doubles/scheduler.double*`).
  - I2 (`feat/86-pg-boss-adapter-delivery` → `test/86-scheduler-double`, `Refs #86`): `pg-boss@12.38.2` transactional adapter, `@opentelemetry/api` workspace peer alignment, standalone `jobs:migrate` bootstrap, and PG18 adapter tests.
  - I3 (`feat/86-nestjs-jobs-worker-delivery` → `feat/86-pg-boss-adapter-delivery`, `Refs #86`): `PgBossWorkerService`, lazy `JobsModule`, `AppModule` wiring, `.env.example`.
  - I4 (`test/86-pg-boss-postgres-integration-delivery` → `feat/86-nestjs-jobs-worker-delivery`, `Refs #86`): full PG18 reliability, non-DDL runtime role, and cross-lane integration suite.
  - I5 ([#163](https://github.com/nanonoir/Agendoxa/pull/163), `docs/86-job-01-observability-closure` → `develop` after #162 merged, `Refs #86`): `ARCHITECTURE.md`, `AGENTS.md`, and the active ExecPlan validation record.
- **Current state:** `apps/api` runs NestJS 12 with a lazy PostgreSQL 18 pool (`apps/api/src/database/database.module.ts`), `TenantsModule` composing `DrizzleTransactionRunner` (`apps/api/src/platform/transactions/drizzle-transaction-runner.ts`), `apps/api/src/module-graph.spec.ts` enforcing an acyclic NestJS module graph (`forwardRef` forbidden; platform modules like `DatabaseModule` checked for cycles without entering business `allowedImports`), and platform test doubles in `apps/api/test/doubles/`. No queue package, job port, or background worker exists yet.
- **Authoritative references:**
  - [ADR-0005](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md) (`Accepted`, Level 3).
  - [CON-03 integration contracts](../../design-docs/integration-contracts.md#3-idempotency-transactions-and-recovery) (`INT-DM-03`, `INT-DM-04`, `INT-DM-10`, `INT-DM-11`).
  - [CON-01 module boundaries](../../design-docs/modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction) (`MOD-DM-08`).
  - [DOC-03 architecture governance](../../design-docs/governance.md) and [ADR conventions](../../design-docs/decisions/README.md).
  - [Backend module reference](../../references/backend-module-reference.md#8-composition-in-nest) (§8, §9, §14).
  - [Functional increment 01 roadmap](../../references/roadmap.md).
- **Verified upstream `pg-boss@12.38.2` facts (`timgit/pg-boss` tag `12.38.2`, inspected 2026-12-07):**
  - **Deduplication (`src/plans.ts`):** `standard` queues have **no** unique index on `singleton_key`. Only `policy: 'exclusive'` creates `job_i6`: `UNIQUE (name, COALESCE(singleton_key, '')) WHERE state <= 'active' AND policy = 'exclusive'` (where `JOB_STATES` order is `created < retry < active < completed < cancelled < failed`). Therefore every JOB-01 queue must use `policy: 'exclusive'` with a mandatory non-empty `singletonKey` bound to the full logical identity `(tenantId, kind, targetId, generation)`.
  - **Transactional cancellation (`dist/manager.js`, `dist/plans.js`, pinned `12.38.2`):** `cancel(..., { db })` uses the supplied connection for the update but a cache miss may use the pool to resolve the queue. `getQueue()` does not fill that cache. The adapter therefore locks and validates the owned row on the caller's transaction and applies the pinned SQL state transition on that same connection. No post-commit fallback is used.
  - **Schema migration separation (`src/cli.ts`):** `pg-boss` ships a standalone CLI (`pg-boss migrate`, `create`, `version`, `doctor`) and supports `migrate: false` on runtime `PgBoss` instances so NestJS needs no DDL privileges during normal execution.
- **Concurrent lane & `INF-01` status (verified 2026-12-07):**
  - [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74): PRs [#136](https://github.com/nanonoir/Agendoxa/pull/136) (HTTP error mapping), [#137](https://github.com/nanonoir/Agendoxa/pull/137) (`TenantsModule` runner composition + `module-graph.spec.ts` cycle check), and [#138](https://github.com/nanonoir/Agendoxa/pull/138) ([ADR-0004](../../design-docs/decisions/ADR-0004-drizzle-orm-in-api-adapters.md): direct `drizzle-orm` operators via `"catalog:"` in `pnpm-workspace.yaml`) are **all merged on `develop` (`d359f91`)**, fully lifting the `INF-01` dependency.
  - [MSG-01 #110](https://github.com/nanonoir/Agendoxa/issues/110): PR [#135](https://github.com/nanonoir/Agendoxa/pull/135) is **merged on `develop`** with `ADR-0002` and `ADR-0003` (`Proposed`, pending team vote) and narrows `NOT-01 #117` to internal CRM projections that no longer require `JOB-01` as a mandatory gate unless durable projection recovery needs it.
  - [IAM-03 #82](https://github.com/nanonoir/Agendoxa/issues/82): local branch `feat/82-atomic-session-management` reserves `ADR-0001`.
  - [AGT-01 #118](https://github.com/nanonoir/Agendoxa/issues/118): local branch `feat/118-agent-runtime-contract` reserves no ADR; coordinates its private `agent_checkpoints` schema provisioning/privileges with platform and infra lanes.

## Scope

### Included

1. **Documentation & governance artifact (Iteration 0 — `docs/86-pg-boss-adr-0005`):** `ADR-0005` (`Accepted`) + `decisions/README.md` index entry + this incremental ExecPlan.
2. **Platform job contracts & deterministic test double (Iteration 1 — split across `feat/86-scheduler-port-contracts` and `test/86-scheduler-double`):**
   - Plain TypeScript contracts in `apps/api/src/platform/jobs/` (`ScheduledAction`, `JobKind`, `ScheduleResult`, `CancelActionRef`, `SchedulerPort`, `SCHEDULER_PORT`, canonical `dedupeKey` identity builder/validator, `JobHandler`, `JobExecutionContext`, `JobRetryPolicy` presets, `JobObservabilityPort`, `ReconciliationRunner` hook contract).
   - Deterministic in-memory double in `apps/api/test/doubles/scheduler.double.ts` with controllable clock, manual due-job execution, explicit redelivery/crash simulation, concurrent cancel-race simulation, stale-generation execution, retry exhaustion, and `RecordingTransactionRunner` scope/event staging without editing `transaction-runner.double.ts`.
3. **Real `pg-boss` `12.38.2` adapter & transactional Drizzle integration (Iteration 2 — post-Gate A):**
   - Pinned `pg-boss@12.38.2` dependency in `apps/api` and direct `sql` import from `drizzle-orm` via pnpm catalog (per `INF-01` PR `#138` / `ADR-0004`).
   - Transactional enqueue via `fromDrizzle(transactionOf(scope), sql)` on `policy: 'exclusive'` queues with mandatory full-identity `singletonKey`, and verified transactional `boss.cancel(..., { db })` (with pre-authorized post-commit fallback only if PostgreSQL 18 testing shows an incompatibility).
   - Dedicated standalone schema bootstrap/migration command (`pg-boss migrate` / workspace script) with `migrate: false` on runtime NestJS workers, keeping `pgboss` strictly outside `packages/database/drizzle/`.
4. **In-process NestJS worker & lifecycle (Iteration 3 — post-Gate A):**
   - Platform `JobsModule` wiring aligned with `INF-01` (`module-graph.spec.ts` green, zero cycles, zero `forwardRef`), lazy startup/shutdown preserving `GET /health` and in-memory E2E `AppModule` compilation.
   - Per-queue `exclusive` creation & cache pre-warming, bounded concurrency/polling/retention, payload version guard, tenant-scoped execution wrapper, and external-send non-blind-retry policy support.
5. **Real PostgreSQL 18 integration suite & observability hooks (Iterations 4–5 — post-Gate A):**
   - Full mandatory validation suite against isolated disposable PostgreSQL 18 child databases.
   - Read-only observability snapshot (`getQueueStats` wrapper) and secret-free structured failure logs for `OPS-03`.
   - Startup/periodic owner-reconciliation hook contract (without implementing consumer business reconcilers).
   - Updates to `ARCHITECTURE.md`, `AGENTS.md`, and `docs/references/backend-module-reference.md` once real runtime code lands.

### Explicitly out of scope

- **OPS-01 (`#126`), OPS-02 (`#127`), OPS-03 (`#128`) implementation:** Docker Compose changes, VPS provisioning, Cloudflare/Nginx edge config, CI/CD deploy pipelines, external backups, alerting backends, extra permanent containers, or a custom jobs dashboard UI.
- **Redis / BullMQ or a separate worker process:** deferred by [ADR-0005](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md) pending measured operational evidence.
- **Preemptive custom outbox / transactional intent table + reconciler:** retained strictly as a fallback if Iteration 2 real PostgreSQL 18 verification of `pg-boss` + Drizzle atomicity or native deduplication fails; never built preemptively or substituted without explicit technical-owner approval.
- **Consumer domain handlers and migrations:** booking HOLD rules (`RES-05`), conversation intake/batching/WhatsApp transport (`MSG-05`), internal CRM notice projections (`NOT-01`), or any changes to `packages/shared`, `packages/database/drizzle/`, or contracts owned by other lanes.
- **Remote Git/GitHub actions without explicit authorization:** strictly local branches and commits only.

### Dependencies, gates, and cross-lane coordination

| Dependency / Gate | Type | Blocks | Does NOT block | Status / Coordination |
| --- | --- | --- | --- | --- |
| Technical owner approval of ADR-0005 & ExecPlan | Checkpoint gate | Iteration 1 code changes | Iteration 0 docs | **Satisfied (`2026-12-07`)** — authorized D1–D6 with ADR-0005 renumbering |
| Level 3 vote & acceptance of `ADR-0005` ([DOC-03 §6](../../design-docs/governance.md#6-acuerdos-y-desacuerdos)) | **Gate A** | Iterations 2–5 (`pg-boss` dependency, real adapter, worker, PostgreSQL integration) | Iteration 1 | **Satisfied** — author vote confirmed Dec 7; Nuria's formal approval published Dec 8. See the [agreement record](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md#agreement-record) |
| `INF-01 #74` PRs `#136`, `#137`, and `#138` (`ADR-0004`, `module-graph.spec.ts`, direct `drizzle-orm` via pnpm catalog) | **Gate A prerequisite** | Iteration 2–3 wiring & `fromDrizzle(tx, sql)` | Iteration 1 | **Satisfied (`origin/develop` `d359f91`)** — all `INF-01` blockers lifted |
| Shared files (`decisions/README.md`, `apps/api/package.json`, `pnpm-lock.yaml`, `apps/api/src/app.module.ts`, `.env.example`) | Shared-surface coordination | Uncoordinated merges | Isolated local branch work | `decisions/README.md` reconciled with `ADR-0004` on `d359f91`; coordinate remaining `ADR-0001` (`IAM-03`) and I2–I3 shared files in PR descriptions |
| Standalone `pgboss` schema bootstrap & DB role privileges | Cross-lane DB/infra coordination | Staging/production rollout | Local/test isolated child DBs | Coordinate non-Drizzle schema provisioning pattern with `AGT-01` (`agent_checkpoints`) and `OPS-01`/`OPS-03` |
| Consumers (`RES-05 #95`, `MSG-05 #114`, `NOT-01 #117`, `OPS-03 #128`) | Integration compatibility | Closing consumer integration criteria | Iteration 1 contract delivery | Share `SchedulerPort` + double immediately with `@gonzaloogv` (`RES-05`) and messaging lane (`MSG-05`); keep `NOT-01` optional; align metrics contract with `OPS-03` |

### Original delivery milestones and verification gates

The milestones below record the first delivery pass. The correction table and revised findings above supersede any earlier implementation detail, validation result or status that differs, including cache pre-warming for `boss.cancel`, the simulated crash, and plan archival before integration.

1. **PostgreSQL 18 verification of `boss.cancel(name, id, { db: fromDrizzle(tx, sql) })`:** Upstream `12.38.2` source (`src/manager.ts`) confirms `{ db }` support, so `SchedulerPort.cancel(scope, ref)` is frozen in Iteration 1. Iteration 2 must prove real transactional commit and rollback on PostgreSQL 18 (with pre-warmed queue cache so `getQueueCache` performs no separate pool query). Only if runtime testing reveals an incompatibility will the pre-authorized post-commit fallback be triggered (and escalated before breaking any delivered consumer contract).
2. **PostgreSQL 18 verification of `policy: 'exclusive'` + full-identity `singletonKey`:** Upstream `12.38.2` source (`src/plans.ts`, `job_i6`) confirms uniqueness across `state <= 'active'`. Iteration 2 & 4 must prove on PostgreSQL 18 that duplicate enqueues return `already_scheduled` and newer generations for the same `targetId` are never suppressed. If native deduplication fails the contract, STOP and present evidence and alternatives before adding any custom mechanism.
3. **Standalone schema bootstrap & least-privilege runtime verification:** Confirm `pg-boss migrate` (via dedicated workspace script) initializes/upgrades the `pgboss` schema and that the NestJS runtime operates cleanly with `migrate: false` and a non-DDL database role.

## Execution plan

### Gate overview: what can run before vs after Gate A

| Iteration | Deliverable | Can execute before Gate A? | Gate status |
| --- | --- | --- | --- |
| **Iteration 0** | `ADR-0005` (`Accepted`), `decisions/README.md`, this reconciled ExecPlan (`docs/86-pg-boss-adr-0005` → `develop`) | **Yes** | **Completed** |
| **Iteration 1** | Platform `SchedulerPort` contracts (`feat/86-scheduler-port-contracts`) + deterministic test double & specs (`test/86-scheduler-double`) | **Yes** — unblocks `RES-05` & `MSG-05` immediately | **Completed & validated** |
| **Gate A** | Team approval on `ADR-0005` (`Accepted`) + `INF-01` PR `#138` (`ADR-0004`) merged on `develop` (`d359f91`) | **GATE** | **Satisfied (`2026-12-07`)** |
| **Iteration 2** | `pg-boss@12.38.2` adapter, `exclusive` policy, transactional `fromDrizzle(tx, sql)` enqueue/cancel, standalone `pg-boss migrate` script, atomicity spike | **Unblocked (local only until push authorized)** | Ready after PRs 1–3 published |
| **Iteration 3** | In-process NestJS worker (`JobsModule`, `migrate: false`), queue pre-warming, policies, payload version guard, idempotency wrapper, graceful shutdown | **Unblocked (local only)** | Depends on I2 |
| **Iteration 4** | Real PostgreSQL 18 integration test suite proving all 7 mandatory reliability/compatibility criteria | **Unblocked (local only)** | Depends on I2–I3 |
| **Iteration 5** | `OPS-03` observability snapshot + reconciliation hook contract + canonical docs updates + plan archival | **Unblocked (local only)** | Depends on I4 |

---

### Iteration 0 — ADR-0005 formalization and ExecPlan reconciliation (`docs/86-pg-boss-adr-0005`)

1. Renumber the pg-boss ADR to [ADR-0005](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md) (`Proposed`, Level 3) on updated `origin/develop` (`6d377cd`), avoiding collision with `INF-01` PR `#138` (`ADR-0004`).
2. Incorporate D1–D5 and upstream `pg-boss@12.38.2` verified facts (`policy: 'exclusive'` + full-identity `singletonKey`, transactional `boss.cancel(..., { db })` with pre-authorized post-commit fallback, standalone `pg-boss migrate` / `migrate: false` runtime, and `INF-01` PRs `#136`/`#137` merged + PR `#138` status).
3. Update [`docs/design-docs/decisions/README.md`](../../design-docs/decisions/README.md) cleanly on top of `ADR-0002` and `ADR-0003`.
4. Commit locally on `docs/86-pg-boss-adr-0005`.

### Iteration 1 — Platform scheduler contract and deterministic test double (`feat/86-scheduler-port-and-double`)

*Target files (new, isolated from other lanes; zero edits to `transaction-runner.double.ts` or `lane-independence.spec.ts`):*
- `apps/api/src/platform/jobs/scheduled-action.ts`
- `apps/api/src/platform/jobs/scheduler-port.ts`
- `apps/api/src/platform/jobs/index.ts`
- `apps/api/src/platform/jobs/scheduled-action.spec.ts`
- `apps/api/test/doubles/scheduler.double.ts`
- `apps/api/test/doubles/scheduler.double.spec.ts`

*Concrete steps:*
1. **Define plain TypeScript contracts** (zero imports from `@nestjs/*`, `drizzle-orm`, `@agendoxa/database`, or `pg-boss`):
   - `ScheduledAction` matching [CON-03 INT-DM-04/10](../../design-docs/integration-contracts.md#int-dm-04--enqueue-through-the-initiating-transaction): `version: 1`, `tenantId`, `kind: JobKind`, `targetId`, `generation`, `dueAt` (UTC RFC 3339 instant), `dedupeKey`. Provide `buildScheduledActionDedupeKey({ tenantId, kind, targetId, generation })` and pure runtime validation (`validateScheduledAction` / `UnsupportedJobVersionError` / `InvalidScheduledActionError`) that rejects unknown versions, empty identifiers, invalid RFC 3339 UTC instants, non-matching/empty `dedupeKey`, or unexpected extra keys.
   - `JobKind` union aligned with CON-03 §9 (`booking.hold-expiry.v1`, `booking.correction-expiry.v1`, `waitlist.*`, `notification.dispatch.v1`, `notification.status-recovery.v1`, `invitation.dispatch.v1`, `conversation.group.v1`, `conversation.batch-ready.v1`, `conversation.ai-return.v1`, `evidence.*`, `customer.deletion-execute.v1`, `asset.deletion-execute.v1`).
   - `SchedulerPort` and `SCHEDULER_PORT` Symbol token:
     - `enqueue(scope: TransactionScope, action: ScheduledAction): Promise<ScheduleResult>` returning `{ kind: 'scheduled'; jobId: string } | { kind: 'already_scheduled' }`. Deduplication identity matches the complete logical action identity (`tenantId`, `kind`, `targetId`, `generation` via `dedupeKey`), rejecting live duplicates without suppressing a newer generation on the same `targetId`.
     - `cancel(scope: TransactionScope, ref: CancelActionRef): Promise<void>` where `CancelActionRef` carries `{ tenantId: string; kind: JobKind; jobId: string }` (frozen for transactional best-effort cancellation per upstream `pg-boss@12.38.2` verification; documents that consumers opting into cancellation persist `jobId` returned by `enqueue`, while others skip `cancel` and rely on mandatory generation revalidation).
   - `JobHandler`, `JobExecutionContext`, `JobRetryPolicy`, and `ReconciliationRunner` contracts:
     - Explicit retry profiles: `SAFE_DB_RETRY_POLICY` (`retryLimit: 5`, `retryDelaySeconds: 1`, `retryBackoff: true`, `retryDelayMaxSeconds: 30`) and `EXTERNAL_SEND_NO_BLIND_RETRY_POLICY` (`retryLimit: 0`).
   - `JobObservabilityPort` and `JOB_OBSERVABILITY_PORT` Symbol token (read-only snapshot for `OPS-03`: `readyCount`, `activeCount`, `deferredCount`, `failedCount`, `failedDelta`, `readyOldestSeconds`, `capturedAt`, plus secret-free terminal-failure log metadata).
2. **Build `DeterministicSchedulerDouble`** in `apps/api/test/doubles/scheduler.double.ts`:
   - Integrates optionally with `RecordingTransactionRunner` **without modifying `apps/api/test/doubles/transaction-runner.double.ts`**: validates open scopes via `runner.use(scope, 'scheduler.enqueue' | 'scheduler.cancel')` and resolves commit/rollback staging by inspecting `runner.events` so staged enqueues and cancellations apply on `commit` and are discarded on `rollback` (mirroring `exclusive` live-state deduplication and transactional cancel semantics in unit tests, while explicitly stating it does **not** prove PostgreSQL atomicity).
   - Provides controllable virtual clock (`now()`, `advanceTo(instant)`, `advanceByMs(ms)`), `runDue(handlers)` for eligible due jobs, `redeliver(jobId, handlers)` to simulate post-commit/pre-ack crash redelivery, `runWithConcurrentCancel(jobId, handlers, onWhileActive)` for cancel-vs-active races, stale-generation delivery, bounded retry execution transitioning to terminal `failed`, and `getQueueStats(kind)` implementing `JobObservabilityPort`.
3. **Add focused unit & boundary tests:**
   - Validate payload schema, canonical `dedupeKey` identity, unknown version rejection, `exclusive` live-state deduplication vs newer generation independence, transactional staging/rollback via `RecordingTransactionRunner`, controllable due-time execution, redelivery idempotency harness, concurrent cancel races, bounded retries to terminal `failed`, `RES-05` (15 s admission margin) and `MSG-05` (5 s batching generation) consumer scenarios, and static import-boundary verification proving `platform/jobs` and `scheduler.double.ts` import neither NestJS, Drizzle, `@agendoxa/database`, nor `pg-boss`.
4. **Validate and independently review Iteration 1:** run `pnpm --filter @agendoxa/api lint`, `typecheck`, targeted `test` specs, `module-graph.spec.ts`, and `pnpm format:check`; run independent `reviewer` check; fix findings; update Progress/Validation in this ExecPlan; commit locally.

---

### Gate A

- [x] [ADR-0005](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md#agreement-record) `Accepted`, with two documented favorable positions on #157.
- [x] `INF-01 #74` PRs `#136`, `#137`, and [#138](https://github.com/nanonoir/Agendoxa/pull/138) ([ADR-0004](../../design-docs/decisions/ADR-0004-drizzle-orm-in-api-adapters.md), direct `drizzle-orm` catalog dependency in `apps/api`) merged on `origin/develop` (`d359f91`).
- [x] Shared-file, runner and provisioning impact communicated in [#160](https://github.com/nanonoir/Agendoxa/pull/160#issuecomment-7511406117) and [#161](https://github.com/nanonoir/Agendoxa/pull/161#issuecomment-7511510878).

---

### Iteration 2 — Real `pg-boss` `12.38.2` adapter and transactional Drizzle integration (`feat/86-pg-boss-adapter-delivery`)

*Delivered files:*
- `package.json`, `apps/api/package.json`, `pnpm-lock.yaml` (`pg-boss@12.38.2` pinned + `"@opentelemetry/api": "^1.10.0"` at workspace root preserving single `drizzle-orm@0.45.4` per `ADR-0004`)
- `apps/api/src/platform/jobs/pg-boss-config.ts` & `pg-boss-config.spec.ts`
- `apps/api/src/platform/jobs/pg-boss-bootstrap.ts` & `pg-boss-migrate.cli.ts` (`pnpm --filter @agendoxa/api jobs:migrate`, with `migrate: false`, `createSchema: false`, `persistQueueStats: false`, `reindex: false` at runtime)
- `apps/api/src/platform/jobs/pg-boss-scheduler.adapter.ts`
- `apps/api/test/jobs-pg-boss-adapter.integration-spec.ts`

*Concrete steps:*
1. Pin `pg-boss` to exact version `12.38.2` in `apps/api/package.json` and import `sql` directly from `drizzle-orm` (catalog-pinned per `ADR-0004` / PR `#138`).
2. **Standalone schema bootstrap/migration command (D4):**
   - Implement a standalone CLI/script (`apps/api/scripts/migrate-jobs.ts` / `pg-boss migrate`) targeting the dedicated non-public `pgboss` schema, strictly excluded from `packages/database/drizzle/` and `pnpm db:check`.
   - Configure runtime `PgBoss` instances with `migrate: false` so NestJS runtime never requires DDL privileges and needs no extra permanent container.
3. **Atomicity, deduplication, and cancellation verification spike first (D2, D3):**
   - Create queues with `policy: 'exclusive'` and pre-warm the queue cache at startup.
   - Implement `PgBossSchedulerAdapter.enqueue(scope, action)` calling `boss.send(action.kind, action, { db: fromDrizzle(transactionOf(scope), sql), startAfter: action.dueAt, singletonKey: action.dedupeKey, ... })`.
   - Implement `PgBossSchedulerAdapter.cancel(scope, ref)` calling `boss.cancel(ref.kind, ref.jobId, { db: fromDrizzle(transactionOf(scope), sql) })`.
   - Verify on PostgreSQL 18 against `DrizzleTransactionRunner` (`runTransaction` on a checked-out `pg.Client`) that:
     - Business write + `enqueue` commit together; business exception rolls back both writes without client leaks; enqueue failure rolls back business write.
     - `policy: 'exclusive'` + full-identity `singletonKey` rejects duplicate live jobs (`already_scheduled`) and never suppresses a newer `generation` for the same `targetId`.
     - `boss.cancel(..., { db })` cancels atomically inside `TransactionScope` and rolls back cleanly when the caller transaction aborts.
   - **Stop/escalation gates:**
     - If `fromDrizzle(tx, sql)` + `drizzle-orm@0.45.4` + `runTransaction` fails true atomicity or leaks connections, **STOP immediately** and escalate before implementing the transactional intent + reconciler fallback.
     - If native `exclusive` + `singletonKey` fails the deduplication contract, **STOP immediately** and present evidence and alternatives before adding any custom mechanism.
     - If transactional `boss.cancel(..., { db })` fails on PostgreSQL 18 despite upstream signature support, escalate before altering the delivered `SchedulerPort.cancel` signature to the pre-authorized post-commit fallback.

---

### Iteration 3 — In-process NestJS worker, lifecycle, and handler guardrails (`feat/86-nestjs-jobs-worker-delivery`)

*Delivered files:*
- `apps/api/src/platform/jobs/pg-boss-worker.service.ts`
- `apps/api/src/platform/jobs/jobs.module.ts` & `jobs.module.spec.ts`
- `apps/api/src/app.module.ts`
- `.env.example`

*Concrete steps:*
1. **NestJS composition (`JobsModule`):**
   - Compose `PgBoss` (`migrate: false`, `createSchema: false`, `persistQueueStats: false`, `reindex: false`), `SCHEDULER_PORT`, `JOB_OBSERVABILITY_PORT`, and `PgBossWorkerService` as a pure platform module importing no business modules (verified by `apps/api/src/module-graph.spec.ts`: zero cycles, zero `forwardRef`).
   - Keep provider construction **100% lazy / zero I/O** so `database.module.spec.ts`, `module-graph.spec.ts`, `GET /health`, and in-memory E2E tests (`AppModule` with overridden `DATABASE_CONNECTION`) continue passing without connecting to PostgreSQL.
   - Start `boss.start()`, ensure registered `exclusive` queues exist and are cached, and start workers in `onApplicationBootstrap` only when jobs are enabled.
   - Implement `onApplicationShutdown` calling `boss.stop({ graceful: true, timeout })`.
2. **Bounded queue and worker configuration:**
   - Bounded `pg-boss` connection pool alongside `@agendoxa/database`'s `max: 10`, explicit `pollingIntervalSeconds`, per-queue concurrency, `expireInSeconds`, finite `retentionSeconds` / `deleteAfterSeconds`, and `boss.on('error', ...)` structured secret-free error logging.
3. **Handler execution wrapper & idempotency guardrails:**
   - Validate `ScheduledAction` before invoking the handler; unknown `version` or malformed payload fails terminally (zero retries, zero domain effects, structured operational alert without payload dump).
   - Never hold the worker claim transaction open during handler execution or external calls; handlers enter `TransactionRunner.runInTenant(action.tenantId, ...)` for DB mutations and perform external I/O outside transactions.
   - Honor per-queue retry profiles (`SAFE_DB_RETRY_POLICY` vs `EXTERNAL_SEND_NO_BLIND_RETRY_POLICY`).

---

### Iteration 4 — Real PostgreSQL 18 integration test suite (`test/86-pg-boss-postgres-integration-delivery`)

*Target files:*
- `apps/api/test/jobs-pg-boss.integration-spec.ts`

*Mandatory test scenarios against a uniquely named disposable child database on PostgreSQL 18 (`DATABASE_URL_TEST`), bootstrapped via the standalone `pg-boss` migration helper and executed with `migrate: false`:*
1. **Real atomicity:** commit together; business rollback leaves zero queued jobs and no leaked connections; enqueue failure rolls back business write.
2. **Native deduplication & generation independence:** under `policy: 'exclusive'` with full-identity `singletonKey`, duplicate `enqueue` returns `already_scheduled` (single execution), while a newer `generation` for the same `targetId` returns `scheduled` and executes independently.
3. **Restart durability:** delayed job (`dueAt`) survives stopping/destroying the `PgBoss`/worker instance and starting a fresh instance, then executes once due.
4. **Post-commit / pre-ack crash recovery & zero duplicate effects:** simulated handler crash after business commit and before queue ack triggers redelivery that observes already-committed state/generation and leaves **exactly one** persisted business effect.
5. **Concurrent cancellation race & stale generations:** pending cancel stops execution; aborting caller transaction rolls back transactional cancel; cancel racing an active worker leaves authoritative state consistent and obsolete executions become no-ops.
6. **Bounded retries & observable terminal failures:** retryable failures exhaust `retryLimit` with backoff and become visible as `failed` via `JobObservabilityPort.getQueueStats(kind)` and secret-free logs; unknown payload version fails terminally without retries or domain effects.
7. **Privilege separation & cross-lane compatibility:** runtime runs with `migrate: false` (verified with non-DDL role or schema-drift check); `module-graph.spec.ts` and existing E2E/`GET /health` stay green; `RES-05` (HOLD expiry + 15 s margin + confirm race), `MSG-05` (5 s batching generation + no blind resend), `NOT-01` (optional non-blocking consumption), and `OPS-03` (metrics snapshot + secret-free logs) compatibility verified.

---

### Iteration 5 — Observability hooks, reconciliation contract, and documentation (`docs/86-job-01-observability-closure`)

1. Finalize `JobObservabilityPort` (`getQueueStats` snapshot + terminal failure counts/oldest ready age) for `OPS-03 (#128)`.
2. Wire optional startup/periodic `ReconciliationRunner` registration hook per CON-03 §9 without implementing consumer-specific business queries in `JOB-01`.
3. Update canonical documentation once real implementation is verified: `ARCHITECTURE.md`, `AGENTS.md`, `docs/references/backend-module-reference.md`, and `docs/design-docs/decisions/README.md` (`Accepted` status after team vote).
4. Record validation evidence in #163. Keep the plan in `active/` until the chain is integrated and verified; archival and issue closure are outside this review pass.

## Progress

- [x] Explored `JOB-01 #86`, `CON-03`, `CON-01`, `DOC-03`, `roadmap.md`, `INF-01 #74` (PRs `#136`/`#137`/`#138` merged on `origin/develop` `d359f91`), `MSG-01 #110` (PR `#135` merged as `Proposed`), `AGT-01 #118`, and `IAM-03 #82`.
- [x] Verified upstream `timgit/pg-boss@12.38.2` source (`src/plans.ts` `exclusive` / `job_i6`, `src/manager.ts` transactional `cancel(..., { db })`, `src/cli.ts` `pg-boss migrate`, `src/adapters/drizzle.ts` `fromDrizzle`).
- [x] Reconciled `docs/86-pg-boss-adr-0005` with `origin/develop` (`d359f91`), moved `ADR-0005` to `Accepted`, updated `decisions/README.md` (with `ADR-0004` + `ADR-0005`), and lifted resolved Gate A blockers.
- [x] Publish chained PRs 1–3 (`#157` `docs/86-pg-boss-adr-0005`, `#158` `feat/86-scheduler-port-contracts`, `#159` `test/86-scheduler-double`, `Refs #86`, reconciled with `origin/develop` `5ddbd07`).
- [x] Gate A — Team approval on `ADR-0005` (`Accepted`) + `INF-01` PR `#138` merged on `develop`.
- [x] Iteration 2 (`feat/86-pg-boss-adapter-delivery`, `Refs #86`) — Pinned `pg-boss@12.38.2`, aligned `@opentelemetry/api` (`^1.10.0`) at workspace root preserving single `drizzle-orm@0.45.4` (`ADR-0004`), implemented `PgBossSchedulerAdapter` (`fromDrizzle(transactionOf(scope), sql)`), standalone `jobs:migrate`, zero-DDL runtime config, and PG18 adapter integration tests (`3/3` PASS).
- [x] Iteration 3 (`feat/86-nestjs-jobs-worker-delivery`, `Refs #86`) — Implemented `PgBossWorkerService` (`exclusive` pre-warmed queues, `perJobResults: true` + `deadletter` for unknown versions/kind mismatch, guarded `ReconciliationRunner`, graceful shutdown) and lazy `JobsModule` in `AppModule` + `.env.example`.
- [x] Iteration 4 (`test/86-pg-boss-postgres-integration-delivery`, `Refs #86`) — Implemented `apps/api/test/jobs-pg-boss.integration-spec.ts` proving all 7 mandatory reliability, non-DDL runtime role (`supervise` + `getQueueStats`), and cross-lane criteria on PostgreSQL 18 (`4/4` PASS; full API integration `21/21` PASS).
- [x] Iteration 5 (`docs/86-job-01-observability-closure`, `Refs #86`) — Updated `ARCHITECTURE.md` (preserving PR `#139`), `AGENTS.md`, and this active ExecPlan; independent review (`reviewer-i2-i5`) findings resolved and revalidated.
- [ ] Final integration & archival — Obtain approval for #163, integrate it in a separately authorized step, and verify the full chain and acceptance criteria on `develop`. Only then archive this ExecPlan and close #86. The PR itself does not close the issue.

## Decisions

### Approved by technical owner (`@nanonoir`, 2026-12-07 — original 6 + D1–D6)

1. Adopt `pg-boss` `12.38.2` on the existing PostgreSQL 18 database (subject to Level 3 collective team vote via [ADR-0005](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md)).
2. Run the initial worker in-process inside NestJS without adding Redis or extra permanent services/containers.
3. Persist business state changes and job enqueue atomically in the same `TransactionScope` (`MOD-DM-08`), importing `sql` directly from `drizzle-orm` via pnpm catalog per `INF-01` PR `#138` (`ADR-0004`).
4. Use native `pg-boss@12.38.2` **`exclusive`** queue policy (`job_i6`) with mandatory full-identity `singletonKey` `(tenantId, kind, targetId, generation)` paired with mandatory handler idempotency (D2; never assume `standard` + `singletonKey` deduplicates).
5. Adopt best-effort transactional cancellation `cancel(scope, ref)` by `jobId` inside `TransactionScope` (verified against upstream `pg-boss@12.38.2` `src/manager.ts`), with post-commit best-effort cancellation as pre-authorized fallback only if PostgreSQL 18 verification uncovers an incompatibility (D3).
6. Use a standalone bootstrap/migration command (`pg-boss migrate`) outside Drizzle migrations, keeping normal NestJS runtime on `migrate: false` without DDL privileges (D4).
7. Deliver the platform port and deterministic test double first (Iteration 1) to unblock `RES-05` and `MSG-05` before formal ADR acceptance; execute Iterations 2–5 **only** after Gate A is satisfied (D6).

### Cross-lane coordination & runtime gates

- **Governance:** [PR #157](https://github.com/nanonoir/Agendoxa/pull/157) records the ADR vote. This approval does not substitute for re-review of the corrected PRs or general approval of DOC-03.
- **ADR index merge order:** `docs/design-docs/decisions/README.md` is reconciled with `ADR-0002`, `ADR-0003`, and `ADR-0004` on `d359f91`; coordinate remaining `ADR-0001` (`IAM-03`).
- **Fallback escalation rules:** stop and escalate if Iteration 2 real PostgreSQL 18 tests fail atomicity (`fromDrizzle`), native `exclusive` deduplication, or transactional `cancel(..., { db })`.

## Validation

### Review pass on `origin/develop` b230997

- On Windows with Node 24.23.0 and pnpm 12.16.1: frozen install, all four workspace builds, workspace types, `format:check`, `db:check`, and `git diff --check` passed. Both Drizzle importers resolve to the same physical `drizzle-orm@0.45.4` peer instance.
- API unit tests: 22 files / 242 tests passed, including the contract, double, module graph and worker opt-in checks. API HTTP E2E: 4 files / 12 tests passed.
- After the independent-review fixes, `pnpm test:integration` ran three consecutive times against PostgreSQL 18.7 without integration cache. Each passed 25 API + 90 database tests. Each run proved that the first process died abruptly before ACK, the second recovered the active job through pg-boss maintenance, and two deliveries left one persisted effect. Three successful runs are not evidence of zero flakiness.
- Root lint passed after marking the double's synchronous scope check as intentionally not awaiting settlement; its focused unit tests and module graph passed again.
- CLI smoke on the isolated PostgreSQL service: production rejected implicit `DATABASE_URL`, used explicit migration credentials to provision a temporary schema, and redacted a simulated connection failure.
- Independent review reproduced two issues beyond the original comments: existing queues silently retained outdated retry settings, and non-persisted pg-boss snapshots omitted lag and failure deltas. #160 adds a read-only supplement without DDL or a durable counter. #161 reconciles mutable queue defaults and enforces the stricter retry limit for already-queued jobs; a stale retry cannot invoke a handler that forbids it. Both regressions passed their focused real PostgreSQL tests.
- Independent re-review passed both pg-boss suites (11 checks) and the restricted-role probes. It confirmed both blockers fixed. The remaining warning about the double's first `failedDelta` is addressed in #159; the first reading now establishes a baseline on either implementation. The operating guide records the sampling and rolling-deploy limitations. Final team re-review should explicitly check the ADR's transaction-only cancellation clarification.
- Checked 80 local Markdown links and anchors and verified the seven incremental branch diffs. Remote CI did not run: the repository workflow is limited to PRs to staging/main.

### Iteration 0 — Documentation & upstream verification (`docs/86-pg-boss-adr-0005`)

- Verified `origin/develop` (`6d377cd`), `INF-01` PRs `#136`/`#137` (merged), `INF-01` PR `#138` (`ADR-0004`), `MSG-01` PR `#135` (`ADR-0002`/`ADR-0003`), and `ADR-0005` availability.
- Verified upstream `timgit/pg-boss@12.38.2` source (`src/plans.ts`, `src/manager.ts`, `src/types.ts`, `src/adapters/drizzle.ts`, `src/cli.ts`).
- Initial ADR/ExecPlan reviewed independently by `reviewer` (`PASS WITH MINOR FINDINGS`; all 3 suggestions addressed); post-reconciliation review will run together with Iteration 1 review before stopping at Gate A.

### Iteration 1 — Platform contracts & deterministic test double (revalidated on `origin/develop` `d359f91`)

- `pnpm install --frozen-lockfile`: **PASS** (synced with `INF-01` PR `#138` / `ADR-0004` pnpm catalog).
- `pnpm --filter @agendoxa/shared build`, `pnpm --filter @agendoxa/database build`, `pnpm --filter @agendoxa/api build`: **PASS**.
- `pnpm --filter @agendoxa/api lint` (`oxlint --type-aware --deny-warnings src/ test/`): **0 warnings, 0 errors** (48 files).
- `pnpm --filter @agendoxa/api typecheck` (`tsc --noEmit`): **PASS**.
- `pnpm --filter @agendoxa/api test`: **13/13 files, 105/105 tests PASS** (including `scheduled-action.spec.ts` 6/6, `scheduler.double.spec.ts` 11/11, `lane-independence.spec.ts` 7/7, `module-graph.spec.ts` 8/8, and all `INF-01` error-mapping tests).
- `pnpm --filter @agendoxa/api test:e2e`: **4/4 files, 12/12 tests PASS**.
- `pnpm format:check`: **PASS**.
- **Independent review (`reviewer-i1` on `gemini-4-neon-medium`):** **PASS WITH MINOR FINDINGS** (0 blocking defects; all 4 non-blocking findings fixed and re-validated).
- **Explicit limits (not run and why):** `test:integration` and `test:db` were not run in PRs 1–3 because no `pg-boss` adapter or database mutation code exists yet (covered in Iterations 2–4). Iteration 1 doubles do **not** prove PostgreSQL atomicity, durability, or crash recovery.

### Iterations 2–5 — Real `pg-boss@12.38.2` adapter, NestJS worker, PG18 integration & closure (reconciled on `origin/develop` `5ddbd07`)

- **Key runtime discoveries resolved during implementation & independent review:**
  1. `pg-boss@12.38.2` statically imports `@opentelemetry/api` (`dist/telemetry.js`), which caused pnpm to split `drizzle-orm@0.45.4` into two peer instances (`@agendoxa/api` vs `@agendoxa/database`). Declaring `"@opentelemetry/api": "^1.10.0"` in the workspace root `package.json` restored a single instance (`pnpm -r why drizzle-orm` → `Found 1 version of drizzle-orm`), preserving [ADR-0004](../../design-docs/decisions/ADR-0004-drizzle-orm-in-api-adapters.md).
  2. `pg-boss@12.38.2` `validateRetryConfig` rejects `retryDelayMax` even when set to `undefined` if `retryBackoff: false`; `buildExclusiveQueueOptions` omits `retryDelayMax` unless `retryBackoff` is `true` and `retryDelayMaxSeconds > 0`.
  3. Independent review (`reviewer-i2-i5`, `gemini-4-neon-medium`) identified a critical runtime DDL issue: `persistQueueStats: true` and default `reindex: true` execute `CREATE/DROP TABLE` partitions and `REINDEX` during `#supervisePass()`, which would fail on UTC day rollover under a non-DDL runtime role. Setting `persistQueueStats: false` and `reindex: false` in `createRuntimePgBoss` makes runtime execution and supervision 100% DDL-free (verified on PostgreSQL 18 by calling `boss.supervise(queue)` + `getQueueStats(queue)` under the restricted non-DDL `runtimeRole`), while `getQueueStats` passes `{ limit: 1, force: true }` (internally rate-limited and vacuum-safe in `pg-boss`). All 5 non-blocking review suggestions were also applied (`isJobKind` check in `cancel`, `{ limit: 1 }` in `getQueueStats`, post-startup & reentrancy guards in `PgBossWorkerService` reconcilers, `action.kind === registered.kind` `deadletter` guard, and ExecPlan alignment).
  4. Using `perJobResults: true` in `boss.work` allows unknown/invalid payload versions and queue-kind mismatches to return `{ id, status: 'deadletter' }`, failing terminally on attempt 1 with zero retries and zero domain handler calls.
- **Actual checks executed on reconciled `origin/develop` (`5ddbd07`) with real PostgreSQL 18 (`DATABASE_URL_TEST`, isolated disposable child DBs):**
  - `pnpm -r why drizzle-orm`: **PASS** (`Found 1 version of drizzle-orm`: `0.45.4`).
  - `pnpm --filter @agendoxa/shared build`, `pnpm --filter @agendoxa/database build`, `pnpm --filter @agendoxa/api build`: **PASS**.
  - `pnpm --filter @agendoxa/api test:integration`: **5/5 files, 21/21 tests PASS** (`database` 1/1, `jobs-pg-boss-adapter` 3/3, `jobs-pg-boss` 4/4, `public-services` 3/3, `transaction-runner` 10/10).
  - `pnpm --filter @agendoxa/api test`: **PASS** (all unit specs including PR `#139` `session-contract.spec.ts`, `module-graph.spec.ts`, `jobs.module.spec.ts`, `pg-boss-config.spec.ts`, `scheduled-action.spec.ts`, `scheduler.double.spec.ts`).
  - `pnpm --filter @agendoxa/api test:e2e`: **4/4 files, 12/12 tests PASS**.
  - `pnpm --filter @agendoxa/api lint` (`oxlint --type-aware --deny-warnings`), `typecheck`, `pnpm db:check`, `pnpm format:check`, `git diff --check`: **PASS**.
- **Explicit limits (not run and why):** GitHub Actions CI runs only on PRs to `staging`/`main` (`DOC-02`); production VPS capacity, Cloudflare/Nginx edge, and backup/restore drills belong to `OPS-01`/`OPS-03`.

## Final implementation outcome

PRs #157–#162 are on `develop`; the documentation handoff (#163) still awaits approval and integration. Keep this plan in `active/` and JOB-01 #86 open until the full chain is verified on `develop`. The platform does not deliver OPS-01 deployment/credentials provisioning, OPS-03 monitoring/restore, or RES-05 and MSG-05 business handlers. See [operating instructions](../../../ARCHITECTURE.md#durable-jobs-contracts-and-operation).
