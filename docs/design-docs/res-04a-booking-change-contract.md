# RES-04a — Conversational booking change contract

The [workflow facade](../../apps/api/src/workflows/contracts/conversational-booking-changes.ts) is the [AGT-02 I10](../exec-plans/active/agt-02-authorized-agent-tools.md) boundary for [AGT-03b #121](https://github.com/nanonoir/Agendoxa/issues/121). The [boundary tests](../../apps/api/test/conversational-booking-changes-contract.spec.ts) run the current agent executor with deterministic workflow doubles and [AGT-03b fixtures](../../apps/api/test/fixtures/conversational-booking-changes.fixtures.ts). [CON-03](integration-contracts.md#6-typed-tools-available-to-the-agent)

| Existing AGT-02 port | Mapping |
| --- | --- |
| `prepareCustomerAction` | Forward `CANCEL` or `RESCHEDULE` and the trusted context. Return the prepared summary, `confirmationId` and, for late changes, `lateConsequence.notice` and `lateConsequence.acceptanceId`. Preparation writes no booking, claim or assignment cursor. Route `CONFIRM_HOLD` to RES-05. |
| `cancelOwnBooking` | Forward trusted authority, the admission identity, `bookingId`, `confirmationId` and optional `lateAcceptanceId`. Return `bookingId`, `CANCELLED` and customer-safe `financialHandling`. A live HOLD withdrawal uses the same safe cancellation result. |
| `rescheduleOwnBooking` | Forward the same authority and confirmation references plus the slot. Return the confirmed customer projection, terms and `supplementalDeposit: null` in this slice. A refused move leaves the original claim intact. An exact same-slot and same-service request returns the current booking without a new event. |
| `OperationRecoveryPort` | Route cancel and reschedule names to this facade. Forward trusted context, command, stable `operationId`, and the fingerprint for reconciliation. Pass the result variants through. Route HOLD commands to RES-05. |

AGT-02 passes authenticated tenant, requester, connection, conversation, message IDs, control revision and scope outside the tool input. Revalidate origin and destination scope, including the selected resource for `ANY`. Return safe `not_found` for an unknown, foreign or out-of-scope booking. State changes return `state_changed`, an occupied destination returns `slot_unavailable`, an uncovered deposit requirement returns `deposit_required`, and exceeding the limit returns `reschedule_limit_reached`. Require valid proof even inside the ordinary notice period. A late customer change requires an explicit matching `lateAcceptanceId` through the conversational facade. Missing acceptance returns `late_change_requires_acceptance`. Expired, mismatched or changed terms require fresh preparation. [CON-02 §7.5](api-contracts.md#75-bookings-free-slots-agenda-and-lifecycle-commands)

The backend supplies the stable admitted `operationId` and normalized input fingerprint. A committed replay returns the same outcome. An uncertain commit is reconciled before retry, including after takeover. A different fingerprint returns `operation_id_conflict`. Unresolved evidence or expired retention returns `reconciliation_required`. Confirmation recording, admission and physical result persistence depend on the shared [#95 decisions](https://github.com/nanonoir/Agendoxa/issues/95#issuecomment-7584382395).

### Cancellation result reservation (#95 Q4)

The cancel workflow uses the result-store admission method to atomically read or reserve the key `(tenantId, requesterId, command, operationId)` with its input fingerprint inside the booking transaction. An absent key acquires an exclusive pending reservation for that transaction. A concurrent attempt waits for settlement, then returns the committed outcome and notice for the same fingerprint or `operation_id_conflict` for a different fingerprint. If the owning transaction rolls back, the reservation and staged result disappear and a retry can obtain the key. If the outcome is uncertain or retention has elapsed, stop admission for reconciliation.

Only the reservation owner may finalize the pending row. Commit the result and notice fact together with the booking, claim and event. A read-only lookup after `state_changed` returns any already committed outcome for the same fingerprint, including its notice, without writing the rejection over it. A lookup never acquires a reservation. The binding and physical store remain open in #95.

### Reschedule execution

The reschedule workflow uses the same reservation, committed replay and rollback rules as cancellation. Its confirmation check binds the source claim and the concrete destination, including the resource selected by `ANY`, the interval and terms. Provider replies and notice projection happen outside the transaction. The no-payment slice returns `supplementalDeposit: null`. A destination that requires a deposit returns `deposit_required`. The exact same source slot and service return the current booking without a history event or RESCHEDULE fact.

## Internal notices

An eligible committed automatic cancellation or reschedule exposes `BookingChangeNoticeFact` with `version: '1.0'`, `tenantId`, `operationId`, `bookingId`, `operation` and `confirmedAt`. The two operation values are `CANCEL` and `RESCHEDULE`. Adopt `InternalOperationNotice` when [NOT-01 #208](https://github.com/nanonoir/Agendoxa/pull/208) lands. Project after commit and recover by tenant and operation ID. Reply suppression, WAHA availability and projection failure do not affect the booking. Manual operations, failures and no-op moves yield zero eligible notice facts.

An explicit live HOLD withdrawal follows the existing `hold_abandoned` input, which NOT-01 excludes. It has no late acceptance or late-change count. Coordinate the handoff with @Nuriaa05. [CON-03 §4.4](integration-contracts.md#44-internal-crm-operation-notices)
