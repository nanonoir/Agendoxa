# WAHA reply pacing and restriction recovery

**Accepted direction (2026-12-21). Delivery A is implemented on branch `feat/354-waha-restriction-detection`, and part B1 of delivery B (durable queue, wakes and admission before generation) on `feat/355-waha-pacing-queue`. B2 (paced sends, typing minimum, manual and native accounting, inbox) and C are not implemented.** The [delivery B plan](../exec-plans/active/msg-waha-b-reply-pacing.md) lists what stays incomplete until B2. [ADR-0007](decisions/ADR-0007-waha-reply-pacing-and-restriction.md) explains the boundary. [UC-03 BR-CH-08–13 and BR-AGT-07–17](../product-specs/uc-03/business-rules.md) own behavior; [CON-03](integration-contracts.md) owns integration semantics. This design separates three deliveries:

| Delivery | Change | Safety boundary |
|---|---|---|
| A — restriction | Normalize signals, persist restrictions and caps, reconcile sessions, expose alerts and block activity | Effective even without B: retain eligible inbound unbatched while blocked and regroup on release. Never enable automatic backlog drain without B's slow start |
| B — pacing | Durable waits, admission, presence timing, send reservations, recovery and inbox | Queue before generation; serialize actual submissions separately |
| C — similar replies | One additional delay and personalized greeting | Reuse B's dispatch, not a second queue or another generation of the reply |

## Ports and ownership

Use the optional capability bindings in `messaging.module.ts`. Messaging defines `ReplyPacingPolicy`: given trusted time, scoped activity, queue candidates, urgency and limits, return an admission decision (candidate or next check) or a submission decision (earliest instant and reservation parameters). The WAHA implementation owns the profile and random sampling; inject clock and randomness for deterministic tests. No I/O, sleeping, jobs or database handles in this policy. No policy means no pacing state, extra wait or artificial typing minimum. Still enforce ordinary dispatch authorization. Require the binding for WAHA when B is enabled.

Extend the neutral connection observation with explicit restriction evidence (`active`, `ended` or `unknown`), optional end instant, logout/new-pairing evidence, cap and warning signals. A read capability returns the same observation for an explicit connection; a submission can carry a signal **alongside** its existing outcome. Keep `reachoutTimelock`, session parsing, WAHA status names and numeric errors inside the WAHA adapters. Neither an agent nor a CRM client interprets provider payloads.

