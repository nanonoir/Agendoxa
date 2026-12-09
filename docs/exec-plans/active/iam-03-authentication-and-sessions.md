# ExecPlan — IAM-03 authentication and sessions

**State:** Deliveries 1, 1B and 2 are integrated into `develop`. The lane owner approved delivery 3 and decisions D1/D2 for local implementation only. Delivery 4 and remote writes remain unauthorized.

## Objective

Deliver [IAM-03 #82](https://github.com/nanonoir/Agendoxa/issues/82) as a complete CRM authentication capability. Release the session contract and fixtures first so ACC-01 can build with mocks. Finish with real PostgreSQL sessions, real same-origin web–API transport, and verified recovery from temporary failures. Passing against a double is not evidence of real integration.

## Context

The delivery 3 planning base is `origin/develop` at `b230997` (`docs/82-iam-pr3-plan`, Identity worktree). Its first-parent history contains #139–#146 (contracts, fixtures and Identity core verified with doubles) and INF-01 #136–#138. The prior worktree branch `feat/82-operator-session-revocation-delivery` was clean at `664e865`, an ancestor of that base, and was left untouched. The local `develop` checkout is in a different worktree and was not updated.

The database has users and memberships but no sessions; the API has application services and ports but no live session routes. [CON-02 §7.1](../../design-docs/api-contracts.md#71-identity-session-and-tenant-context), [OpenAPI](../../design-docs/api-contracts.openapi.yaml) and the shared schemas/fixtures are the wire baseline. [CU-17](../../product-specs/uc-02/use-cases.md#cu-17) covers sign-in. BEF-04 supplies the context and permission seams for [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81); a session and its membership list are not authorization to enter a tenant.

## Scope

- Sign-in, session lookup and sign-out at `/api/v1/session`; opaque persistent sessions, current-session logout, absolute expiration, active-membership summaries, CSRF, origin checks, progressive login limiting and load protection.
- SSR session forwarding, no-store behavior, and distinction between confirmed invalid sessions and temporary failures. Document the reference flow and verify it with [ACC-01 #102](https://github.com/nanonoir/Agendoxa/issues/102).
- Ship the four contracted session routes: `POST/GET/DELETE /api/v1/session` and `POST /api/v1/session/revoke-others`. Implement and prove the existing persistence ports for password change, operator reset and global disable, but do not expose those commands over HTTP or wire the operator. Do not ship a placeholder as a persistent or visible incident.
- No Redis, MFA, email verification, notification channel, offline CRM, production deployment, revocation UI or unrelated schema changes.

### Ownership and gates

| Area | IAM-03 owns | Coordination / gate |
|---|---|---|
| HTTP and web | Session shapes, status/reason, cookie, fixtures and a single reference transport | Nuria owns ACC-01 layout and UX; agree who lands the single `next.config`/HTTP-client change. Platform owns production ingress, trusted-proxy configuration and perimeter controls. |
| Context and errors | Authenticated user/session seam; session/origin/CSRF semantics | IAM-02 owns verified tenant context and permission resolution. Gonza uses BEF-04 and agrees permission keys with IAM-02. Agus owns INF-01 shared mapping for `PermissionDeniedError`, `TenantNotFoundError` and `55P03`; agree the seam for authentication errors without duplicating `platform/http` or treating every database error as temporary unavailability. |
| Persistence | Identity session schema/adapter and atomic revocation primitives | [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74) patches are integrated; the issue is still open. Use the low-level transaction boundary, not `runInTenant`, for global users. Follow the integrated Drizzle operator convention and coordinate migration ordering and module registration. |
| Dependencies | Bcrypt adapter and benchmark for the API workspace | Coordinate the API manifest/lockfile before editing. Verify asynchronous behavior and install/build on the supported runtime; do not introduce a workspace-wide authentication framework. |
| Alerts | Detect the transition to 30 failures and keep the block and public response independent of best-effort persistence | AUD-01 plus frontend coordinate the bounded write, database uniqueness, tenant-scoped query and rendering. Loss on infrastructure failure or restart is accepted; audit-only or mock evidence is not acceptance. |
| Sensitive commands | Reusable credential verification, independent login and reauthentication counters, and atomic session lifecycle interfaces | IAM-01/IAM-04 own command wiring and operation-specific reauthentication contracts. PLT-01 must not store or replay cookies or capture passwords in records or fingerprints. |
| Operational follow-ups | No scheduler or operator UI in IAM-03 | Session cleanup follows JOB-01 via platform; IAM-01 owns the per-instance CLI/TUI and coordinated, verifiable operator attribution with AUD-01 and platform. Neither blocks IAM-03. |

## Execution plan

Gate 0: the lane owner approved this ExecPlan and communicated team approval of [ADR-0001](../../design-docs/decisions/ADR-0001-crm-session-security.md). The formal GitHub vote record is not available here; do not infer votes or publish. Coordinate shared changes before integration. Work only in the assigned worktree. First base: agreed `develop`; dependent units use their predecessor until integrated. Recheck isolated diffs after any base update.

**Size budget (publication approval):** target **1,500 lines changed**, hard maximum **2,000 per PR**. Count additions and deletions of code, tests, fixtures and SQL against the actual base; report documentation, generated metadata and lockfiles separately. The previous 400/600 budget is historical evidence, not a publication gate. Preserve the ten existing delivery boundaries, including the 3F and 3G splits.

### Publication checkpoint

The lane owner authorized push and creation of exactly ten chained PRs with `Refs #82`, without merges, default `AppModule` activation or delivery 4. The original branches and reviewed commits through `8897268` remain untouched. Reconcile copies of each commit, in order, onto `origin/develop` at `5dba8d8` and use the immediate predecessor as the base of each dependent PR. Confirm distinct branches and diffs before pushing; no force push.

The base includes CAT-01 #165 (`0005_catalog-query-indexes`), CLI-01, AGT-01, JOB-01 and CFG-01. Preserve upstream `AppModule`, dependencies, lockfile, shared contracts and the tenant-scope transaction protections; reconcile only overlapping changes. Regenerate Identity's still-local migration against the integrated journal and snapshot, not by renaming `0005`. Run fresh and upgrade PostgreSQL 18 checks, relevant API/HTTP and static checks, and `db:check`. Independent review and any necessary fixes must pass before publication.

| Delivery and proposed branch | Changes | Acceptance before moving on |
|---|---|---|
| **1. Contracts and fixtures** — `feat/82-session-contracts` | Reconcile existing CU-17/CON-02 and OpenAPI as needed. Author schemas/exports and fixtures under `packages/shared`; no live API. Cover 72 UTF-8 bytes, unchanged response shape with 0/1/N memberships, session cookie and logout metadata, no-store, structured errors and uncertain-login recovery. | Validate schemas/fixtures against OpenAPI and existing `Problem`; exact contract and consumers reviewed, including Nuria's mock needs. Record discrepancies; mocks do not claim end-to-end completion. |
| **1B. Close-other-sessions contract** — `feat/82-close-other-sessions-contract` | Supplement to PR 1: OpenAPI, shared schema, fixtures and tests for the global reauthentication action. Define the narrow API-DM-10 exception and recovery after a lost response; no HTTP runtime or dependency on PLT-01. | Independently verify request validation, transport/security requirements, response/error shapes, no-cookie success and no automatic retry. Coordinate with ACC-01; mock evidence is not a working command. This branch does not block work on delivery 2. |
| **2A. Credential verification** | Reuse bounded asynchronous bcrypt, the 72-byte guard and the dummy verifier. | Node 24 validation, queue/capacity tests and bounded cost-12 calibration. |
| **2B.1 Admission policies** | Independent login and reauthentication counters, serialized per-key admission and bounded slots. | Test thresholds, resets, `Retry-After`, serialization, saturation and retention of live blocks directly against the limiter. |
| **2B.2 Credential admission and incident signal** | Connect those policies to the verified credential flow and bounded best-effort incident work. | Test equivalent public outcomes, independent policy routing, non-counting of verification overload/failure and independence from slow or failed incident writes. Do not retest the full threshold table here. |
| **2C.1 Current-session lifecycle** | Issue a fresh opaque token and persist its digest only; lookup and revoke the current session. Keep atomic issuance tied to the verified credential and active user. | With doubles, verify successful/denied issuance, stale snapshot and failed commit, independent simultaneous sessions, expiry without renewal and current-session logout. |
| **2C.2 Atomic self-service session management** | Add atomic own-password change and closing other sessions from authenticated context after reauthentication. No HTTP command or real writes. | Test rollback with doubles, both orders versus login, rejection before writing and preservation of the current session when closing others. |
| **2C.3 Atomic operator reset and global disable** | Complete the application/store boundary for operator reset and global disable: update the credential or user and revoke all sessions without replacement. Do not wire IAM-01 commands. | Test rollback, no replacement session, and both orders versus login with doubles. Verify PostgreSQL only after INF-01. **Stop here.** |
| **3. Persistence and live API** | Follow the ordered units and gates below after separate lane-owner authorization. | Real PostgreSQL and HTTP evidence, independent review, and ACC-01 contract compatibility; browser/tenant integration remains delivery 4. |
| **4. ACC-01 integration and acceptance** — `feat/82-session-web-integration` | Coordinate one same-origin rewrite/forwarding implementation; document the manual smoke and production requirements without deploying. Integrate actual session and membership dependencies and record acceptance against #82. No polling or new browser automation suite. | Manual browser smoke with real API/DB checks direct entry, internal navigation, two tabs, logout and denial on the next protected request, and outage recovery without false logout. Verify cookie scope, cache behavior and real tenant integration. Archive only after acceptance. |

### Delivery 3: technical approach

- **Schema and reads.** Add an Identity-owned session table keyed by the unique token digest, with global user FK, issued/absolute expiry and revocation timestamps, CSRF value and an index by user. No tenant, role, raw token or credential in a session row. Resolve the session against the current user; project only active memberships for that user from PostgreSQL, not permissions. Build the wire view explicitly so no database row or verifier can reach a response. Read failures are not empty membership lists.
- **Atomic writes.** Use `runTransaction(pool, work)` from `@agendoxa/database` with a bounded transaction-local lock wait; existing API adapters import operators from `drizzle-orm` under the workspace catalog. Do not invent a tenant or change the shared runner. Lock the user row before session writes and re-read state/snapshots and the initiating session as required by `SessionLifecycleStore`; all writes use the same transaction client. Bcrypt stays outside the lock, and cookies are emitted only after successful commit. Logout may first discover the owner by digest but must re-read validity and expiry after acquiring the user lock. Close-others preserves the initiator; a login that commits later may survive.
- **Internal administration.** Password change replaces the credential and all sessions in one commit; reset and disable revoke without replacement. For disable, acquire the same tenant guards as the tenant transaction path, sorted by tenant ID, before the global user lock. Re-read the complete membership set and the eligible Admins under the guards; reject a newly discovered unguarded tenant or any loss of the last active Admin. Arrange the same lock order or equivalent protection with IAM-01/IAM-04 membership writers before enabling their real commands. Do not open nested transactions or reimplement operator authorization.
- **HTTP composition.** Reuse `DatabaseModule`, shared schemas/profiles and the Identity core; compose one bounded bcrypt workload and one admission policy instance per process, with separate login and reauthentication counters. Register `IdentityModule` and its real dependency edges in the module graph, without `forwardRef`. Use route-local session resolution, exact configured Origin before credential verification, and constant-time CSRF comparison for cookie-authenticated mutations. Set/accept/clear only the selected cookie; do not trust forwarded headers for origin or cookie selection. `204` close-others has no cookie, body or idempotency record. Apply `no-store` to all private results and leave the public cache path untouched. If the post-commit view cannot be built, do not send a new cookie or claim rollback; use the contracted uncertain-login recovery.
- **Failures and observability.** Add a narrow typed way to provide the allowed session reasons to the existing problem renderer, not a second renderer. Preserve `401` only for conclusive invalid credentials/session, `403` with stable origin/CSRF/reauthentication reasons and `429` with `Retry-After`. For close-others, retain the minimum rejection cause from the locked read: invalid initiator → `401 session_required`; valid initiator but failed or stale password proof → `403 reauthentication_failed`, without exposing credential details or making another bcrypt attempt. Known temporary dependency failures, including global lock contention under D1, use `503 external_dependency`. No `401`, cookie clearing or automatic retry for either temporary condition. Treat uncertainty after commit as uncertainty, not evidence of rollback. Keep raw values, SQL parameters and unsanitized stacks out of errors, logs and traces, including parser failures and the generic filter's `500` path.
- **Admission outcome.** Under D2, keep the core's existing reset on conclusive bcrypt verification before the session transaction, separate from reauthentication. A stale snapshot or storage error never counts as a wrong password, and a rejected issuance never returns a cookie.

### Delivery 3: proposed review units

Budgets are estimates, not measured implementation diffs. Branch each unit from its predecessor (the first from refreshed `origin/develop`, carrying forward the approved plan). Keep unfinished routes unregistered and each unit buildable. Include acceptance tests with each unit.

| Unit | Scope and acceptance | Estimate (code + tests + fixtures + SQL) |
|---|---|---:|
| **3A — Session migration and reads** | Versioned schema; digest lookup, user directory and active membership projection. Migration on empty and upgraded disposable DBs; constraints, isolation and 0/1/N memberships. | 300–450 |
| **3B — Issuance and logout persistence** | Shared per-user transaction primitive; credential/state recheck, insert, revoke presented. Distinct connections, expiry at lock acquisition, current-vs-other logout, restart persistence and failure safety. | 320–450 |
| **3C — Self-service persistence** | Atomic change-password and close-others. Both orders against login; old credential/session denial, preserved initiator for close-others, rollback after partial writes. | 350–500 |
| **3D — Reset persistence** | Existing reset port only, with both login/reset orders, no replacement, rollback and other-user isolation. | 220–350 |
| **3E — Disable persistence** | Multi-tenant guard reuse, membership-set recheck and last-Admin invariant. Two different users and businesses, serialized competing disables, both orders versus login and rollback. No external operator command. | 360–540 |
| **3F — Composition and errors** | Wire private dependencies and the typed/redacted problem path, with no incomplete routes registered. Verify module graph, bounded composition, D1 failure and D2 counter behavior. | 320–500 |
| **3G — HTTP current session** | Activate `POST/GET/DELETE /session` with explicit profiles/origin, CSRF and contract checks. Exercise real HTTP-to-DB, outage recovery and public reads with a cookie. | 380–550 |
| **3H — HTTP close-others** | Activate `POST /session/revoke-others`: preserve the initiator, verify separate reauthentication, ensure no cookie/idempotency, test uncertain failure and match ACC-01 fixtures. | 280–420 |

Before requesting review, use `git diff --numstat <actual-PR-base>...<head>` and record both SHAs, authored additions/deletions, generated metadata, docs and lockfiles separately; also report the cumulative diff against refreshed `origin/develop`. Retarget and recheck isolated diffs after predecessor integration. Confirm migration order against other changes to `packages/database/drizzle` before review; never rewrite a migration already published or applied outside disposable local databases.

### Historical checkpoint after deliveries 1 and 2

After plan approval and applicable ratification, Implementer delivers only units 1 and 2, Reviewer verifies their acceptance independently, and Fix addresses findings. The orchestrator makes atomic local commits and reports branches/SHAs, functional and technical results, tests, review findings and fixes, satisfied and pending criteria, draft PR titles/bodies and the exact INF-01 needs with a draft message to Agus. No push, PR, GitHub comments or edits, integration merges, publication, writes to other worktrees, or unit 3 work. Wait for the owner's authorization.

Keep 2A, 2B and 2C as chained, independently reviewed increments. The 2B implementation was split into policy and integration diffs to respect the ceiling without reducing coverage. Report each diff against its actual base plus the cumulative diff against `develop`. Reuse verified code when updating bases; preserve local references rather than rewriting accepted history.

Report the individual diff and size for each PR against its actual base and the accumulated diff against `develop`, identifying base and head SHAs. Before local handoff and again as relevant before integration, complete the affected workspaces' checks and relevant suites; during implementation use focused feedback. Follow repository restrictions on full suites.

### Specification handoff for delivery 1

- In UC-02, correct CU-17's active-membership precondition and tenant-scoped session postcondition: the agreed #82 contract authenticates a global user with zero, one or several active memberships. An active membership is necessary to enter a business, not to obtain a session. Document confirmation via `GET /session` after an uncertain login without treating an already valid session as proof that the attempted login succeeded.
- In UC-03, record lifecycle, throttling and inline reauthentication as product rules, keeping implementation detail in the technical design. Keep the global security incident separate from the existing audit trail and customer incidents. Do not specify the later sensitive command endpoints here.
- Reconcile CON-02 and OpenAPI together: API-DM-06/09, the resolved portions of API-Q-08 and the session operations. Keep API-DM-10's existing login exception. Confirm stable origin-denial wording with ACC-01, do not require a new `reason` just to express `429`, and preserve identical account cooldown behavior and `Retry-After` for equivalent attempts against existing and unknown accounts. Apply temporary-failure semantics to the session endpoints now and carry them through authenticated consumers without conflating them with tenant denials.
- Verify the G-6 transport references and the #87 handoff; update only stale language. Do not change the mock gate, declare wider CON-02 ratification, or add real transport, alerts or credential writes in the contract delivery.
- Apply team-review feedback to the existing HTTP contract and fixtures: two explicit cookie profiles selected consistently by Nest and Next, exact Origin plus CSRF for cookie-authenticated mutations, public cache independence and secret redaction. PR 1 records close-other-sessions behavior without a route or a change to API-DM-10; PR 1B owns that wire contract and its explicit retry exception.

### PR #139 review checkpoint (delivery 1 only)

1. Reconcile the existing `/me` operation, CON-02 and fixtures: `200`, `401`, `404` and `503` all use `no-store`; temporary unavailability blocks access without revoking the session or signing the user out.
2. Verify the exact response matrix and resolved OpenAPI headers/references, run focused shared/API checks, and review the isolated diff against `develop`. No live endpoints, migrations or further IAM-03 deliveries.
3. Publish the validated correction and the cookie scope agreement in the existing PR. Link the ADR to the verified record without treating it as formal ratification if voting evidence is incomplete.

**Checkpoint outcome:** Closed for delivery 1 only. PR #139's delivery 1 review passed with no material issues. [ADR-0001](../../design-docs/decisions/ADR-0001-crm-session-security.md) links to the verified PR record of the owner-reported cookie-scope agreement. Formal voting evidence and the vote date remain pending, so the ADR remains `Proposed`. This does not advance or authorize any later delivery.

### PR #141 review checkpoint (delivery 2A only)

Reconcile with PR #139 without rewriting either branch. Reject expired waiters at handoff using monotonic time and reject invalid bcrypt costs before hashing the decoy. Document the fixed-cost policy after issuance, with any transition deferred. Verify delayed-timer handoff, invalid costs and the focused verifier/session checks. No live API, migrations or later IAM-03 deliveries.

**Checkpoint outcome:** Closed for delivery 2A only. The local branch was reconciled with #139 commit `cda24b2` (base integration commit `351776e`) without rewriting either branch. The delayed-timer handoff and invalid-cost regression tests both failed before the fix and passed afterward. Fixed bcrypt cost 12 applies after issuance; any future cost transition is deferred. Independent review passed; the optional slot-recovery assertion was applied and its focused rerun passed. No live API, migrations, or later IAM-03 delivery is included or authorized.

### PR #142 review checkpoint (delivery 2B.1 only)

Reconcile with PR #141 without rewriting history. Check cooldown before reserving capacity and after acquiring the per-key turn. Expire queued requests against a configurable monotonic deadline, preserving FIFO handoff and releasing global capacity without running the task. Verify both paths with focused regressions and keep later wiring out of scope.

**Checkpoint outcome:** Closed for delivery 2B.1 only. The branch incorporates #141 commit `4eb6ca9` via `a67c41a`; the plan conflict was resolved while preserving existing evidence. On Node 24.23.0, 24 focused admission/verifier/session tests passed, and the six admission tests passed again after the FIFO assertion was added. API lint, typecheck and build, root format check, and `git diff --check` passed. Independent review passed after the FIFO test. The isolated change is 590 code/test lines against #141 and covers configurable per-key deadlines and cooldown precedence. No HTTP wiring or later delivery is included or authorized.

### PR #143 review checkpoint (delivery 2B.2 only)

Reconcile with PR #142 and supply the new per-key wait setting in the test composition. Validate the existing password contract before admission and directory access. Defer incident recording until after the caller can receive the login result, reserving the existing bounded capacity before scheduling. Verify precedence and write ordering with focused regressions; no live API or persistence.

**Checkpoint outcome:** Closed for delivery 2B.2 only. The branch integrates #142 commit `7e23a76` via `62e08f5` without conflicts; the existing limiter and verifier were left untouched. Password-validation ordering and incident-deferral regressions failed before the fix and passed afterward. On Node 24.23.0, 28 focused tests passed; four admission tests were rerun after adding slot-release assertions for success and failure. API lint/typecheck/build, root format check and `git diff --check` passed. Independent review passed and optional coverage was improved. The isolated PR is 587 code/test lines. No wiring, infrastructure, persistence, or later delivery is included or authorized.

### PR #144 review checkpoint (delivery 2C.1 only)

Carry forward PR #143 and configure the limiter test seam. Test expiry while resolving the user and while waiting to revoke a presented session; enforce the deadline at each decision without introducing a persistence adapter.

**Checkpoint outcome:** Closed for delivery 2C.1 only. #143 commit `197a4bd` was integrated via `54320e2`. On Node 24, six focused lifecycle/admission tests passed; API lint, typecheck and build passed (rebuilding the database prerequisite first), as did the root format check and `git diff --check`. Independent review passed. The delivery is 600 authored code/test lines. This checkpoint adds no persistence adapter or live API and does not advance or authorize later IAM-03 stages.

### PR #145 review checkpoint (delivery 2C.2 only)

Carry forward PR #144. Revalidate the initiating session with the current clock under the user lock for both self-service mutations. Reject an invalid replacement password before reauthentication. Exercise both lock-time expiries and validation precedence without HTTP or persistence changes.

**Checkpoint outcome:** Closed for delivery 2C.2 only. #144 commit `aa7b3d1` was integrated via `14e81bf`; conflicts were resolved while preserving the base. On Node 24, nine focused session lifecycle/admission tests passed. API lint, typecheck and build, root format check, and `git diff --check` passed. Independent review passed. The isolated change is 600 authored code/test lines against the actual #144 base. No HTTP or persistence changes were included. This closes only this checkpoint; later IAM-03 stages remain active and unauthorized.

### PR #146 review checkpoint (delivery 2C.3 only)

Carry forward PR #145. Require coordination across all affected businesses in the deactivation transaction and model concurrent attempts in the double. Inject a failure after changing the user and during session revocation for both operator actions, then check full rollback. No production adapter or migration.

**Checkpoint outcome:** Closed for delivery 2C.3 only. #145 (`fa511ed`) was integrated via `64337dd`, with the plan conflict resolved. Contract/double coverage coordinates all membership tenants in stable order before locking the user, re-reads the membership set and aborts if it grows, and preserves the active-Admin invariant. Both operator actions verify rollback after the user change and after the first revocation, with state restored. Independent review passed after the membership-set safeguard. On Node 24, 38 focused tests, API lint/typecheck/build, root format check, and `git diff --check` passed. No production adapter, migration, or PostgreSQL atomicity claim; no transient publication status is recorded. This closes only checkpoint 2C.3; the ExecPlan remains active and later stages remain pending.

## Progress

- [x] Reconnaissance of IAM-03, IAM-02, consumers and `develop`.
- [x] Lane-owner direction and four delivery boundaries confirmed.
- [x] Specs reconciliation and design reviewed for planning; canonical contract changes remain in delivery 1.
- [x] Owner approved this ExecPlan and confirmed the team approval gate is satisfied for local implementation. No votes or publication are recorded here; GitHub coordination stays with the owner.
- [x] Delivery 1 implemented and accepted in independent re-review; local contract handoff prepared.
- [x] Owner communicated approval of ADR-0001 and approved the 2A/2B/2C split. Formal vote record not supplied.
- [x] Documented the lane owner's account of the WhatsApp vote in the PR 1 base; no formal GitHub record or publication performed.
- [x] Delivery 1 review amendments independently reviewed; the only finding was corrected in G-6.
- [x] PR #139 delivery 1 review checkpoint closed; no material issues, with evidence recorded below. This is not delivery advancement.
- [x] 2A evidence carried to the updated base and verified; PR #141 review checkpoint closed for delivery 2A only.
- [x] Delivery 1B contract implemented and independently accepted.
- [x] 2A evidence carried to the updated base and verified.
- [x] PR #142 delivery 2B.1 review checkpoint closed; admission policy evidence and independent review recorded below. No later delivery is advanced.
- [x] PR #143 delivery 2B.2 review checkpoint closed; focused ordering/incident evidence and independent review recorded below. No later delivery is advanced.
- [x] PR #144 delivery 2C.1 review checkpoint closed; expiry lifecycle evidence and independent review recorded below. No later delivery is advanced.
- [x] PR #145 delivery 2C.2 review checkpoint closed; lock-time expiry and validation-precedence evidence and independent review recorded below. No later delivery is advanced.
- [x] PR #146 delivery 2C.3 review checkpoint closed; membership coordination, invariant, rollback and focused validation evidence recorded above. No later delivery is advanced.
- [x] Original 2B and 2C local increments independently reviewed within the per-PR budget; PR review checkpoints tracked separately.
- [x] INF-01 implementation commits #136–#138 verified on the refreshed `origin/develop`; #74 remains open.
- [x] Explorer audited the integrated Identity code, contracts and outstanding dependencies.
- [x] Design resolved the implementation boundaries and identified a wire-contract decision before HTTP activation.
- [x] Specs reconciled the contract ambiguity and identified the login counter timing choice; canonical texts remain unchanged pending owner confirmation.
- [x] Lane owner approved delivery 3 (3A–3H) and D1/D2 for local implementation.
- [x] Refetched `origin/develop` (`b230997` unchanged); checked open `develop` PRs and known lane branch tips for competing database migrations. No competing migration found at inspection; repeat before publication.
- [ ] Implement and independently validate 3A–3H in order, subject to the coordination gates.
- [x] 3A schema and reads accepted after independent revalidation. `0005` was
  the local cut's numbering; PR #171 adds `0006_user-sessions` on top of
  `0005_catalog-query-indexes`, already integrated into `develop`.
- [x] 3B issue and presented-session revocation accepted after independent revalidation; no HTTP wiring.
- [x] 3C password change and close-others persistence accepted independently; no HTTP wiring.
- [x] 3D reset persistence accepted independently; no operator command.
- [ ] Deliveries 3 and 4 independently reviewed and accepted with real integration.

**Delivery 1 evidence:** independent initial review found four contract gaps. Fix preserved `session_required` for absent, expired or revoked sessions, declared `no-store` across all 13 session responses, aligned schema metadata, and removed non-wire public exports. Re-review passed with no blockers. Shared build, shared/API lint and typecheck, and 15 focused session/catalog tests passed. Functional scope: 435 lines including fixtures and tests; no runtime or real writes. ACC-01 confirmation of `origin_not_allowed` remains a coordination item, not a new authentication decision.

**Delivery 1 amendment evidence:** Node 24.23.0: ten contract tests, shared lint/typecheck/build, API lint/typecheck and targeted formatting passed; the cookie fixture round-trip and API typecheck were rerun after adding the fixture. Independent review confirmed the contract at 556 lines of code, tests and fixtures against `develop`, and identified stale language in G-6; G-6 now requires the selected cookie profile and no fallback. No runtime or real writes.

**PR #139 checkpoint evidence:** Commit `236c143` was pushed. On Node 26.13.1 / pnpm 12.16.1, shared build and database prerequisite build, shared/API lint and typecheck, root formatting, ten focused Vitest session tests, `git diff --check`, and a conflict-free `git merge-tree` check against `d359f91` passed. Redocly 2.78.0 lint reported only the preexisting `info-license` informational finding. The `/me` bundle regression was verified for `200`/`401`/`404`/`503`: each requires `no-store`, with no `Set-Cookie`; the bundle has 57 paths, 78 operations and 1020 references, and was identical outside `/me`. The PR contains 566 authored code/test/fixture lines. Independent review passed with no material issues. Cookie scope agreement is verified in the PR reply above, based on the owner's report; formal voting evidence/date remain pending and ADR-0001 is Proposed. No live endpoint, migration, merge, or subsequent delivery is included.

**Reconciliation and delivery:** rebuild approved diffs on `origin/develop` (`6d377cd` at inspection) without rewriting the reviewed local branches. Keep MSG-01 and INF-01 changes from the base. PR 1 targets `develop`; PR 1B and 2A target PR 1; 2B.1 through 2C.3 target their immediate predecessors. Verify each actual-base diff, the 600-line ceiling, and focused local checks. No merge or delivery 3.

**INF-01 compatibility:** #136 centralizes `TenantNotFoundError` → `404`, `PermissionDeniedError` → `403 missing_permission` and PostgreSQL `55P03` → `409 resource_busy`. #137 checks acyclic Nest module composition; #138 finalizes the API's direct Drizzle dependency/operator convention. The low-level `runTransaction` is available; `runInTenant` requires an existing tenant and is not the global-user session boundary. Reuse platform error infrastructure without silently adding `409` to session operations or substituting `401` for a temporary failure.

**Delivery 1B evidence:** on Node 24.23.0, shared build, shared/API lint and typecheck, 14 focused session contract tests and targeted formatting passed. Independent review passed with no material findings; 139 lines of code, tests and fixtures against `a2054ec`. The contract is local only: no endpoint, persistence, retry engine or disclosure of credential material.

**Delivery 2 evidence before the base update:** first draft (`4c5d199`) was rejected for exceeding budget and using non-atomic write boundaries. 2A (`a106c38`) passed independent review after routing incompatible bcrypt prefixes through the dummy verifier; Node 24.23.0, six tests, lint/typecheck/build passed (515 lines of code, tests and configuration). The 2B draft (`81e5deb`) passed five tests and lint/typecheck/build on Node 24, but adds 886 lines and is not accepted. Preserve it as source material; reduce duplication or propose a coherent split without dropping coverage or increasing the limit.

**PR #141 delivery 2A checkpoint evidence:** On Node 24.23.0, the shared/database prerequisite and API builds, 18 focused verifier/session tests, shared/API lint and typecheck, root format check, and `git diff --check` passed. Both new regression tests (delayed-timer handoff and invalid bcrypt cost) were confirmed failing before the fix and passing after it. Independent review passed; the optional slot-recovery assertion was applied and its focused rerun passed. The fixed bcrypt cost is 12 after issuance; a future transition remains deferred. This closes only the 2A review checkpoint; no API, migration, or subsequent IAM-03 work is advanced.

**Updated delivery chain:** PR 1 `94ff24b`; 2A `d9b98f7` on `feat/82-credential-verifier-reconciled`, with identical code, configuration and lockfile to the previously reviewed 2A. Node 24.23.0 installed the native module and all six verifier tests passed against the new base. Reconciled 2B draft `6320e4a` passed 11 focused tests and API lint/typecheck/build on Node 24 but remains over budget at 827 lines. Deliver the limiter and integration separately rather than delivering the draft.

**PR #142 delivery 2B.1 evidence:** 590 code/test lines against #141. Configurable per-key deadline and cooldown precedence are covered; no HTTP wiring. Node 24.23.0: 24 focused admission/verifier/session tests passed, with six admission tests rerun after the FIFO assertion. API lint/typecheck/build, root format check and `git diff --check` passed. Independent review passed after the FIFO test. The #141 base was incorporated via `a67c41a`, with the plan conflict resolved while preserving evidence. This closes only the 2B.1 review checkpoint.

**Parallel contract delivery:** PR 1 `a2054ec` records the lane owner's account of the WhatsApp ADR vote. PR 1B `6fe85c7` adds only the independently reviewed close-other-sessions contract (139 lines; 14 focused tests on Node 24 and shared/API checks). The core chain does not merge or depend on 1B; 2C implements its internal behavior without HTTP. Neither branch has been published.

**Delivery 2B.2 evidence:** 587 code/test lines in the isolated PR. #142 commit `7e23a76` was integrated via `62e08f5` without conflicts; existing limiter and verifier were untouched. Password-validation ordering and incident-deferral regressions failed before the fix and passed afterward. On Node 24.23.0, 28 focused tests passed; four admission tests were rerun after adding slot-release assertions on success and failure. API lint/typecheck/build, root format check and `git diff --check` passed. Independent review passed; optional coverage improved. No wiring, infrastructure or persistence was added.

**Delivery 2C draft:** preserved locally as `6613f95` after four focused tests and API checks passed on Node 24.23.0. It is not accepted: 1,164 lines exceed the per-PR ceiling. Split current-session lifecycle from atomic session management without splitting any atomic operation or reducing coverage. The draft is source material, not a delivery ancestor.

**Delivery 2C.1 evidence:** 592 lines against `18a3a63`. Atomic issuance, lookup without renewal and current-session revocation with doubles. Node 24.23.0: two focused tests, formatting, API lint/typecheck/build passed. Independent review passed without material findings.

**PR #144 checkpoint evidence:** #143 commit `197a4bd` integrated via `54320e2`. Node 24: six focused lifecycle/admission tests; API lint/typecheck/build (database prerequisite rebuilt first), root format check and `git diff --check` passed. Independent review passed. The delivery contains 600 authored code/test lines. This closes only delivery 2C.1's review checkpoint; this ExecPlan remains active and later stages remain pending.

**PR #145 checkpoint evidence:** #144 commit `aa7b3d1` integrated via `14e81bf`, resolving conflicts while preserving the base. On Node 24, nine focused session lifecycle/admission tests, API lint/typecheck/build, root format check, and `git diff --check` passed. Independent review passed. The isolated delivery is 600 authored code/test lines against the actual #144 base. No HTTP or persistence changes were made. This closes only delivery 2C.2's review checkpoint; the ExecPlan remains active and later stages remain pending.

**Delivery 2C.2 evidence:** 592 lines against `dfe744d` after Fix mapped a rejected password hash to `unavailable` before drawing token material or writing. The new regression failed before the fix; after it, 18 focused Identity tests, API lint/typecheck/build and root format check passed in Node 24.23.0. Independent re-review passed. Operator reset and global disable remain together in 2C.3 to retain rollback and race coverage under the ceiling.

**Delivery 2C.3 evidence:** 186 lines against `f25159d`. The orchestrator resumed the slice after two delegated provider capacity failures. On Node 24.23.0, 31 focused Identity and session-contract tests, API lint/typecheck/build, and root formatting passed. Independent review passed without material findings. Doubles cover both commit orders against login, rollback, rejecting invalid/saturated/reset hashing before a write, and preserving a different user's session. IAM-01 operator authorization and last-Admin protection are not implemented by these ports.

**Planning checkpoint outcome:** the lane owner authorized local delivery 3 and approved D1/D2. This authorization does not extend to delivery 4, remote writes or separately owned product work.

## Decisions

See [ADR-0001](../../design-docs/decisions/ADR-0001-crm-session-security.md) for the proposed policy and the [technical design](../../design-docs/iam-03-authentication.md) for implementation constraints. The owner chose atomic new-session issuance on self-service password change, not forced logout from that device; losing the new cookie requires signing in with the new credentials, not reversing the password change. The concrete commands are tracked separately.

The pilot's measured queue, capacity and bcrypt concurrency settings are evidence-driven configuration, not product decisions. Before an affected integration, record resolution of security or compatibility conflicts. With AUD-01, verify the best-effort incident write and query without claiming restart recovery; agree contract interpretations with consumers rather than inventing status reasons silently.

The self-service password-change contract must handle a lost replacement cookie without replaying the secret through PLT-01. This constrains the later command design; it does not add a password-change endpoint or an idempotency exception to the IAM-03 contract.

### Before enabling the real API

- **D1 approved — global session lock timeout.** `55P03` at the global session write boundary returns `503 external_dependency` without a reason; the tenant guard retains `409 resource_busy`. Distinguish contention with sanitized internal diagnostics. No cookie clearing, session invalidation or automatic retries. Clarify API-DM-06/09, OpenAPI's `SessionUnavailable`, the Identity design and backend guide; coordinate parity with Agus and Nuria. Do not change shared schema shapes, tenant `409` or API-DM-10.
- **D2 approved — conclusive verification resets the login counter.** Keep the existing implementation: reset before session issuance, without treating the reset as an issued session. A stale credential or persistence failure is not a password failure. Document this and cover verification success followed by failed session issuance.
- **IAM-01 and IAM-03:** confirm canonical email lookup, stored uniqueness and creation/update semantics together, plus whether `credential_ref` can hold the encoded bcrypt verifier and how to handle existing incompatible data. Prefer one canonical stored key and exact indexed lookup if the existing writers and data support it. If they do not, assess collisions and agree a separate coordinated migration or indexed alternative; do not use unindexed case-insensitive scans, silently rewrite legacy values, or introduce two canonicalizers. This does not block the session table or synthetic integration fixtures.
- **Nuria / ACC-01:** validate `SessionView` with 0/1/N memberships, both cookie profiles, `origin_not_allowed`, `401` vs `503`, `429`/`Retry-After`, and no automatic retry for either uncertain login or revoke-others. Decide who lands the single rewrite/server forwarding change for delivery 4. No UI or Next changes in this stage.
- **Platform / OPS-01:** confirm exact public Origin per environment and the trusted network/proxy boundary for supplementary IP admission. Calibrate one-instance bcrypt and bounded queues on supported Node 24 before production use. Do not trust arbitrary forwarded IPs or substitute a new limiter/dependency. Record an explicit deployment dependency if supplementary IP limits are provided by ingress rather than this module.
- **IAM-02/04, AUD-01 and JOB-01:** IAM-02 resolves tenant context and permissions, IAM-04 owns `/me` and roles/memberships, IAM-01 owns operator commands and coordinated writers. AUD-01 owns the real incident persistence/query integration with Identity and frontend; cleanup is a separate JOB-01 follow-up. Neither is evidence of session acceptance, and delivery 3 does not start those tickets.

**Coordination check:** `develop` presently has case-sensitive `users.email` uniqueness, nullable `credential_ref`, and no production membership/user writers for these commands. No written confirmation of the cross-lane protocol, stored credential policy, ACC-01 parity or the OPS-01 proxy/IP configuration was found. Synthetic PG adapter work can proceed without deciding the real-data policy or assuming that external writers honor the locks. Do not enable dependent runtime paths or claim consumer integration without those confirmations.

**Follow-through from 3A/3B:** a `FOR NO KEY UPDATE` lock serializes session writers but does not prevent an insert from taking the user FK's `KEY SHARE`. For 3E verify the stronger user lock or equivalent predicate protection, keep the membership re-read, and coordinate the writer protocol before any operator exposure. For 3F, collect D1 diagnostics before the lifecycle converts storage errors into `unavailable`, and sanitize read errors as well as write errors; Drizzle read errors can carry an email or digest as a parameter. Do not classify arbitrary five-character platform error codes as PostgreSQL SQLSTATE in diagnostic data.

## Validation

| Stage | Focused verification |
|---|---|
| Planning | Inspect new and modified docs, links and scope; `git diff --check`; no functional tests expected. |
| 1 and 1B | Shared lint/typecheck/build; focused contract and fixture validation, including multibyte 72/73-byte boundary and stable errors. Reuse the API contract-test harness. For 1B, check exact Origin/CSRF requirements, no `Set-Cookie` at success, and lost-response semantics without idempotency material. Existing consumers build against the exports. |
| 2 | API lint/typecheck/build and focused unit tests for identity. Use a deterministic clock and controlled concurrency; a small bounded measurement on the intended runtime checks cost 12, latency, queue behavior and responsiveness. |
| 3 | API/DB workspace lint, typecheck and build; `pnpm db:check`; targeted HTTP and PostgreSQL 18 integration in disposable child databases. See the acceptance matrix below. |
| 4 | Web lint/typecheck/build; focused same-origin browser smoke with PostgreSQL and API running, including a temporary dependency or transport failure and recovery. Include relevant formatting checks across modified workspaces. |

### Delivery 3 acceptance

1. Apply the migration to an empty child DB and one with the preceding chain and representative rows; check journal/snapshot continuity and constraints. Test persistence across fresh API/pool instances, digest-only lookup, expiry without renewal, active user/membership filtering and cross-user isolation.
2. For login versus change/reset/disable, prove both lock orders with different PostgreSQL connections and barriers, not sleeps. For login versus close-others prove an earlier issued session is revoked and a later one may survive; for logout prove only the presented session is affected. Read persisted state independently after commit. Inject controlled failures after partial writes and verify credential, user status and all sessions rolled back together. Prove that a lock timeout releases resources and leaves existing sessions intact. Test competing disables and membership growth against the last-Admin/unguarded-tenant checks.
3. Exercise the configured API, including malformed requests; exact Origin, session-bound CSRF and separate reauthentication limits; status/reason and `Retry-After`; set/clear/no-cookie profiles; no-store on success and problems; privacy of public reads. Verify with synthetic secret markers that response problems, logs and traces exclude credentials and session material, including through parser and adapter failure. Assert documented outage and indeterminate outcomes without falsely claiming a commit rolled back. At least one HTTP flow must use real PostgreSQL, not only overridden providers.
4. Cross-check actual API outputs with shared schemas/fixtures and the OpenAPI response matrix consumed by ACC-01. Record deviations before changing shared contracts. The documented same-origin browser/SSR smoke and real tenant permissions stay in delivery 4, not claimed by API checks.

Run focused checks and independent acceptance review per unit, locally (no CI on `develop`). Planning evidence: Git ancestry and integrated PRs checked against the fetched base; local relative link targets and `git diff --check` passed. Environment inspection found Node 26 on `PATH` and no root `.env`; select Node 24 and set up the isolated PostgreSQL test environment before execution. No functional tests, database startup or migration were performed during planning.

**Delivery 3 baseline:** selected Node 24.23.0 / pnpm 12.16.1 and confirmed PostgreSQL 18.7 in a dedicated loopback-only test Compose project. A stale `shared/dist` initially caused two focused contract failures; after rebuilding `@agendoxa/shared`, all 28 focused admission, lifecycle and contract tests passed. The three platform HTTP error tests and ten real transaction-runner integration tests also passed; they are baseline evidence for preserving INF-01, not validation of the new session adapter. No product data was used.

**3A review evidence:** on Node 24.23.0 and PostgreSQL 18.7, independent review passed 92 database integration tests (fresh and upgraded database), 18 API integration tests, 28 focused Identity unit tests, workspace builds, lint, typecheck, format, `db:check`, and a no-op schema generation check. The reviewer requested direct coverage of business-metadata failure and current architecture documentation. The fix checks both error and missing-metadata paths with a healthy database; independent revalidation passed all four focused read tests plus lint/typecheck, formatting, and `git diff --check`, with no findings left. Implementation `f1536ad` on `feat/82-session-schema`, against `b230997`: functional `+596/-3` (599 including SQL/tests), generated metadata `+2541/-0`; documentation measured separately; no lockfile changes. No runtime module/routes or production writes are part of 3A.

**3B review evidence:** Node 24.23.0 / PostgreSQL 18.7; independent review passed 11 focused read/write integration cases, 10 lifecycle unit cases and API lint, typecheck, build and format. Separate connections observed the user lock, expiry while waiting, isolation and persistence after reopening a pool. Timeout and failed-commit scenarios preserved persisted state and returned/discarded the connection as applicable. The reviewer requested a redaction regression where the underlying error actually contains secrets. Fix added a duplicate-digest INSERT control and asserted that the writer strips SQL, digest, CSRF and cause, while preserving prior rollback coverage. Fix passed all eight write cases; no production code changed during this correction.

**3B acceptance:** independent revalidation passed the eight write cases and 26 API integration cases, plus lint/typecheck, formatting and diff checks. One idle-connection warning in Fix validation did not recur during independent checks; its cause was not established. Implementation `7b2342a` on `feat/82-session-writes`, against `2c95d22`: functional `+498/-0`, no generated metadata or lockfile changes.

**3C acceptance:** independent review passed 17 PostgreSQL read/write cases and 28 Identity unit cases on Node 24.23.0 / PostgreSQL 18.7, plus API lint/typecheck/build, `format:check` and `git diff --check`. Both login orders, rollback after replacement insert or commit failure, initiator preservation and other-user isolation passed. No material findings. Implementation `c9e0ccb` on `feat/82-self-session-persistence`, against `e4645e0`: functional `+375/-43` (418), no generated metadata or lockfile changes. Revoked sessions can already be expired; the future cleanup must handle `revoked_at` after `expires_at`. At 3H, validate the reported stale-session vs wrong-password status even when the user changes state before reauthentication, not just at the store's locked recheck.

**3D acceptance:** independently passed all 15 focused PostgreSQL write cases, 10 lifecycle unit cases, API lint/typecheck/build, formatting and diff checks on Node 24.23.0 / PostgreSQL 18.7. Both commit orders and rollback after a partial revocation were observed with separate connections. No material findings. Implementation `b23f271` on `feat/82-session-credential-reset`, against `68de8ca`: functional `+111/-5` (116); no metadata or lockfile changes. The existing reset port timestamps the request before lock acquisition; chronological ordering against another transaction's issuance or `updated_at` is not guaranteed. Session validity relies on the presence of revocation, not its ordering. Do not use these timestamps as an audit sequence or add a cleanup assumption without revisiting the port.

## Final implementation outcome

Pending. Prior checkpoints are integrated; delivery 3 is authorized locally and IAM-03 is not complete. Before archival, record actual shipped behavior, remaining separately owned commands/alert integrations, verified status of issue acceptance, deviations and real test evidence. Do not close #82 or the alert work based on mock-only results. Archive in the delivery that completes this plan, per [ExecPlan conventions](../../PLANS.md).
