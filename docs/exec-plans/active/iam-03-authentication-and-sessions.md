# ExecPlan — IAM-03 authentication and sessions

**State:** Deliveries 1, 1B and 2 are complete locally, and the owner authorized reconciliation, push and PR creation. No merge or delivery 3 is authorized.

## Objective

Deliver [IAM-03 #82](https://github.com/nanonoir/Agendoxa/issues/82) as a complete CRM authentication capability. Release the session contract and fixtures first so ACC-01 can build with mocks. Finish with real PostgreSQL sessions, real same-origin web–API transport, and verified recovery from temporary failures. Passing against a double is not evidence of real integration.

## Context

The starting `develop` baseline is `875e516`. `packages/database/src/schema/identity.ts` has users and memberships but no sessions; no API identity module or live login exists. `apps/web/src/lib/api/http-client.ts` does not forward an incoming CRM session. [CON-02 §7.1](../../design-docs/api-contracts.md#71-identity-session-and-tenant-context) and [OpenAPI](../../design-docs/api-contracts.openapi.yaml) provide the baseline session shapes; [CU-17](../../product-specs/uc-02/use-cases.md#cu-17) covers the CRM sign-in flow. BEF-04 already supplies the context and permission seams for [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81).

## Scope

- Sign-in, session lookup and sign-out at `/api/v1/session`; opaque persistent sessions, current-session logout, absolute expiration, active-membership summaries, CSRF, origin checks, progressive login limiting and load protection.
- SSR session forwarding, no-store behavior, and distinction between confirmed invalid sessions and temporary failures. Document the reference flow and verify it with [ACC-01 #102](https://github.com/nanonoir/Agendoxa/issues/102).
- Design and prove session issuance/revocation primitives. The password-change, operator-reset, global-disable and sensitive CRM commands remain in their owning stages; no extra public endpoint in IAM-03. Define the alert threshold detection seam; do not ship a placeholder as a persistent or visible alert.
- No Redis, MFA, email verification, notification channel, offline CRM, production deployment, revocation UI or unrelated schema changes.

### Ownership and gates

| Area | IAM-03 owns | Coordination / gate |
|---|---|---|
| HTTP and web | Session shapes, status/reason, cookie, fixtures and a single reference transport | Nuria owns ACC-01 layout and UX; agree who lands the single `next.config`/HTTP-client change. Platform owns production ingress, trusted-proxy configuration and perimeter controls. |
| Context and errors | Authenticated user/session seam; session/origin/CSRF semantics | IAM-02 owns verified tenant context and permission resolution. Gonza uses BEF-04 and agrees permission keys with IAM-02. Agus owns INF-01 shared mapping for `PermissionDeniedError`, `TenantNotFoundError` and `55P03`; agree the seam for authentication errors without duplicating `platform/http` or treating every database error as temporary unavailability. |
| Persistence | Identity session schema/adapter and atomic revocation primitives | [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74) must be resolved before real writes; no assumption that the tenant-scoped runner can create a global session. Agree the transaction entry point and Drizzle import convention after #74; coordinate migration ordering and module registration. |
| Dependencies | Bcrypt adapter and benchmark for the API workspace | Coordinate the API manifest/lockfile before editing. Verify asynchronous behavior and install/build on the supported runtime; do not introduce a workspace-wide authentication framework. |
| Alerts | Detect the transition to 30 failures and keep the block and public response independent of best-effort persistence | AUD-01 plus frontend coordinate the bounded write, database uniqueness, tenant-scoped query and rendering. Loss on infrastructure failure or restart is accepted; audit-only or mock evidence is not acceptance. |
| Sensitive commands | Reusable credential verification, independent login and reauthentication counters, and atomic session lifecycle interfaces | IAM-01/IAM-04 own command wiring and operation-specific reauthentication contracts. PLT-01 must not store or replay cookies or capture passwords in records or fingerprints. |
| Operational follow-ups | No scheduler or operator UI in IAM-03 | Session cleanup follows JOB-01 via platform; IAM-01 owns the per-instance CLI/TUI and coordinated, verifiable operator attribution with AUD-01 and platform. Neither blocks IAM-03. |

## Execution plan

Gate 0: the lane owner approved this ExecPlan and communicated team approval of [ADR-0001](../../design-docs/decisions/ADR-0001-crm-session-security.md). The formal GitHub vote record is not available here; do not infer votes or publish. Coordinate shared changes before integration. Work only in the assigned worktree. First base: agreed `develop`; dependent units use their predecessor until integrated. Recheck isolated diffs after any base update.

**Size budget:** target at most **400 authored code lines changed**, with a ceiling of **600 per PR** unless an explicit, justified exception is approved in advance. Count additions and deletions against the actual base, including tests; report documentation, generated files and lockfile changes separately. If a unit would exceed 600, stop and propose a coherent split within the same stage or request an exception. Do not drop validation to meet the budget.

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
| **3. Persistence and live API** — `feat/82-session-api` | After #74 resolution **and separate owner authorization**, coordinate the session migration, register API module/wiring, ship PostgreSQL adapter, session endpoints and filters. Revalidate the credential/active state at insertion, implement real lifecycle/revocation primitives and preserve secrets. | Distinct-connection PostgreSQL tests prove old credential cannot race reset/disable to create a surviving session, atomic changes and expiry, logout isolation, 0/1/N memberships, restart persistence and no revocation on recoverable unavailability. HTTP tests verify headers, errors, CSRF/origin and logs; no unauthorized writes. |
| **4. ACC-01 integration and acceptance** — `feat/82-session-web-integration` | Coordinate one same-origin rewrite/forwarding implementation; document the manual smoke and production requirements without deploying. Integrate actual session and membership dependencies and record acceptance against #82. No polling or new browser automation suite. | Manual browser smoke with real API/DB checks direct entry, internal navigation, two tabs, logout and denial on the next protected request, and outage recovery without false logout. Verify cookie scope, cache behavior and real tenant integration. Archive only after acceptance. |

### Authorized checkpoint after deliveries 1 and 2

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
- [ ] INF-01 resolved and continuation authorized.
- [ ] Deliveries 3 and 4 independently reviewed and accepted with real integration.

**Delivery 1 evidence:** independent initial review found four contract gaps. Fix preserved `session_required` for absent, expired or revoked sessions, declared `no-store` across all 13 session responses, aligned schema metadata, and removed non-wire public exports. Re-review passed with no blockers. Shared build, shared/API lint and typecheck, and 15 focused session/catalog tests passed. Functional scope: 435 lines including fixtures and tests; no runtime or real writes. ACC-01 confirmation of `origin_not_allowed` remains a coordination item, not a new authentication decision.

**Delivery 1 amendment evidence:** Node 24.23.0: ten contract tests, shared lint/typecheck/build, API lint/typecheck and targeted formatting passed; the cookie fixture round-trip and API typecheck were rerun after adding the fixture. Independent review confirmed the contract at 556 lines of code, tests and fixtures against `develop`, and identified stale language in G-6; G-6 now requires the selected cookie profile and no fallback. No runtime or real writes.

**PR #139 checkpoint evidence:** Commit `236c143` was pushed. On Node 26.13.1 / pnpm 12.16.1, shared build and database prerequisite build, shared/API lint and typecheck, root formatting, ten focused Vitest session tests, `git diff --check`, and a conflict-free `git merge-tree` check against `d359f91` passed. Redocly 2.78.0 lint reported only the preexisting `info-license` informational finding. The `/me` bundle regression was verified for `200`/`401`/`404`/`503`: each requires `no-store`, with no `Set-Cookie`; the bundle has 57 paths, 78 operations and 1020 references, and was identical outside `/me`. The PR contains 566 authored code/test/fixture lines. Independent review passed with no material issues. Cookie scope agreement is verified in the PR reply above, based on the owner's report; formal voting evidence/date remain pending and ADR-0001 is Proposed. No live endpoint, migration, merge, or subsequent delivery is included.

**Reconciliation and delivery:** rebuild approved diffs on `origin/develop` (`6d377cd` at inspection) without rewriting the reviewed local branches. Keep MSG-01 and INF-01 changes from the base. PR 1 targets `develop`; PR 1B and 2A target PR 1; 2B.1 through 2C.3 target their immediate predecessors. Verify each actual-base diff, the 600-line ceiling, and focused local checks. No merge or delivery 3.

**INF-01 compatibility:** `develop` contains #136 (platform maps `TenantNotFoundError` to `404`, `PermissionDeniedError` to `403 missing_permission`, and `55P03` to `409 resource_busy`) and #137 (acyclic `TenantsModule` composition and graph check). Reuse that mapping; `resource_busy` is not `401` or a reason to clear a session. The low-level `runTransaction` is available; `runInTenant` requires an existing tenant and is not the global-user session boundary. The owner reports INF-01 resolved, but at inspection GitHub still showed #74 open and #138 (Drizzle operator convention) not integrated. Confirm the final convention on `develop` before wiring the PostgreSQL adapter; await separate authorization regardless.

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

**Checkpoint:** no route handler, Nest wiring, PostgreSQL adapter, migration or real write has been introduced. The owner authorized only publication of these increments. The INF-01 compatibility evidence above applies; the transaction entry point for a global user, migration sequencing and production transport must still be confirmed for delivery 3. Separate PostgreSQL connections must verify rollback and lock ordering before claiming PostgreSQL atomicity. Resume only with separate lane-owner authorization.

## Decisions

See [ADR-0001](../../design-docs/decisions/ADR-0001-crm-session-security.md) for the proposed policy and the [technical design](../../design-docs/iam-03-authentication.md) for implementation constraints. The owner chose atomic new-session issuance on self-service password change, not forced logout from that device; losing the new cookie requires signing in with the new credentials, not reversing the password change. The concrete commands are tracked separately.

The pilot's measured queue, capacity and bcrypt concurrency settings are evidence-driven configuration, not product decisions. Before an affected integration, record resolution of security or compatibility conflicts. With AUD-01, verify the best-effort incident write and query without claiming restart recovery; agree contract interpretations with consumers rather than inventing status reasons silently.

The self-service password-change contract must handle a lost replacement cookie without replaying the secret through PLT-01. This constrains the later command design; it does not add a password-change endpoint or an idempotency exception to the IAM-03 contract.

## Validation

| Stage | Focused verification |
|---|---|
| Planning | Inspect new and modified docs, links and scope; `git diff --check`; no functional tests expected. |
| 1 and 1B | Shared lint/typecheck/build; focused contract and fixture validation, including multibyte 72/73-byte boundary and stable errors. Reuse the API contract-test harness. For 1B, check exact Origin/CSRF requirements, no `Set-Cookie` at success, and lost-response semantics without idempotency material. Existing consumers build against the exports. |
| 2 | API lint/typecheck/build and focused unit tests for identity. Use a deterministic clock and controlled concurrency; a small bounded measurement on the intended runtime checks cost 12, latency, queue behavior and responsiveness. |
| 3 | API/DB workspace lint, typecheck and build; `pnpm db:check`; targeted HTTP and PostgreSQL 18 integration in disposable child databases. Verify no password, session identifier, CSRF token or cookies in logs/errors. Simulated unavailability and actual persisted-state checks are reported separately. |
| 4 | Web lint/typecheck/build; focused same-origin browser smoke with PostgreSQL and API running, including a temporary dependency or transport failure and recovery. Include relevant formatting checks across modified workspaces. |

Evidence is pending except planning checks recorded on this branch. Do not run full suites on the feature branches. Preserve focused evidence for independent review and revalidate only affected work after corrections.

## Final implementation outcome

Pending. This plan remains active: the PR #139 delivery 1 review checkpoint is closed, but IAM-03 is not complete and no delivery advancement is authorized. Before archival, record actual shipped behavior, remaining separately owned commands/alert integrations, verified status of issue acceptance, deviations and real test evidence. Do not close #82 or the alert work based on mock-only results. Archive in the delivery that completes this plan, per [ExecPlan conventions](../../PLANS.md).
