# MSG · WAHA reply pacing and queue (delivery B)

> **Status:** Completed — B1 (queue and admission) and B2 (paced sends and inbox) implemented on their branches; independent reviews passed after fixes (2026-12-27). Not merged or deployed. Open items are tracked in the [debt tracker](../tech-debt-tracker.md) (TD-30 to TD-34). **Branches:** `feat/355-waha-pacing-queue` (B1, PR #359) and `feat/355-waha-send-pacing` (B2), chained on [A](msg-waha-a-restriction-detection.md) (PR #358). **Issue:** [#355](https://github.com/nanonoir/Agendoxa/issues/355).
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

- Nothing blocking. WhatsApp typing expiry rests on third-party evidence; see the B2 decisions.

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
- [x] B2 (2026-12-27, implementer): the rest of steps 6, 7, 9 and 10. Migration `0033`; send reservation in the `SUBMITTING` claim; typing minimum and presence; manual and native accounting; regeneration on late messages; validity of offers and confirmations; due-dispatch reconciliation; inbox `pacing`, `hasPendingReplies` and web display.
- [x] Fixes of the independent B2 review and of the second review, which passed with three findings (2026-12-27).
- [x] Closure (2026-12-27): outcome recorded, plan moved to `completed/`; design index and technical design state that A and B are implemented on their branches and C is not.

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

The B2 review decisions below are not yet reflected in the [technical design](../../design-docs/msg-waha-reply-pacing.md); this plan is their record.

Implementation decisions of B2 (2026-12-27):

- A temporary restriction, or a cap on new contacts, keeps paced replies `PENDING_SEND`; reconciliation resumes them (up to about 60 s after the release) if they are still authorized and valid. Meanwhile they count as waiting in the inbox. Turning the AI off for the business or the number, or pausing or retiring it, suppresses them. Handoff, ambiguity suspension, a stale control revision and a disconnection without restriction stay terminal, as before. Unpaced connections are unchanged.
- A conversation with an unsent automatic reply is busy: no new turn starts before that reply is resolved.
- Reply purpose: a conversational reply is superseded by a newer customer message and regenerated with priority; offers and confirmations need a live affirmation (authority, free slots, live challenge and booking) after every delay; reports of a completed command and handoff closings are sent as prepared. The purpose is decided with the draft and stored with it, so a recovered run keeps it. Only a reply that reports a command that did run is a result: losing it would leave the customer without knowing about a real change. Refusals and questions, also about a change, are conversational.
- Manual CRM sends are never delayed, also over the 20 ceiling, but count in it. A refused send releases its first-contact use; `UNKNOWN` keeps usage and spacing.
- Typing: WAHA 2026.11.1 (`session.gows.core.ts`, first part of the file read) sends composing and paused presence with no timer of its own. Third-party sources put WhatsApp's own expiry at about 25 s (10 s in another library); no whatsmeow source was found. The typing minimum (at most 12 s) fits. A send held by spacing renews the signal only in its last 20 s, without holding a transaction or a lease.
- `hasPendingReplies` (connection listing) gates the recovery line about pending messages.
- The conversation listing puts the conversations that need attention first, in the query and only for paced numbers. Its cursor carries the instant that decided the order, so a conversation that crosses the limit while someone pages is neither repeated nor skipped. Older cursors stay valid. "Responder yo" did not exist in the web: it was added as an indefinite takeover.

Decisions of the B2 review fixes (2026-12-27):

- **To be confirmed by the owner.** An offer or confirmation that stopped holding (`offer_expired`) is never sent. The same customer input is answered again, with priority, with the state of that moment and keeping the original wait instant. This runs a new turn: it replays no admitted command and extends no hold or challenge. It is not done when the turn admitted a command, or after three replies in a row failed this way without a new customer message. In those cases nothing is sent and the conversation shows "Requiere atención" at once, until someone answers or takes it, or a later reply goes out.
- Regenerating never moves the wait instant, however many times it happens. There is no limit on regenerations caused by new customer messages.
- A reply prepared before 0033 has no purpose, so nothing proves that it is still true. It is never sent as it is (`unverified_legacy`): it follows the same rule as an expired offer. It does not block its conversation, and both turning the AI off and the rollback query cover it.
- From the second review: a reply from before 0033 that is older than the attention limit (15 min) is not answered again. It is suppressed and marked for attention, since writing then would be an unsolicited message. Its age counts from its turn, so a draft recovered late is old too. A newer customer message still gets its own turn. Replies prepared by B2 and queued messages have no age limit: a long restriction must not lose them (BR-AGT-13).
- When the turn that replaces a dropped reply fails, the dropped reply is marked for attention. The inbox clears it when a later reply goes out or a person takes the conversation.
- The inbox `pacing` carries an optional `replyPending`. When it is false no reply is coming, and the inbox shows "Requiere atención" without "En espera de Doxa". A normal wait over 15 minutes shows both.
- Rescheduling always reads the availability of the new slot. Only the time the booking itself occupies counts as free, not the private rest of it nor another professional's time.
- A failed validity read leaves the reply unsent; reconciliation tries again.
- Typing signals of one reply run in order. The send waits up to 3 s for a signal in flight, and a refused, uncertain or failed send stops typing. The order holds inside one API process (single instance in the pilot).

## Release and rollback

Migration 0033 is additive: apply it (`db:migrate`) before starting an API with B2, and leave it in place on rollback. An API with B1 ignores `not_before` and `send_generation`: it sends every `PENDING_SEND` reply without spacing or validity checks, and suppresses the ones it claims under a restriction. Before rolling back to B1 or older, also wait until this is empty, or turn the AI of the number off with the current API still running (that suppresses them):

```sql
SELECT tenant_id, connection_id, count(*) FROM outbound_dispatches
WHERE dispatch_status = 'PENDING_SEND' AND source_kind = 'AI_REPLY' GROUP BY 1, 2;
```

Migration 0031 is additive and stays in place on rollback. The previous API does not read `conversation_reply_waits`: it finds the waiting messages as ungrouped input and, at startup, creates one batch per conversation without pacing. That repeats the burst this delivery prevents. Before rolling back:

1. Check what is waiting:

   ```sql
   SELECT tenant_id, connection_id, count(*) FROM conversation_reply_waits GROUP BY 1, 2;
   SELECT count(*) FROM conversation_batches WHERE status = 'READY' AND deadline_at IS NULL;
   ```

2. **Drain:** leave the current API running until both are empty. The previous API expects every `READY` batch to have a deadline. New messages keep joining the queue, so choose a quiet moment and repeat the check just before the switch.
3. **Hold, when the queue does not drain** (long backlog, or a restricted, capped or disconnected number): turn off the AI of that connection, or of the business, while the current API is still running. This removes the waits and stops their messages from being answered automatically, also after turning the AI on again. The conversations stay in the inbox: a person must answer them. Then repeat the check.
4. Turn the AI on again only when unpaced replies on that number are acceptable, or after returning to an API with the queue.

Never delete rows from `conversation_reply_waits` by hand: their messages stay eligible, and either API would answer them. For a restricted number, also follow the [delivery A notes](msg-waha-a-restriction-detection.md#release-and-rollback).

## Validation

Planned focused checks; results are recorded below each delivery:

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

B2 and its review fixes (2026-12-27, fix agent, before the second review). These runs cover the whole of B2, not only the fixes:

- API and database lint and typecheck, web lint and typecheck, `db:check`, database build, `format:check` and `git diff --check`: pass. The API typecheck failed before the fixes in the pacing suite.
- Unit, conformance and workflow specs (messaging, bookings, workflows, jobs platform, `test/`): 65 files, 882 tests pass. Web WhatsApp settings mock tests: 5 pass.
- PostgreSQL, API: messaging, admission, confirmation, conversational booking, live reads, booking writes and operation notices, 357 pass; free slots, 3; jobs, 11; `messaging-review-regressions`, `agent-runtime` and `agent-history`, 15 (they need `DATABASE_URL_TEST` preset in the shell). Database package: 167 pass.
- The pacing suite has 77 cases. The new `messaging-reply-validity` suite (22 cases) runs the real artifact store, orchestration, dispatch, verifier and Booking owners against PostgreSQL.
- Checked against the old behavior, one piece at a time: the new tests fail when the wait instant is reset, a reply from before pacing is sent, not reconciled or not cleaned up, an expired offer ends in silence, retries have no bound, a turn with an admitted command runs again, a cap drops the reply, typing is not stopped or not awaited, the listing ignores attention, a reschedule takes the old shortcut, its own time is not excluded or too much is, a failed read counts as invalid, or a recovered reply counts as a result.
- Not run: `verify-privileges.sh`, the browser check of the inbox and any WhatsApp acceptance, including typing on a real device.

Fixes of the second B2 review (2026-12-27):

- API lint and typecheck, shared typecheck and build, web lint and typecheck, `format:check` and `git diff --check`: pass.
- Unit, conformance and workflow specs (messaging, workflows, `test/`): 59 files, 833 tests pass. Web WhatsApp settings mock tests: 5 pass. PostgreSQL messaging suites: 9 files, 167 pass; the pacing suite now has 86 cases.
- The new tests fail without the age limit, with the age of the dispatch alone, with `replyPending` always true and without the mark after a failed turn.
- Not run: a browser check of the inbox labels (the web has no automated test for them).

Live check of B2 on the local WAHA (2026-12-27, real WhatsApp messages from a second account, before the last three review fixes):

- A 147-character reply was held 5.8 s after preparation (typing minimum less generation time) and then `DELIVERED`; the customer's messages showed as read.
- Restriction set by hand in the local database while a reply was `PENDING_SEND`: it stayed pending, the inbox showed "En espera de Doxa · 0 min", and it was sent once, about 60 s after a real `/timelock` read released the restriction.
- "Typing" was not observed: WhatsApp Web was in a background tab. Pending for the owner's manual test on a phone.
- Spacing between several contacts was not exercised live, only in tests.

## Final implementation outcome

### Implemented

- **B1 (`feat/355-waha-pacing-queue`):** migration `0031`; optional `ReplyPacingPolicy` port with the WAHA policy and `WAHA_PACING_*` defaults; `conversation_reply_waits` queue, admitted before generation, with 3 immediate starts per 60 s, spaced starts, 20 new contacts per rolling 60 min and slow start after link, relink or restriction end; `conversation.pacing-wake.v1` with durable generations; urgency coordinator in `workflows/messaging`; messages held by a restriction released through the queue; reconciliation of lost wakes, ungrouped input, admitted-not-running entries and orphan `READY` batches.
- **B2 (`feat/355-waha-send-pacing`):** migration `0033`; send reservation in the `SUBMITTING` claim transaction; typing minimum (at most 12 s) and presence after claim; manual CRM and confirmed native phone sends counted in the reservation; regeneration on late customer messages; validity of offers and confirmations revalidated after every delay; due-dispatch reconciliation; inbox `pacing` contract, `hasPendingReplies`, attention-first conversation listing, and web labels "En espera de Doxa · N min" and "Requiere atención", with "Responder yo" added as an indefinite takeover (it did not exist before).
- **Main areas:** `apps/api` messaging module, `workflows/messaging`, `platform/jobs` usage, `packages/database` (schema, grants, migrations `0031` and `0033`), `packages/shared` and the Messaging OpenAPI contract, `apps/web` inbox and WhatsApp settings.
- Delivery C is not started. Nothing is merged or deployed.

### Deviations from Design

- Inbox notices shipped in B, not C. The spec mapping listed them under C; the owner decided on 2026-12-21 and the technical design places them with the queue.
- The B2 review decisions (purposes of replies, regeneration rules, the 15-minute limit for pre-pacing replies, `unverified_legacy`, `replyPending`) are recorded only in this plan's [Decisions](#decisions). The technical design does not reflect them yet. They are not all owner-confirmed (see TD-30).

### Validation

- Results per delivery are in [Validation](#validation): B1 self-check and review fixes, B2 self-check and second-review fixes, and the live checks on the local WAHA.
- Independent reviews: B1 first FAILED, then PASSED after fixes; a second review of B1 and the temporary ban change passed. B2 first FAILED (2 blocking, 4 important), then PASSED with three follow-ups. All three follow-ups were fixed and covered by tests, but those last fixes were checked by the primary session, not by a third independent review.
- Live on the local WAHA with real messages from a second account: B1 three quick messages gave one admission and one reply; a restriction set by hand held a message until a real `/timelock` read released it. B2 a 147-character reply was held 5.8 s and delivered; a reply pending during a hand-set restriction was sent once about 60 s after release, and the inbox showed "En espera de Doxa".
- Not run or not observed: spacing between several contacts (covered only by tests), typing on a real device, `verify-privileges.sh`, the browser check of the inbox labels, and the manual WhatsApp acceptance with the owner.

### Follow-up

- [TD-30](../tech-debt-tracker.md): owner confirmation of the expired-offer re-answer rule, the three-invalid-reply limit and the 15-minute rule for pre-pacing replies.
- [TD-31](../tech-debt-tracker.md): backlog and old replies after an outage or a start with jobs disabled; resume delay of up to about 60 s after a restriction ends.
- [TD-32](../tech-debt-tracker.md): typing not observed on a real device; WhatsApp's typing expiry rests on third-party sources.
- [TD-33](../tech-debt-tracker.md): typing order and pacing clock assume one API process.
- [TD-34](../tech-debt-tracker.md): `connection_reply_activity` is never pruned.
- Update the technical design text with the B2 review decisions once the owner confirms them (TD-30).
- Real-restriction qualification remains TD-27 from [delivery A](msg-waha-a-restriction-detection.md#follow-up).
- Delivery [C](msg-waha-c-similar-replies.md) was implemented after this closure, on `feat/356-waha-similar-replies`; see its outcome.
