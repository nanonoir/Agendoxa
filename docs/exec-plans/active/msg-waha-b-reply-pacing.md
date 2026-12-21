# MSG Â· WAHA reply pacing and queue (delivery B)

> **Status:** Active â€” planned, not started (2026-12-21). **Branch:** task branch from `origin/develop` after [A](msg-waha-a-restriction-detection.md) is integrated. **Issue:** [#355](https://github.com/nanonoir/Agendoxa/issues/355).
> **Order:** second of three deliveries (A â†’ B â†’ [C](msg-waha-c-similar-replies.md)).

## Objective

Pace automatic replies per WAHA connection: Doxa only starts generating when the conversation's turn arrives, and every automatic submission respects spacing and a typing minimum reserved atomically with the send. Show waiting conversations in the CRM inbox.

Completion is observable when:

- Replaying the incident pattern (10 new contacts in 35 s) produces 3 immediate starts, then spaced starts (new 20â€“40 s), never more than 20 new contacts per rolling 60 min, and no two automatic sends closer than the reserved gap.
- A customer writing while waiting keeps the position; a takeover discards the wait; a late customer message regenerates a conversational reply and expired offers/confirmations are never sent.
- No artificial delay exists for a connection without a pacing policy.
- The inbox shows "En espera de Doxa Â· N min" and "Requiere atenciÃ³n" after 15 min, with "Responder yo".
- Waits survive restarts: lost wakes, orphan `READY` batches and due dispatches are repaired by reconciliation without double debit or resend.

## Context

- Behavior: [UC-03 BR-AGT-07â€“17](../../product-specs/uc-03/business-rules.md), [INV-MSG-12, EJ-70](../../product-specs/uc-03/invariants.md), [UC-02 CU-14 A7](../../product-specs/uc-02/use-cases.md).
- Design: [ADR-0007](../../design-docs/decisions/ADR-0007-waha-reply-pacing-and-restriction.md), [technical design Â§B, B/C, recovery, deployment](../../design-docs/msg-waha-reply-pacing.md), [CON-03 INT-DM-04/06/10](../../design-docs/integration-contracts.md), [ADR-0005](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md).
- Current flow: `conversation.group.v1` (5 s debounce) creates a `READY` batch and enqueues `conversation.batch-ready.v1`; orchestration claims, runs Doxa and enqueues `conversation.reply-dispatch.v1` with `dueAt = now`. pg-boss `localConcurrency` 2 is per queue and process; nothing paces per connection.
- Constraints found during investigation:
  - The batch deadline is 30 s from creation: waiting must happen before the batch exists.
  - `RUNNING` is recovered after 120 s and `SUBMITTING` becomes `UNKNOWN` after 30 s: never wait in those states, never sleep inside jobs (`expireInSeconds` 60).
  - Re-enqueuing a job's own key collides with its active job (`job_i6`): use a new generation.
  - pg-boss fetch order is not customer order; ordering lives in the database.
  - Holds last 10 min; holds and challenges must be revalidated, never extended.
  - `stop_typing` currently fires before the send.

## Scope

**Included**

- Optional `ReplyPacingPolicy` port (pure; injected clock and randomness) and the WAHA policy with `WAHA_PACING_*` code defaults.
- Tables `connection_pacing`, `conversation_reply_waits`, `connection_reply_activity`; batch fields (`deadline_at` unset before claim, `started_at`, admission identity); dispatch fields (`send_generation`, `not_before`, purpose and validity reference, generation timing). Grants.
- Wait upsert in `conversation.group.v1`; new job kind `conversation.pacing-wake.v1` with durable generation; admission transaction materializing the batch; claim revalidation with the runtime budget starting at claim.
- Urgency hints from Booking through the `workflows/messaging` coordinator.
- Presence after claim; typing minimum persisted at preparation; final submission check and send reservation in the `SUBMITTING` claim transaction; manual CRM and native phone accounting.
- Reconciliation of wakes, ungrouped input, admitted-not-running entries, orphan `READY` batches and due dispatches.
- Optional inbox `pacing` contract fields and web display; OpenAPI and shared contract.
- Releasing messages retained during a restriction (from A) through the queue with slow start.

**Excluded**

- Similar-reply delay and greeting ([C](msg-waha-c-similar-replies.md)); per-connection settings; official Cloud API.

**Dependencies**

- A integrated (restriction state, `connection_reply_contacts`, blocking guards).

**Unresolved**

- WAHA typing auto-expiry and whether bounded renewal is needed (qualify).

## Execution plan

1. Branch from `origin/develop` after A; link the Issue.
2. Migrations, schema, grants and backfills.
3. `ReplyPacingPolicy` port, WAHA policy and config validation; wire the optional binding in `messaging.module.ts`.
4. Wait upsert in `messaging-worker.service.ts` group handler; keep eligible messages unbatched; takeover discards the wait atomically.
5. `conversation.pacing-wake.v1`: candidate selection without the pacing lock, lock order conversation â†’ guards â†’ pacing row last, revalidation, burst/spacing/cap/interleave accounting, admission transaction, next wake.
6. Orchestration: claim revalidation, runtime budget at claim, presence after claim with restriction recheck, persisted earliest send.
7. Dispatch: final check and reservation in the `SUBMITTING` claim; reschedule early sends with a new generation; offers/confirmations revalidated; manual and native accounting; `UNKNOWN` kept conservative.
8. Urgency coordinator in `workflows/messaging` using Booking owner contracts.
9. Reconciliation extensions in `MessagingWorkerService`.
10. Inbox contract, OpenAPI and web display.
11. Validation (below); update CON-03 or the design only if implementation deviates; close the plan in the delivering PR.

## Progress

- [x] Specs, ADR-0007 and technical design written (2026-12-21).
- [ ] Steps 1â€“11.

## Decisions

Owner decisions of 2026-12-21:

- Gate before generation; 3 immediate starts per 60 s; gaps new 20â€“40 s, known 3â€“8 s; 20 new contacts per rolling 60 min; 60 s slow start with burst 1 after link, relink or restriction end.
- Queue order: urgent expiries (every conversation with an active HOLD or pending confirmation), then known conversations interleaving one new contact after three known, FIFO within groups.
- "New contact" = never replied to by this number.
- Customer writes while waiting â†’ same wait, same position. Customer writes just before send â†’ conversational reply regenerated with priority; offers/confirmations only if still valid.
- CRM manual replies are immediate but participate in the reservation; confirmed native phone replies count at their real time.
- Inbox: "En espera de Doxa Â· N min", "Requiere atenciÃ³n" after 15 min, existing "Responder yo"; no automatic handoff.
- Inbox notices ship in B (the design places them with the queue); the spec mapping listed them under C.

Design adjustments from the second review are recorded in the [technical design](../../design-docs/msg-waha-reply-pacing.md).

## Validation

Planned focused checks (to be recorded with real results):

- Unit: policy with deterministic clock and random bounds (windows, FIFO, interleaving, caps, slow start, typing).
- PostgreSQL integration (`pnpm db:test:up`, `pnpm --filter @agendoxa/api test:integration`): two concurrent wakes, manual vs automatic claims, rollback, self-rescheduling with new generations, lost jobs and restart at each claim boundary, cross-tenant isolation, no double debit or resend, no delays without a policy.
- API/shared/web lint and typecheck; database `db:check`; `verify-privileges.sh` for grants.
- Manual WhatsApp acceptance on Onflow Local with the owner, never a mass test on the production number.

## Final implementation outcome

Pending.
