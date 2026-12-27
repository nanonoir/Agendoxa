# MSG · WAHA reply pacing and queue (delivery B)

> **Status:** Active — B1 (queue and admission) implemented and reviewed, with the review findings fixed (2026-12-27); B2 pending. **Branch:** `feat/355-waha-pacing-queue`, chained on [A](../completed/msg-waha-a-restriction-detection.md) (PR #358). **Issue:** [#355](https://github.com/nanonoir/Agendoxa/issues/355).
> **Order:** second of three deliveries (A → B → [C](msg-waha-c-similar-replies.md)).

## Objective

Pace automatic replies per WAHA connection: Doxa only starts generating when the conversation's turn arrives, and every automatic submission respects spacing and a typing minimum reserved atomically with the send. Show waiting conversations in the CRM inbox.

Completion is observable when:

- Replaying the incident pattern (10 new contacts in 35 s) produces 3 immediate starts, then spaced starts (new 20–40 s), never more than 20 new contacts per rolling 60 min, and no two automatic sends closer than the reserved gap.
- A customer writing while waiting keeps the position; a takeover discards the wait; a late customer message regenerates a conversational reply and expired offers/confirmations are never sent.
- No artificial delay exists for a connection without a pacing policy.
- The inbox shows "En espera de Doxa · N min" and "Requiere atención" after 15 min, with "Responder yo".
- Waits survive restarts: lost wakes, orphan `READY` batches and due dispatches are repaired by reconciliation without double debit or resend.

## Context

- Behavior: [UC-03 BR-AGT-07–17](../../product-specs/uc-03/business-rules.md), [INV-MSG-12, EJ-70](../../product-specs/uc-03/invariants.md), [UC-02 CU-14 A7](../../product-specs/uc-02/use-cases.md).
- Design: [ADR-0007](../../design-docs/decisions/ADR-0007-waha-reply-pacing-and-restriction.md), [technical design §B, B/C, recovery, deployment](../../design-docs/msg-waha-reply-pacing.md), [CON-03 INT-DM-04/06/10](../../design-docs/integration-contracts.md), [ADR-0005](../../design-docs/decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md).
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
5. `conversation.pacing-wake.v1`: candidate selection without the pacing lock, lock order conversation → guards → pacing row last, revalidation, burst/spacing/cap/interleave accounting, admission transaction, next wake.
6. Orchestration: claim revalidation, runtime budget at claim, presence after claim with restriction recheck, persisted earliest send.
7. Dispatch: final check and reservation in the `SUBMITTING` claim; reschedule early sends with a new generation; offers/confirmations revalidated; manual and native accounting; `UNKNOWN` kept conservative.
8. Urgency coordinator in `workflows/messaging` using Booking owner contracts.
9. Reconciliation extensions in `MessagingWorkerService`.
10. Inbox contract, OpenAPI and web display.
11. Validation (below); update CON-03 or the design only if implementation deviates; close the plan in the delivering PR.

## Progress

- [x] Specs, ADR-0007 and technical design written (2026-12-21).
- [x] B1 (2026-12-27): steps 1–5, 8, the claim half of 6, and the B1 part of 9 (lost or overdue wakes, eligible ungrouped input, admitted-not-running, orphan `READY` batches). Migration `0031`; `ReplyPacingPolicy` and WAHA policy; queue, wake and admission; urgency coordinator; release after a restriction through the queue.
- [ ] B2: rest of steps 6, 7, 9 and 10 (dispatch fields, send reservation, typing minimum, manual and native accounting, regeneration on late messages, inbox display and contract).

### Incomplete until B2 (B1 merges first)

- Spacing applies between turn starts, not between sends: two replies can still be submitted close together, and there is no typing minimum.
- Manual CRM and native phone sends are not counted in the activity history.
- An AI reply already being generated or dispatched when a restriction starts is still suppressed permanently; it is not queued again.
- A customer message arriving after the claim supersedes the turn as before; there is no prioritized regeneration.
- The 20-new ceiling is enforced at admission only, not rechecked at send.
- The inbox shows no waiting state; `next_send_at` and the send purposes of the activity table are unused.
- B2 needs its own migration for the `outbound_dispatches` fields and a submission decision in the policy port.

## Decisions

Owner decisions of 2026-12-21:

- Gate before generation; 3 immediate starts per 60 s; gaps new 20–40 s, known 3–8 s; 20 new contacts per rolling 60 min; 60 s slow start with burst 1 after link, relink or restriction end.
- Queue order: urgent expiries (every conversation with an active HOLD or pending confirmation), then known conversations interleaving one new contact after three known, FIFO within groups.
- "New contact" = never replied to by this number.
- Customer writes while waiting → same wait, same position. Customer writes just before send → conversational reply regenerated with priority; offers/confirmations only if still valid.
- CRM manual replies are immediate but participate in the reservation; confirmed native phone replies count at their real time.
- Inbox: "En espera de Doxa · N min", "Requiere atención" after 15 min, existing "Responder yo"; no automatic handoff.
- Inbox notices ship in B (the design places them with the queue); the spec mapping listed them under C.

Owner decision of 2026-12-27: restriction notices in Settings › WhatsApp and the manual send rejection are short and do not name Doxa; the recovery notice reads “Las respuestas automáticas ya están habilitadas”.

Implementation decisions of B1:

- "Pending confirmation" means a presented, unconsumed, unsuperseded and unexpired Messaging confirmation challenge.
- An admitted turn that has not started when a restriction, disconnection or cap blocks it is dissolved: its start is refunded and the wait returns with the original position.
- A number that is not `CONNECTED` blocks its queue; a wait whose control revision changed is discarded like a stale claim.
- Batches created before the queue keep their deadline; expired never-claimed ones are superseded by reconciliation.
- Spacing and windows use the injected application clock, not database time (single API instance in the pilot).
- The single WAHA policy applies to every connection. Activity history is not pruned yet.
- `WAHA_PACING_TYPING_*`, `ATTENTION_MINUTES` and similarity variables are read by their later deliveries. The env example files were not edited.
- Deploy runs `jobs:migrate` for the new `conversation.pacing-wake.v1` queue. To roll back, follow [Release and rollback](#release-and-rollback).

Decisions of the B1 review fixes (2026-12-27):

- A start is immediate only if the allowance was free when the conversation was queued and no spaced start happened since. A queued start respects the gap of every earlier start, not only of the last one.
- A conversation under ambiguity suspension keeps its turn, because the suspension blocks communication and not business authority (ADR-0003, CON-03 §5). The turn is not recorded as a start, takes no new-contact slot and shows no seen or typing. A provider cap still holds it. Lifting the suspension starts nothing (BR-HND-07): a wait left from before is discarded and its messages stay as context.
- A first link starts slow whichever observation reports it, including the QR request. A number that was connected before and was not waiting for a QR is an ordinary reconnect.
- Follow-up (2026-12-27): an unlinked device stays `AWAITING_QR` through the starting statuses, so a relink without restriction also starts slow. Superseding an expired pre-queue batch locks the conversation first and then wakes the queue.
- The recovery notice needs an `ACTIVE` and `CONNECTED` number with the business and connection AI on. The line about pending messages is hidden while new contacts are capped. The web does not know whether messages are actually pending; that data arrives with the B2 inbox contract.

Design adjustments from the second review are recorded in the [technical design](../../design-docs/msg-waha-reply-pacing.md).

## Release and rollback

Migration 0031 is additive and stays in place on rollback. The previous API does not read `conversation_reply_waits`: it finds the waiting messages as ungrouped input and, at startup, creates one batch per conversation without pacing. That repeats the burst this delivery prevents. Before rolling back:

1. Check what is waiting:

   ```sql
   SELECT tenant_id, connection_id, count(*) FROM conversation_reply_waits GROUP BY 1, 2;
   SELECT count(*) FROM conversation_batches WHERE status = 'READY' AND deadline_at IS NULL;
   ```

2. **Drain:** leave the current API running until both are empty. The previous API expects every `READY` batch to have a deadline. New messages keep joining the queue, so choose a quiet moment and repeat the check just before the switch.
3. **Hold, when the queue does not drain** (long backlog, or a restricted, capped or disconnected number): turn off the AI of that connection, or of the business, while the current API is still running. This removes the waits and stops their messages from being answered automatically, also after turning the AI on again. The conversations stay in the inbox: a person must answer them. Then repeat the check.
4. Turn the AI on again only when unpaced replies on that number are acceptable, or after returning to an API with the queue.

Never delete rows from `conversation_reply_waits` by hand: their messages stay eligible, and either API would answer them. For a restricted number, also follow the [delivery A notes](../completed/msg-waha-a-restriction-detection.md#release-and-rollback).

## Validation

Planned focused checks (to be recorded with real results):

- Unit: policy with deterministic clock and random bounds (windows, FIFO, interleaving, caps, slow start, typing).
- PostgreSQL integration (`pnpm db:test:up`, `pnpm --filter @agendoxa/api test:integration`): two concurrent wakes, manual vs automatic claims, rollback, self-rescheduling with new generations, lost jobs and restart at each claim boundary, cross-tenant isolation, no double debit or resend, no delays without a policy.
- API/shared/web lint and typecheck; database `db:check`; `verify-privileges.sh` for grants.
- Manual WhatsApp acceptance on Onflow Local with the owner, never a mass test on the production number.

B1 results (2026-12-27, implementer self-check, before the independent review):

- API and database lint and typecheck, web lint and typecheck, `db:check`, database build, `format:check` and `git diff --check`: pass.
- Unit, conformance and workflow specs (messaging, bookings, workflows, jobs, module graph): 41 files, 525 tests pass. Web WhatsApp settings mock tests: 3 pass.
- PostgreSQL, API (messaging, admission, confirmation, conversational booking, live reads, jobs, bookings): 159 pass, 2 skipped, including 22 new queue cases. Database package: 167 pass.
- Guard removal checked: the queue suite fails without the generation check, the takeover discard, the claim release, the new-contact ceiling, the spacing gap, slow start, the control revision check, either reconciliation repair or the drain at release.
- Not run: `agent-history` and `agent-runtime` suites (they need `DATABASE_URL_TEST` preset in the shell), `verify-privileges.sh` (the existing grant is `ON ALL TABLES`), any WhatsApp acceptance.

B1 review fixes (2026-12-27):

- API and web lint and typecheck, `format:check` and `git diff --check`: pass.
- Unit, conformance and workflow specs (messaging, workflows, jobs platform): 28 files, 422 tests pass. Web WhatsApp settings mock tests: 4 pass.
- PostgreSQL, API (messaging, admission, confirmation, jobs): 133 pass, 2 skipped. The queue suite now has 28 cases, including one where `conversation.pacing-wake.v1` reschedules itself through the real pg-boss scheduler.
- Checked against the old code: the new tests for the queued gap, first-link slow start, suspended turns and both wakes after a superseded batch fail there. The pg-boss case fails when a wake reuses its generation.
- Not run: any WhatsApp acceptance, and a browser check of the settings notices.

Second independent review of B1 and the temporary ban (2026-12-27): PASS. Its only finding, a late older ban shortening a newer one, is fixed: the furthest reported end wins within an episode (reducer specs and the PostgreSQL restriction suite pass).

Live check of B1 on the local WAHA (2026-12-27, real WhatsApp messages from a second account, before the temporary ban change):

- Three quick messages produced one admission, one batch of three sources and one `DELIVERED` reply.
- Restriction set by hand in the local database: the next message got no reply. A real `/timelock` read released it and the held message was admitted and answered 7 s later, with slow start set.
- The queue spacing between several contacts was not exercised live, only in tests.

## Final implementation outcome

Pending.
