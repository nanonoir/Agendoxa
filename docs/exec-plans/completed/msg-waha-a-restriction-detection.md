# MSG · WAHA restriction detection and notice (delivery A)

> **Status:** Completed — implemented, independent review passed after fixes, local WAHA check done (2026-12-27). Open items are tracked in the [debt tracker](../tech-debt-tracker.md) (TD-26 to TD-29). **Branch:** `feat/354-waha-restriction-detection`. **Issue:** [#354](https://github.com/nanonoir/Agendoxa/issues/354).
> **Order:** first of three deliveries (A → [B](../active/msg-waha-b-reply-pacing.md) → [C](../active/msg-waha-c-similar-replies.md)).

## Objective

Detect a WhatsApp provider restriction on a WAHA connection, persist it as the provider-neutral connection error `PROVIDER_RESTRICTED`, stop every activity on that number (automatic and manual sends, seen/typing, new Doxa turns), audit it and show it in the CRM. Recover only from positive evidence: a confirmed new pairing after a logout, or an explicit provider end signal when the device was never logged out.

Completion is observable when:

- Replaying the 2026-12-18 incident payloads (timelock `RESTRICT_ALL_COMPANIONS` followed by logout) leaves the connection restricted with `requires_relink`, blocks sends and presence, and records one `SYSTEM` audit event.
- No later webhook, poll, QR request (`already_connected` or challenge) or generic `WORKING` clears the restriction; a confirmed new pairing does.
- Without logout, only an explicit end signal clears it, with the "La restricción terminó" notice and slow start initialized. Later product-owner decision (2026-12-27): every mention of that notice in this plan now reads “Las respuestas automáticas ya están habilitadas”, and the restriction notices no longer name Doxa.
- Settings › WhatsApp shows the alert, informational end time and the conditional QR action; old and new CRM readers tolerate the new error.

## Context

- Incident: production demo of 2026-12-18 (single WAHA GOWS connection); WhatsApp applied Reachout Timelock `RESTRICT_ALL_COMPANIONS` for about 6 h and logged the device out 0.3 s later. The API ignored the signal. Evidence is kept on the VPS under `/root/incidente-wa-1218` (root only; contains personal data, never commit it).
- Behavior: [UC-03 BR-CH-08–13, BR-AUD-01](../../product-specs/uc-03/business-rules.md), [INV-MSG-11, EJ-70–72](../../product-specs/uc-03/invariants.md), [UC-02 CU-18 A7](../../product-specs/uc-02/use-cases.md).
- Design: [ADR-0007](../../design-docs/decisions/ADR-0007-waha-reply-pacing-and-restriction.md), [technical design §A, recovery, deployment](../../design-docs/msg-waha-reply-pacing.md), [CON-03](../../design-docs/integration-contracts.md), [messaging port reference](../../references/messaging-port-reference.md).
- Current gaps found during investigation:
  - `waha-event-normalizer.ts` maps `WORKING → CONNECTED` and drops `reachoutTimelock` / `messageCapping`.
  - `webhook-intake.service.ts` connection branch always writes `error: null`; `updateConnectionStatus` is unconditional.
  - `toConnectionError` in `drizzle-channel-connection.repository.ts` collapses unknown codes to `null`.
  - `packages/shared` error literal accepts only `PROVIDER_UNAVAILABLE`; `apps/web` parses the list strictly (`whatsapp-settings.ts`, `whatsapp-contract.mjs`), so a new code breaks the whole settings list.
  - `requestQrChallenge` writes `CONNECTED`/`AWAITING_QR` with `error: null`.
  - 463/475 send errors map to `unknown`/`invalid_response`.
  - `readConnection` has no callers: no periodic reconciliation exists.
  - Orchestration admission does not check connection status; presence calls continued after the restriction.

## Scope

**Included**

- Neutral connection observation with restriction evidence (`active`, `ended`, `unknown`), optional end instant, logout/new-pairing evidence, cap and warning signals; WAHA parsing stays in the adapter.
- Migration 0030 (or next free number) for the `channel_connections` restriction fields and `connection_reply_contacts` with backfill, plus grants in `infra/production/sql/10-app-grants.sql`.
- A single transactional restriction reducer used by every writer (webhooks, polls, QR flow, transport outcomes).
- 463/475 as a restriction signal carried alongside the existing send outcome; `UNKNOWN` unless non-submission is proven.
- Startup and 60 s reconciliation of connected and restricted WAHA connections.
- Blocking of admissions, presence and all submissions while restricted; eligible inbound stays unbatched and is regrouped on release.
- `CAPPED`: block first contacts only, including manual initiation; CRM warning.
- Shared contract, OpenAPI, web settings alert, relink CTA, "restriction ended" notice; tolerant readers.
- Audit action for restriction start and end (`SYSTEM` actor).

**Excluded**

- Reply pacing, queue, typing minimum, inbox wait notices ([B](../active/msg-waha-b-reply-pacing.md)); similar replies ([C](../active/msg-waha-c-similar-replies.md)).
- Automatic relink, rerouting, resending, per-connection settings, official Cloud API work.

**Dependencies**

- Release order: tolerant web and contract consumers before the API emits the new error or fields.
- Automatic backlog drain after release must not run without B's slow start: in A, messages received during a restriction are released through the existing flow only after B exists, or kept for human attention (see Decisions).

**Unresolved**

- WAHA evidence for explicit end, cap release and new pairing must be qualified on the pinned deployment; without proof the restriction stays blocked.
- **`TemporaryBan`, resolved by the owner on 2026-12-27** (see Decisions; was open after closure, [TD-26](../tech-debt-tracker.md)). WAHA reports a temporary WhatsApp ban as `FAILED` with `data.reason.event: "TemporaryBan"` (code and duration). Today it shows as an ordinary disconnection: no restriction alert, and the QR request restarts the session during the ban. Decide whether it counts as a provider restriction (BR-CH-09) and what ends it.
- DOC-03 approval record link for ADR-0007 is pending.

## Execution plan

1. Create the task branch from `origin/develop`; link the Issue.
2. Sanitize fixtures from the incident logs (timelock active/inactive, logout, `CAPPED`, warnings, QR states) without numbers, names or bodies.
3. Extend the neutral observation types in the messaging ports; parse `reachoutTimelock`, `messageCapping` and logout evidence in `waha-event-normalizer.ts` and `waha-session-lifecycle.adapter.ts`; add a restriction read capability (`GET /api/sessions/{s}/timelock` or session `me`).
4. Map 463/475 in `waha-messaging-transport.adapter.ts` to a restriction signal next to the outcome; keep `unknown` unless the payload proves non-submission.
5. Migration, schema, repository types (`toConnectionError` and port types) and grants.
6. Implement the restriction reducer with connection serialization and revision comparison; route `WebhookIntakeService`, `requestQrChallenge` and transport outcomes through it.
7. Block admission (orchestration claim), presence and `claimDispatchForSubmission` while restricted; keep eligible inbound unbatched.
8. Add the reconciliation pass to `MessagingWorkerService` (startup and 60 s; bounded concurrency, timeouts, per-connection isolation).
9. Audit actions and writer mapping (`messaging.connection_restricted`, restriction ended).
10. Shared contract, OpenAPI, tolerant web readers and mock validator; settings alert, end time, relink CTA and notice.
11. Validation (below), then qualify the recovery evidence on the local WAHA profile with the owner's coordination.
12. Update docs if implementation deviates; close the plan in the delivering PR.

## Progress

- [x] Incident investigated and evidence preserved (2026-12-19).
- [x] Specs, ADR-0007 and technical design written (2026-12-21).
- [x] Steps 1–10: branch, neutral observation and WAHA parsing, 463/475 signal, migration 0030, reducer, blocking, reconciliation, audit, contract, OpenAPI and web notices (2026-12-27).
- [x] Step 11, automated checks (see Validation).
- [x] Independent review findings fixed: end evidence, QR recovery, HTTP 500 send errors, pairing proof, cap read, polling volume and unknown status (2026-12-27).
- [x] Step 11, live check on the local WAHA profile with the owner's connection (2026-12-27; see Validation).
- [ ] Step 11, qualification with a real WhatsApp restriction (HTTP 500 463/475 body, `LoggedOut`, `/timelock` and `/capping` answers under restriction, QR after `/restart`): not done, carried as [TD-27](../tech-debt-tracker.md).
- [x] Step 12: independent review (first FAIL fixed, second PASS) and plan closure (2026-12-27).

## Decisions

- Restriction is the connection error `PROVIDER_RESTRICTED`, not a new status; it blocks automatic and manual sends and presence (owner, 2026-12-21).
- A temporary WhatsApp ban is a provider restriction (owner, 2026-12-27). No restart or reconnection until the reported end: the QR is hidden and rejected until then, and stays available when no end is known. The end only enables the QR; release needs the number connected again and a live `/timelock` read, or a new pairing if it was logged out. Implemented after closure with migration `0032` (`banned_until`); [design](../../design-docs/msg-waha-reply-pacing.md#a--restriction-state-machine), closes [TD-26](../tech-debt-tracker.md).
- Logged out → relink with QR; cleared only by a confirmed new pairing. Not logged out → auto-recover only on explicit provider confirmation, with CRM notice and slow start; never by clock (owner, 2026-12-21).
- Messages received during a restriction enter the queue with slow start; those waiting over 15 min show "Requiere atención" (owner, 2026-12-21). Until B ships, they stay unbatched and are not drained automatically.
- `CAPPED` blocks first contacts only and warns in the CRM (owner, 2026-12-21).
- Fixtures use synthetic values in the payload shapes of the pinned WAHA source; the VPS incident evidence was not used (step 2).
- Audit actions are stored as `messaging.connection_restricted` and `messaging.connection_restriction_ended`, once per episode.
- Only a fresh `/timelock` read ends a restriction. WAHA's own timer produces the pushed and cached `isActive: false`, so those are ignored; recovery takes up to two 60 s passes, because the read can make WAHA push a webhook that makes that same pass stale.
- Healthy connections are not polled for restriction: the read reaches WhatsApp, so it runs once per connection at startup and then only while restricted. The cap read runs only while capped.
- Settings offers the QR to every restricted connection that is not connected, not only after a detected logout. The request restarts a `FAILED` session (`/restart`; WAHA ignores `/start` for it) and never clears the restriction.
- A new pairing needs the device to have been seen unlinked after the logout: a QR or passkey status, or a challenge issued by our QR flow. It is stored as `AWAITING_QR` while the relink is pending, so migration 0030 did not change. Device identity is not compared: that would need a new column.
- Logout evidence comes from the current payload only (`data`, `reason`, `SCAN_QR_CODE` or a passkey status). The `statuses` history is not scanned, so an old logout cannot latch a later ordinary disconnection.
- While relink is pending, no unproven `WORKING` marks the connection connected; otherwise a late event would hide the real new pairing.
- Until B ships, backlog retained during a restriction is excluded from automatic replies when the restriction is released.
- Acceptance proven later (acks, status recovery) also makes a contact known for the cap.
- Settings shows “La restricción terminó” for 24 h after release (implementation choice; no spec value).
- `infra/production/sql/10-app-grants.sql` is unchanged: its `ALL TABLES` grant, re-run every release, covers `connection_reply_contacts`. Migration 0030 is unchanged.
- Release order still applies: deploy the tolerant web before the API emits the new error.
- Durable rationale: [ADR-0007](../../design-docs/decisions/ADR-0007-waha-reply-pacing-and-restriction.md).

## Release and rollback

- Deploy the tolerant web before the API emits the new error.
- **Do not roll back the API while a connection is restricted.** The previous API writes `last_error_code = null` on every status webhook. On a restricted row that violates `channel_connections_restriction_consistent`: the webhook fails and the status is not updated. That API also does not block sends on the restricted number.
- Before a rollback, look for rows with `restricted_at IS NOT NULL`. Wait for their release, or pause those connections and keep them paused until the new API is back. Do not drop the check or clear the columns by hand: that erases the restriction.
- Migration 0030 is additive and stays in place on rollback.
- Migration `0032` is additive. Apply it before starting an API that has it. An API from before it ignores `banned_until` and its QR request restarts a banned session: before rolling back, check `banned_until > now()` and pause those connections until the ban ends or the new API is back.

## Validation

Run on 2026-12-27 before the review, all passing unless stated:

- API: `lint`, `typecheck`; messaging unit, conformance and `src/workflows/messaging` specs (309 tests), including reducer incident replay, WAHA signal parsing, 463/475, presence gating and reconciliation isolation and timeout.
- PostgreSQL: `test/messaging-*` integration specs, 46 passed, including `messaging-restriction.integration-spec.ts` (backfill from pre-0030 data, constraints, tenant isolation, poll vs webhook, audit dedupe, blocked sends, cap, backlog).
- Shared: `typecheck`, `build`. Database: `lint`, `typecheck`, `build`, `pnpm db:check`.
- Web: `lint`, `typecheck`, `node --test scripts/mock-whatsapp-settings.test.mjs` (old and new reader payloads).
- `pnpm format:check`, `git diff --check`.

After the review fixes (2026-12-27), all passing:

- API: `lint`, `typecheck`; messaging unit, conformance and `src/workflows/messaging` specs (344 tests).
- PostgreSQL: `test/messaging-*` integration specs, 54 passed. `messaging-restriction.integration-spec.ts` runs the real adapter against a simulated WAHA session: timer expiry, lost and early logout, replaced stream, connect failure, QR request, relink and cap release.
- Web: `lint`, `tsc --noEmit` (without `next typegen`: no route changed), `node --test scripts/mock-whatsapp-settings.test.mjs`.
- `pnpm format:check`, `git diff --check`. Shared and database packages were not touched.
- Each finding's old behavior was put back temporarily; the new tests failed every time.

Not run:

- `messaging-review-regressions.integration-spec.ts` (2 tests skipped): it does not load `DATABASE_URL_TEST` by itself.
- `verify-privileges.sh` (grants unchanged), browser check of Settings, live qualification.

Pending live qualification (without evidence the restriction stays blocked):

- The shapes below come from the WAHA source, not from a live restriction: HTTP 500 send error with 463/475, `LoggedOut` event, `/timelock` and `/capping` answers, and the QR after `/restart`.
- Whether `/timelock` answers `isActive: false` only when WhatsApp says so: WAHA also reports `false` if the answer omits the field.

Live check on the local WAHA with the owner's connection (2026-12-27, real WhatsApp messages from a second account):

- With the new code: inbound message answered, dispatch `DELIVERED`, contact recorded as known.
- Restriction set by hand in the local database: the next customer message got no reply and stayed unbatched; a real `/timelock` read released the restriction and the held message was not answered automatically.
- Settings showed the restriction, the informational end time, the relink copy and the QR action.
- The number was not unlinked, by owner decision; relinking is covered only by the simulated session.

Watch in the pilot: if WhatsApp returns 463 for one contact without restricting the account, each case restricts the number until the next live read, with two audit events and the recovery notice.

Known limits:

- A logout that is lost or arrives before the timelock event latches relink only once the QR state is observed; Settings offers the QR meanwhile.
- If the number is relinked outside Agendoxa and both the QR webhook and the 60 s poll miss it, the restriction stays. Unlink the device on the phone and link it again from Settings.

## Final implementation outcome

### Implemented

Delivery A on branch `feat/354-waha-restriction-detection` (commits `92c826b`..HEAD):

- Provider-neutral connection observation with restriction evidence (`active`, `ended`, `unknown`), end instant, logout and new-pairing evidence, cap and warning signals. WAHA parsing of `reachoutTimelock`, `messageCapping`, logout and pairing stays in the WAHA adapters (`waha-event-normalizer.ts`, `waha-session-lifecycle.adapter.ts`, `waha-connection-signals.ts`).
- 463/475 send errors and HTTP 500 send errors are carried as a restriction signal next to the send outcome.
- Migration `0030_msg-waha-restriction`: restriction fields on `channel_connections`, `connection_reply_contacts` with backfill. Production grants unchanged.
- One transactional restriction reducer (`connection-restriction.reducer.ts`) used by webhooks, the QR flow, polls and transport outcomes.
- Blocking of admissions, presence and submissions while restricted. Eligible inbound stays unbatched and is not drained automatically on release.
- `CAPPED` blocks first contacts only, including manual initiation, with a CRM warning.
- Startup and 60 s reconciliation of restricted WAHA connections, with per-connection isolation and timeouts.
- Audit actions `messaging.connection_restricted` and `messaging.connection_restriction_ended` (`SYSTEM` actor), once per episode.
- Shared contract and OpenAPI (`messaging-api.openapi.yaml`); tolerant web readers (old and new payloads); Settings alert with informational end time, relink action and the "La restricción terminó" notice.

Main areas: `apps/api` messaging ports, WAHA adapters, reducer, workflows, Drizzle repositories and worker; `packages/database` schema and migration 0030; `packages/shared`; `apps/web` WhatsApp settings; `messaging-api.openapi.yaml`.

### Deviations from Design

- **Healthy connections are not polled for restriction.** The Scope mentions reconciliation of connected and restricted connections. The read reaches WhatsApp, so healthy connections are checked once at startup and afterwards only while restricted (cap read only while capped). Decided during implementation (2026-12-27).
- **Recovery needs a fresh `/timelock` read.** WAHA's own timer produces pushed and cached `isActive: false`; those are ignored. Recovery takes up to two 60 s passes, because the read can make WAHA push a webhook that makes the same pass stale.
- **Relink QR uses `/restart`** on a `FAILED` session, because WAHA ignores `/start` for it. The QR request never clears the restriction.
- **No device identity comparison for a new pairing.** Pending relink is stored as `AWAITING_QR`, so migration 0030 has no extra column for it. Comparing devices would need a new column.
- **Backlog during a restriction is excluded from automatic replies after release** until delivery B (slow start) exists, as the Decisions state.
- **Logout evidence is read from the current payload only**, not from the `statuses` history, so an old logout cannot latch a later ordinary disconnection.

### Validation

- Before the review (2026-12-27): API `lint`, `typecheck`, messaging unit, conformance and workflow specs; PostgreSQL `test/messaging-*` specs; shared and database `lint`/`typecheck`/`build`, `pnpm db:check`; web `lint`, `typecheck`, mock settings tests; `pnpm format:check`, `git diff --check`.
- Independent review, first pass: **FAIL** with 3 blocking and 5 important findings. All fixed. Each finding's old behavior was restored temporarily and the new test failed every time.
- Independent review, second pass: **PASS** with minor findings, fixed or recorded.
- Final numbers after the last change (commit `480cecd`): messaging-restriction PostgreSQL suite (`messaging-restriction.integration-spec.ts`) 19 passed; API `lint` and `typecheck`; web `lint`, `tsc` and 3 mock tests; `pnpm format:check` passed.
- Live check on the local WAHA profile with the owner's connection (2026-12-27): inbound message answered and delivered with the new code; a restriction set by hand blocked the reply and kept the held message unbatched; a real `/timelock` read released it without an automatic reply; Settings showed the restriction, end time, relink copy and QR action. The number was not unlinked (owner decision), so relinking is covered only by the simulated session.
- Not run: `messaging-review-regressions.integration-spec.ts` (2 tests skipped; it does not load `DATABASE_URL_TEST` by itself); `verify-privileges.sh` (grants unchanged); a real restriction on WhatsApp (see Follow-up).

### Follow-up

- [TD-26](../tech-debt-tracker.md): owner decision on `TemporaryBan` (resolved 2026-12-27).
- [TD-27](../tech-debt-tracker.md): qualification with a real restriction (HTTP 500 463/475 body, `LoggedOut`, `/timelock` and `/capping` answers under restriction, QR after `/restart`).
- [TD-28](../tech-debt-tracker.md): watch 463 per contact in the pilot.
- [TD-29](../tech-debt-tracker.md): relinking the number outside Agendoxa.
- Pending DOC-03 approval record link for ADR-0007.
- Deliveries [B](../active/msg-waha-b-reply-pacing.md) and [C](../active/msg-waha-c-similar-replies.md) remain planned and not implemented.
