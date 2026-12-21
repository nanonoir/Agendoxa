# MSG Â· WAHA restriction detection and notice (delivery A)

> **Status:** Active â€” planned, not started (2026-12-21). **Branch:** task branch from `origin/develop` (to be created at implementation start). **Issue:** [#354](https://github.com/nanonoir/Agendoxa/issues/354).
> **Order:** first of three deliveries (A â†’ [B](msg-waha-b-reply-pacing.md) â†’ [C](msg-waha-c-similar-replies.md)).

## Objective

Detect a WhatsApp provider restriction on a WAHA connection, persist it as the provider-neutral connection error `PROVIDER_RESTRICTED`, stop every activity on that number (automatic and manual sends, seen/typing, new Doxa turns), audit it and show it in the CRM. Recover only from positive evidence: a confirmed new pairing after a logout, or an explicit provider end signal when the device was never logged out.

Completion is observable when:

- Replaying the 2026-12-18 incident payloads (timelock `RESTRICT_ALL_COMPANIONS` followed by logout) leaves the connection restricted with `requires_relink`, blocks sends and presence, and records one `SYSTEM` audit event.
- No later webhook, poll, QR request (`already_connected` or challenge) or generic `WORKING` clears the restriction; a confirmed new pairing does.
- Without logout, only an explicit end signal clears it, with the "La restricciÃ³n terminÃ³" notice and slow start initialized.
- Settings â€º WhatsApp shows the alert, informational end time and the conditional QR action; old and new CRM readers tolerate the new error.

## Context

- Incident: production demo of 2026-12-18 (single WAHA GOWS connection); WhatsApp applied Reachout Timelock `RESTRICT_ALL_COMPANIONS` for about 6 h and logged the device out 0.3 s later. The API ignored the signal. Evidence is kept on the VPS under `/root/incidente-wa-1218` (root only; contains personal data, never commit it).
- Behavior: [UC-03 BR-CH-08â€“13, BR-AUD-01](../../product-specs/uc-03/business-rules.md), [INV-MSG-11, EJ-70â€“72](../../product-specs/uc-03/invariants.md), [UC-02 CU-18 A7](../../product-specs/uc-02/use-cases.md).
- Design: [ADR-0007](../../design-docs/decisions/ADR-0007-waha-reply-pacing-and-restriction.md), [technical design Â§A, recovery, deployment](../../design-docs/msg-waha-reply-pacing.md), [CON-03](../../design-docs/integration-contracts.md), [messaging port reference](../../references/messaging-port-reference.md).
- Current gaps found during investigation:
  - `waha-event-normalizer.ts` maps `WORKING â†’ CONNECTED` and drops `reachoutTimelock` / `messageCapping`.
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

- Reply pacing, queue, typing minimum, inbox wait notices ([B](msg-waha-b-reply-pacing.md)); similar replies ([C](msg-waha-c-similar-replies.md)).
- Automatic relink, rerouting, resending, per-connection settings, official Cloud API work.

**Dependencies**

- Release order: tolerant web and contract consumers before the API emits the new error or fields.
- Automatic backlog drain after release must not run without B's slow start: in A, messages received during a restriction are released through the existing flow only after B exists, or kept for human attention (see Decisions).

**Unresolved**

- WAHA evidence for explicit end, cap release and new pairing must be qualified on the pinned deployment; without proof the restriction stays blocked.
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
- [ ] Steps 1â€“12.

## Decisions

- Restriction is the connection error `PROVIDER_RESTRICTED`, not a new status; it blocks automatic and manual sends and presence (owner, 2026-12-21).
- Logged out â†’ relink with QR; cleared only by a confirmed new pairing. Not logged out â†’ auto-recover only on explicit provider confirmation, with CRM notice and slow start; never by clock (owner, 2026-12-21).
- Messages received during a restriction enter the queue with slow start; those waiting over 15 min show "Requiere atenciÃ³n" (owner, 2026-12-21). Until B ships, they stay unbatched and are not drained automatically.
- `CAPPED` blocks first contacts only and warns in the CRM (owner, 2026-12-21).
- Durable rationale: [ADR-0007](../../design-docs/decisions/ADR-0007-waha-reply-pacing-and-restriction.md).

## Validation

Planned focused checks (to be recorded with real results):

- API: `pnpm --filter @agendoxa/api lint`, `typecheck`, unit tests for the normalizer, reducer and transport mapping with fixture replays.
- Shared/web: `pnpm --filter @agendoxa/shared typecheck` and `build`; `pnpm --filter @agendoxa/web lint` and `typecheck`; old/new reader compatibility.
- Database: `pnpm --filter @agendoxa/database lint`, `typecheck`, `build`; `pnpm db:check`; `pnpm db:test:up` then `pnpm --filter @agendoxa/api test:integration` for races between stale polls and webhooks, audit dedupe and blocked manual sends.
- Production artifacts: `verify-privileges.sh` after grants change.
- Live qualification on the local WAHA profile only with the owner's coordination.

## Final implementation outcome

Pending.
