# RES-05 — Internal conversational HOLD contract

[RES-05 #95](https://github.com/nanonoir/Agendoxa/issues/95) publishes the in-process [workflow contract](../../apps/api/src/workflows/contracts/conversational-hold.ts) for [AGT-02](../../apps/api/src/modules/agent/tools/ports.ts) and [AGT-03a #120](https://github.com/nanonoir/Agendoxa/issues/120). The contract cut supplies TypeScript contracts and deterministic test examples. PR 2 implements guarded booking and queue writes for acquisition. The lifecycle worker consumes the durable expiry job. The agent composition wires both mutations and the recovery port to the scoped owners. CON-02 §7.5 keeps the HOLD lifecycle internal. [CON-02](api-contracts.md#75-bookings-free-slots-agenda-and-lifecycle-commands) · [CON-03](integration-contracts.md#6-typed-tools-available-to-the-agent)

## Adapter boundary

| AGT-02 port | Workflow call and result |
| --- | --- |
| `BookingMutationsPort.createHold` | Forward authorized context, slot selection, optional attendee name, admission identity and abort signal. Return the acquired booking, backend terms, immutable deadline, confirmation reference and `payment.kind = NOT_REQUIRED`. This result is assignable to `AcquiredHold`. |
| `BookingMutationsPort.confirmHoldWithoutDeposit` | Forward authorized context, `{ bookingId, confirmationId }`, admission identity and abort signal. Return `{ bookingId, status: 'CONFIRMED' }` after commit, or the existing typed refusal. The input and output match AGT-02. |
| `OperationRecoveryPort.lookup` and `reconcile` | Route these two command names to the workflow. Forward the trusted operation context, command, ID and signal, plus the fingerprint for reconciliation. Use Messaging's read-only admission lookup before reading the scoped booking result. The result carries its stored fingerprint back to AGT-02 for comparison. Route other command names to their owners when those integrations are available. |

Authority travels separately from the tool arguments. The context carries the authenticated tenant, connection, conversation, requester, source message IDs, internal batch ID, control revision, correlation ID and authorized resource scope for commands. The workflow revalidates the applicable owner state. A scope or proof copied from a tool argument cannot authorize a mutation. The admission identity carries the backend-issued `operationId` and `inputFingerprint` as provided by AGT-02. A confirmation receives a separate operation ID from acquisition. [Shared operation foundation](booking-operation-foundation.md)

On a new acquisition, the booking and its active claim occupy the selected slot for the no-deposit flow. End time and terms come from the booking participants. The deadline is acquisition time plus ten minutes. The rotation cursor advances only for a committed automatic rotation claim. The booking stores the agreed price and service-charge creation follows the deferred payments flow. Map `FULL_PREPAYMENT` and a deposit-required selection to `rule_violation / deposit_required`. Return `rule_violation / requester_not_eligible` for a blocked requester and preserve the RES-02 slot-policy reasons and `conflict / slot_unavailable`.

## Confirmation matrix

Acquire the tenant guard, let Messaging lock the conversation and verify or recover admission, then reserve the operation result and lock the booking and claim. Sample server time after the booking and claim locks. Messaging consumes the authentic customer reply bound to the requester, conversation, booking and action on this transaction. The workflow checks the accepted terms against the locked HOLD. A replay with an admission but no conclusive result requires reconciliation.

| Condition for a new confirmation | Result and effects |
| --- | --- |
| Unknown, foreign or out-of-scope booking | `not_found`. |
| Status changed, deadline reached (`now >= holdExpiresAt`), or appointment started (`now >= startAt`) | `conflict / state_changed`. Any still-active HOLD follows its original expiry schedule. The processing margin affects release only. |
| Active HOLD with proof missing or bound to another action | `conflict / proof_required` or `conflict / confirmation_invalid` as reported by Messaging. |
| Proof that expired, was consumed by another operation, was superseded or has stale terms | `conflict / confirmation_stale`. |
| Applicable deposit policy now requires payment, or restriction requires full prepayment | `rule_violation / deposit_required`. Leave the original claim, deadline and expiry job intact. |
| Requester is blocked under the current restriction | `rule_violation / requester_not_eligible`. |
| Valid current proof, eligible requester, active claim and no deposit due | Transition to `CONFIRMED`, retain the claim, and commit proof binding, history, result and the NOT-01 fact together. |
| New command during confirmed takeover | `conflict / takeover_active` at admission. An already admitted command can finish or recover under its original identity. |

Refusals create no confirmation history or notice fact. Confirmation and expiry serialize under the same tenant/booking lock order. An eligible HOLD releases after the fixed due time, even if the appointment has already started. The due time is the deadline plus the deployment-configured processing margin, default 15 seconds (BOOKING_HOLD_EXPIRY_MARGIN_SECONDS).

## Operation recovery matrix

Use tenant, requester, command and stable `operationId` as the logical key. The ID is unique within a tenant for the lifetime of the key, including after result expiry. Serialize same-key mutations and commit the effect and scoped result together. A conclusive business refusal may be stored without changing a booking. The lookup is authorized and returns only customer-safe results. A current booking condition can be read separately before presenting a recovered HOLD. Lookup can resolve the stored binding using the `admissionId` without an incoming fingerprint. Reconciliation supplies and checks the fingerprint, and the AGT-02 executor compares the fingerprint returned by lookup before replay.

| Evidence on retry | Contract outcome |
| --- | --- |
| Fresh admission is provable | `lookup` returns `none`. Admission and current-state checks still apply. |
| Recorded outcome with matching fingerprint | `lookup` returns `recorded` with the original outcome. Replay produces zero new claims, history, cursor writes, jobs or confirmation facts. |
| Existing identity with another fingerprint | Refuse `conflict / operation_id_conflict` without executing. |
| Commit is uncertain with matching fingerprint | `lookup` returns `uncertain`. `reconcile` may return `resolved` with the original result when supported by authoritative evidence, including during takeover. |
| Outcome remains unknown, or retention has elapsed | Return `unresolved` or `retention_expired` as applicable. The executor reports `conflict / reconciliation_required`. A missing row or checkpoint alone cannot establish rollback. |

Messaging owns admission, proof and confirmation artifacts (INT-Q-03). Bookings stores the result and effect atomically, retains the safe payload for a configurable 30 days by default and preserves an expired identity marker to prevent re-execution (API-Q-06). See the [ExecPlan](../exec-plans/active/res-05-conversational-hold.md) for the wiring and validation. The [boundary tests](../../apps/api/test/conversational-hold-contract.spec.ts) exercise the real AGT-02 executor with scripted authority and workflow results. They show how the cases map across the boundary. PR 2 verifies acquisition and transactional enqueue on PostgreSQL. PR 3 adds confirmation, expiry and recovery against the Messaging admission and booking result stores. The agent cut supplies the trusted batch ID and can recover a checkpointed operation after its original proof was consumed. That recovery path cannot admit a new mutation.

## NOT-01 confirmation fact

`HoldConfirmationFact` is a committed `CREATE` fact with `version: '1.0'`, `tenantId`, the confirmation command's `operationId`, `bookingId` and `confirmedAt`. Its shape matches [NOT-01 #208](https://github.com/nanonoir/Agendoxa/pull/208). Acquisition, expiry, refused commands and manual creation yield zero such facts. After commit, NOT-01 can deduplicate and recover the internal CRM notice by tenant and operation ID. Suppression, provider outage or projection failure leaves the confirmation committed. [CON-03 §4.4](integration-contracts.md#44-internal-crm-operation-notices)