Messaging owns history, wait selection, batch membership, dispatch and recovery. A coordinator in `workflows/messaging` obtains the real active HOLD or confirmation expiry and current offer/challenge validity through Booking and the relevant owner contracts. Pass urgency hints into Messaging; never join Booking tables from Messaging or call back into the workflow from its repository. A hint is not permission to send. Intake protection and screening under [CON-03 §4.2](integration-contracts.md#42-intake-and-evidence-at-the-deadline) commit independently **before** any debounce or wait.

## Durable state (0030 onward)

Add versioned migrations beginning at the next available number (0030 at design time). Extend `packages/database/src/schema/messaging.ts` and the production grants in [`10-app-grants.sql`](../../infra/production/sql/10-app-grants.sql) together. No scheduler schema changes. Names below are target storage, not current exports.

| Delivery / relation | Fields and invariants |
|---|---|
| A · `channel_connections` | Preserve `last_error_code = PROVIDER_RESTRICTED` independently of `connection_status` and `lifecycle`. Add `restricted_at`, nullable `restricted_until`, `requires_relink`, `restriction_revision`, `pairing_generation`, `new_contacts_capped`, `warning_code`, `restriction_ended_at`, `slow_start_until`. A restriction episode, not each poll, identifies its audit/notice |
| A/B · `connection_reply_contacts` | Unique tenant, connection, scoped external identity; first confirmed outbound instant. Backfill from attributable accepted outbound and confirmed native history before enforcing caps. Never infer “known” from inbound, CRM membership or another number |
| B · `connection_pacing` | One row per tenant/connection: `wake_generation`, `wake_due_at`, `known_streak`, `next_start_at`, `next_send_at`. Serialization point, not the sole record of rolling usage |
| B · `conversation_reply_waits` | Unique tenant/connection/conversation, stable `queued_at` and ID, latest `inbound_generation`, exact `control_revision`, `quiet_until`, nullable `urgent_until`, regeneration priority. Index by scope, due time and FIFO key. Remove on admission or discard; subsequent ingress can wait separately from an immutable batch |
| B · `connection_reply_activity` | Scoped identity, `kind` (admission, submission, native), `occurred_at`, first-contact classification, sampled gap, outcome and applicable batch, dispatch/attempt or native provider message reference. Unique per admission batch, submission attempt and confirmed native message respectively; index by scope/time and identity. Count distinct first contacts once across reservation and confirmation |
| B · `conversation_batches` | Allow `deadline_at` to be unset before first claim; record `started_at` and admission identity. `READY` plus admission is recoverable without a second debit. Source IDs, control and inbound snapshots never change |
| B/C · `outbound_dispatches` | Persist `send_generation`, `not_before`, reply purpose and trusted validity reference, generation timing; C adds nullable `similarity_checked_at` and `extra_delay_ms` (zero is a completed negative check) |

Use tenant-qualified keys and composite references that enforce the same connection and conversation; timestamps are absolute instants. Use database time for competing workers. Do not duplicate bodies or phone numbers in activity. Prune rolling history only beyond all active windows and recovery needs; retain known-contact evidence under existing identity retention/deletion rules. Missing trustworthy history cannot be backfilled from guesses.

## A — restriction state machine

One transactional reducer merges every write, including `WebhookIntakeService`, session reads, `requestQrChallenge` (`already_connected` and challenge), transport outcomes and repository updates. Preserve the distinct error in `toConnectionError`. Serialize on the connection and compare the observed pairing and restriction revision after external reads. Ignore stale clears and duplicate transitions. An older poll cannot clear a newer restriction.

| Evidence | Transition and effect |
|---|---|
| Active restriction, including a WAHA send signal 463/475 | Set or refresh the episode; record a `SYSTEM` audit event on transition, CRM alert and informational end time if known. Block new runs, seen/typing and **all** API submissions, including manual. Eligible inbound continues to wait. Already submitted work still reconciles |
| Logout while restricted | Latch `requires_relink`; show QR action. Only confirmed **new pairing** for this connection after the episode clears this latch and restriction, not QR issuance, old pairing evidence or an end signal alone. A pairing is new only if the device was seen unlinked after the logout (see below) |
| Explicit end from a fresh provider read, no logout | Clear restriction, record recovery and “Las respuestas automáticas ya están habilitadas” (copy: product-owner decision 2026-12-27), set slow start and wake the queue. A confirmed link/relink also initializes slow start. Do not override pause, retirement, AI controls or a separate cap |
| Clock passes end; pushed or cached end statement; absent field, unavailable read, generic `WORKING`, QR request or unrelated error | No clear. Keep the restriction even if connectivity changes. Never infer recovery from absence |
| `CAPPED` / warning | Cap blocks only first contacts, including manual initiation; show a CRM warning and continue known traffic. Clear cap on affirmative provider evidence. Other warnings are notices only |

On startup and every 60 s, reconcile both connected and restricted WAHA connections, including restricted disconnected sessions. Use `readConnection` plus the adapter's restriction read outside transactions, with bounded concurrency, timeout and per-connection failure isolation. Feed the same reducer as authenticated webhooks. Do not relink automatically. The restriction and cap reads query WhatsApp, so request them only for restricted and capped connections, plus one restriction read per connection at startup. Persist signal and delivery result together: 463/475 alone does not prove non-submission. Without definitive refusal use `UNKNOWN` and status recovery, never resend. A restriction cannot retract an in-flight request.

**Evidence on the pinned WAHA (2026.11.1, GOWS), read from its public source:**

- **End.** `reachoutTimelock.isActive: false` in `session.status` or `me` is not evidence: a local WAHA timer produces it at `timeEnforcementEnds` with the same shape as a real end. Only `GET /api/sessions/{s}/timelock` queries WhatsApp and may end an episode. Every newer active signal is written, so it outdates a read already in flight.
- **Cap.** `me.messageCapping` is cached. While capped, read `GET /api/sessions/{s}/capping`.
- **Logout.** WAHA goes to `FAILED` with `data.reason.event: "LoggedOut"` and stays there. `StreamReplaced`, `ConnectFailure` and `TemporaryBan` also end in `FAILED` without being logouts. If the logout notice is lost or arrives before the timelock, nothing latches, so Settings offers the QR to every restricted connection that is not `CONNECTED`.
- **Restart.** `POST /start` ignores a `FAILED` session, which stays registered as running; the QR request uses `POST /restart` for it. It keeps the credentials and never logs out.
- **New pairing.** WAHA asks for a QR or a passkey only without credentials. That state, seen by webhook, poll or our own issued challenge, latches the relink and is kept as `AWAITING_QR` until a later `WORKING` confirms the pairing. Events older than the last confirmed connection or logout belong to an earlier pairing.
- **Send errors 463/475** arrive as HTTP 500 with `server returned error 463` in `exception`. Match only that field: `request.body` echoes the customer text. Never log the body.
- **Unknown status.** A session read without a known status says nothing about connectivity and changes no status.

## B — admission before generation

1. `conversation.group.v1` rechecks the latest inbound generation and five-second quiet period. Upsert one wait instead of creating a batch. New eligible messages update the same wait and quiet deadline without resetting position. Keep `eligibleForAi` and null `batchId` until admission. A restriction alone is not handoff. During takeover discard waiting eligibility and remove the wait atomically; retain history. Handback does not resurrect it.
2. Schedule `conversation.pacing-wake.v1` against the connection. Persist due time **and a monotonic generation** with the enqueue in the initiating `TransactionScope`. Advance an existing wake when an earlier opportunity appears, especially a known arrival behind capped new contacts. Ignore stale generations. A blocked queue with no predictable release depends on an observation and reconciliation, not a tight retry loop.
3. Read candidates without locking the pacing row. Exclude blocked, busy and not-yet-quiet conversations. Rank genuinely urgent live expiries first, then prioritize regeneration over ordinary backlog. Otherwise take known FIFO, interleaving one eligible new after three known, or new if no known is ready. Tie-break FIFO by original enqueue instant then ID. Persist the streak across wakes. No priority overrides a cap, restriction or TTL.
4. Lock the selected conversation first, obtain required control/connection and business-owner guards in their established order, then the connection pacing row **last**. Recheck generation, exact `controlRevision` equality, current candidate/order, activity and controls. If stale, finish and reselect outside the locks; never lock another conversation while holding pacing. Connection-only observations schedule a wake, never walk back into conversation locks. Use the same order for takeover, native accounting and dispatch.
5. Under that lock count immediate starts over the rolling burst window. Once exhausted, space further starts using the persisted gap of every earlier contact; do not turn three immediate starts into three simultaneous sends. A conversation that had to wait for the allowance stays spaced, even when a newcomer starts immediately in between. Slow start reduces the immediate allowance. Reserve first-contact capacity at admission so concurrent generations cannot oversubscribe it. An outstanding reservation does not itself make a contact known. Transfer it to actual usage on submission without double counting; release unused provisional capacity on proven abandonment. Enforce the rolling ceiling again at send. A conversation under ambiguity suspension waits like the others, but its turn runs outside these limits and without seen or typing: its reply is always suppressed ([ADR-0003](decisions/ADR-0003-whatsapp-connections-and-handoff.md)).
6. In one transaction materialize the ordered eligible sources, assign their batch ID, consume the wait, record admission, enqueue `conversation.batch-ready.v1` and arrange the next wake. Rollback restores all of them. This is **not** Booking command admission. Revalidate again at the exclusive `READY → RUNNING` claim; start the 30 s runtime budget there, not at grouping or in a busy retry. Keep recovery of a previously claimed run distinct from first claim. Do not mutate membership or charge twice on replay.

Only after claim attempt seen/typing and generate outside the transaction. Recheck restriction before presence. Presence failure does not waive the delay. At preparation persist the earliest send as preparation time plus `max(0, clamp(60 ms × character count, 3 s, 12 s) − elapsed generation time)`. Do not hold the runtime lease, a transaction or a sleeping worker during the wait.

## B/C — final submission boundary

`conversation.reply-dispatch.v1` reloads the dispatch and generation. Immediately before claiming, check current lifecycle, restriction, recipient class/cap, authorization, control revision, suspension, inbound freshness, purpose and business validity under the same ordered guards. A newer inbound supersedes an ordinary unsent draft: coalesce the new input into a priority wait with prior context, never replay prior admitted commands or edit the old batch. For an offer or confirmation, require fresh affirmative validity even without a newer message. Suppress expired or invalid content; never extend a HOLD, challenge or offer. Recheck after **every** delay.

For automatic sends take the later of the dispatch minimum and the connection's actual reserved spacing. If early, leave `PENDING_SEND`, persist a **new** job generation and enqueue for the new instant atomically. Reusing the active generation collides with `job_i6` ([ADR-0005](decisions/ADR-0005-adopt-pg-boss-for-durable-jobs.md)). A temporary restriction stops claims; resume only still-authorized, valid pending work. Handoff and permanent suppression remain terminal.

Reserve exactly once by dispatch/attempt **in the transaction that claims `SUBMITTING`**. Sample and persist the gap according to the contact just served. Manual CRM skips the wait, typing and automatic spacing checks, but not restriction, cap or authorization; reserve immediately and push out subsequent automatic sends. Account for confirmed new native replies at their real provider instant, deduplicating echoes of API submissions and native replays. Late events must not move the spacing boundary backward. Native activity cannot be prevented by the API.

Submit outside the transaction. Record acceptance and known-contact evidence, or definitive rejection, or retain conservative spacing and first-contact usage through the applicable windows on `UNKNOWN`. No immediate release on uncertainty, no automatic resend. Resolve via `conversation.status-recovery.v1`; contradictory or unresolved evidence requires attention.

**C:** At the first otherwise eligible automatic send, compare against at most the last 20 accepted automatic replies on that connection in the preceding hour. Normalize case, punctuation and whitespace; use word-set intersection divided by union, ignoring empty sets. At ≥85% against any one, add one sampled 30–60 s to the otherwise eligible instant. Persist the check and delay once per dispatch under serialization, including zero; subsequent jobs only revalidate. No rewrite or rejection for similarity. Supply a known display name to the greeting as untrusted presentation data, never identity proof.

## Recovery and visibility

Extend `MessagingWorkerService` startup and 60 s reconciliation: repair overdue or missing wakes, eligible ungrouped input without a wait, admissions not yet running, orphan `READY` batches and due unsent dispatches. Reuse durable identities and recheck before repair; a busy conversation's existing 2 s retry is not the pacing mechanism. Keep the 120 s stale `RUNNING` recovery and 30 s stale `SUBMITTING → UNKNOWN` boundary. Scheduler fetch order is not customer order. The pilot has one API instance; enforce correctness in storage even there.

Coordinate [Messaging OpenAPI](messaging-api.openapi.yaml), `packages/shared/src/contracts/messaging.ts`, strict web readers including `whatsapp-settings.ts`, `whatsapp-contract.mjs`, fixtures and inbox consumers. Add `PROVIDER_RESTRICTED` to the nullable error union, not a new lifecycle; expose optional end instant, relink requirement, cap/warning and recovery notice. Settings shows the alert, informational end and conditional QR action. Optional inbox `pacing` contains `waitingSince`, elapsed whole minutes and `requiresAttention` computed at read time. Refresh with the inbox; show “En espera de Doxa · N min”, promote “Requiere atención” after 15 min and retain “Responder yo”. No timer job or automatic handoff.

Measure aggregate queue depth/age, delays by cause, admissions, denied claims, recovered jobs, unknown attempts, restriction transitions, poll failures and time since successful observation. Use opaque correlation references in restricted diagnostics; no contact identifiers, numbers, names, bodies, word sets, provider payloads, credentials or high-cardinality metric labels.

## Deployment profile

Optional global environment overrides, each prefixed `WAHA_PACING_`; defaults live in code. Validate positive finite integers, ordered ranges and a percentage no greater than 100 at startup. Never require new production template keys: [`deploy.sh`](../../infra/production/bin/deploy.sh) checks template completeness. No CRM or per-connection overrides.

| Suffixes (in order) | Defaults |
|---|---|
| `BURST`, `BURST_WINDOW_SECONDS`, `KNOWN_PER_NEW` | 3, 60, 3 |
| `SLOW_START_SECONDS`, `SLOW_START_BURST` | 60, 1 |
| `NEW_GAP_MIN_SECONDS`, `NEW_GAP_MAX_SECONDS`, `KNOWN_GAP_MIN_SECONDS`, `KNOWN_GAP_MAX_SECONDS` | 20, 40, 3, 8 |
| `NEW_LIMIT`, `NEW_WINDOW_MINUTES`, `ATTENTION_MINUTES` | 20, 60, 15 |
| `TYPING_MS_PER_CHAR`, `TYPING_MIN_MS`, `TYPING_MAX_MS` | 60, 3000, 12000 |
| `SIMILARITY_COUNT`, `SIMILARITY_WINDOW_MINUTES`, `SIMILARITY_PERCENT`, `EXTRA_MIN_SECONDS`, `EXTRA_MAX_SECONDS` | 20, 60, 85, 30, 60 |

## Validation, rollout and open risks

- **A:** Replay sanitized session, QR, missing-field, logout, cap and 463/475 fixtures through both observation paths. Race stale reads against webhooks. Verify audit dedupe, blocked manual sends, unchanged uncertainty and strict old/new reader compatibility. Qualify explicit end, cap release and new-pairing evidence on the pinned WAHA deployment; without proof stay blocked.
- **B:** Use deterministic clocks and random bounds for windows, FIFO, interleaving, takeover, native dedupe, timing and expired content. With real PostgreSQL and the durable scheduler race two wakes, manual vs automatic claims, rollback, self-rescheduling, lost jobs and restart at each claim boundary. Verify cross-tenant isolation, no lost receipt protection, no double debit or resend, no delays without a policy and CRM refresh past 15 minutes.
- **C:** Exercise threshold boundaries, empty history, simultaneous drafts, restart after sampling and expiry during the extra delay. Confirm greeting fallback and no body in telemetry.
- **Release:** Apply additive schema/grants and backfill, deploy tolerant consumers before emitting new fields/errors, then A, B and C in order. Register handlers before producers. Drain legacy jobs under their original identities; do not run old writers that can erase restrictions. On rollback stop new admissions, preserve queue and uncertainty records and keep restriction-aware guards; never downgrade to an unrestricted sender. An API from before 0030 also fails on a restricted row: see the [delivery A rollback notes](../exec-plans/completed/msg-waha-a-restriction-detection.md#release-and-rollback). An API from before 0031 ignores the queue and would answer every waiting conversation at once: drain or hold the waits first, see the [delivery B rollback notes](../exec-plans/active/msg-waha-b-reply-pacing.md#release-and-rollback).
- **Urgency (owner, 2026-12-21):** every conversation with an active HOLD or a pending confirmation counts as urgent, since holds last at most 10 minutes; no arbitrary TTL extension.
- **Open:** Qualify WAHA typing auto-expiry and whether bounded renewal is needed. Observe queue latency and polling load in the pilot. Provider evidence may be delayed; no pacing profile guarantees protection from restriction.
