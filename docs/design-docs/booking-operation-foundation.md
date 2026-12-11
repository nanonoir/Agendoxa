# Conversational booking operation foundation

[RES-05 #95](https://github.com/nanonoir/Agendoxa/issues/95), [RES-04a #93](https://github.com/nanonoir/Agendoxa/issues/93) and [NOT-01 #117](https://github.com/nanonoir/Agendoxa/issues/117) share the scoped result and notice contracts. [ADR-0003](decisions/ADR-0003-whatsapp-connections-and-handoff.md) defines the separation between conversational admission and the booking effect.

## Admission and recovery

The [AdmissionPort](../../apps/api/src/workflows/contracts/admission-port.ts) is the Messaging adapter boundary. Messaging owns admission, confirmation and late-acceptance evidence linked to source messages, and serialization with a human takeover. Both methods validate the tenant, connection, conversation, requester and logical operation under the caller's scope.

- `admitInScope` creates a new admission or recognizes an existing one. For a new admission, it revalidates the MSG-07 controls and proof under the conversation lock. Use `ai_disabled`, `connection_paused`, `connection_retired`, `unauthorized_connection`, `takeover_active` and `control_superseded` for control refusals. Suspension based only on ambiguous authorship affects automatic communication. It permits commercial admission when the other controls allow it.
- `findAdmissionInScope` reads an existing admission and returns its `admissionId`, `none` or `operation_id_conflict`. It cannot write an admission or refresh authorization. A previously admitted operation can recover during takeover or after its control revision changes under ADR-0003, with the original binding and authorization and without resending a suppressed reply. A new command still requires admission. A reused ID with different identity or fingerprint yields `operation_id_conflict` through either entry point.

The initiating coordinator takes locks in this order.

1. Tenant guard.
2. Messaging conversation through `AdmissionPort.admitInScope`.
3. Booking operation result for the requester, command and `operationId`.
4. Booking and occupancy.

Pass the original operation identity and Messaging's `admissionId` to the [booking operation store](../../apps/api/src/modules/bookings/contracts/booking-operation-store.ts). Reserve and record the customer-safe result on the same transaction as the effect.

AGT-02's [OperationRecoveryPort](../../apps/api/src/modules/agent/tools/ports.ts) passes an ID to `lookup` and adds the fingerprint in `reconcile`. The adapter first reads the existing admission. For lookup, the scoped booking key (tenant, requester, command and operation ID) plus the stored `admissionId` suffices because Messaging bound that ID to the original fingerprint. Bookings returns the stored fingerprint on `recorded` or `uncertain` and the [executor](../../apps/api/src/modules/agent/tools/customer-tool-executor.ts) compares it with the current one before using the result. Reconciliation supplies the fingerprint to both checks. A mismatch discloses no booking result. Because AGT-02's lookup union has no conflict variant, the adapter must fail closed if it cannot represent a mismatch with the existing fingerprint check. Returning `none` for a known conflict could authorize a fresh attempt.

The unique tenant and operation ID index covers recorded results and expired markers. The requester and command remain part of the lookup and authorization identity. A different requester or command cannot reuse the ID. Marker compaction clears the admission ID, fingerprint and result while retaining the key. Existing rows without Messaging admission remain available only to their existing path. AGT-02 derives IDs by tenant, conversation, batch and tool step. A HOLD and the subsequent confirmation are different intentions, and the [HOLD contract tests](../../apps/api/test/conversational-hold-contract.spec.ts) use separate IDs for them.

## Recoverable CRM notices

Use the [bookings-owned pending notice contract](../../apps/api/src/modules/bookings/contracts/pending-booking-notices.ts) from NOT-01. The fact is structurally compatible with `InternalOperationNotice` 1.0. Bookings owns the fact and has no dependency on Notifications.

A successful automatic confirmation, cancellation or reschedule supplies the booking ID and confirmation instant when recording the operation result. The store derives `CREATE`, `CANCEL` or `RESCHEDULE` from the command. The notice identity is tenant plus the successful operation's ID. The tenant-wide unique index preserves that identity after acknowledgement and compaction. HOLD acquisition and refused commands produce no fact.

With a tenant scope, `listPending` returns facts by ascending `confirmedAt` and `operationId`. The default page size is 100 and larger pages cap at 500. The caller projects with NOT-01's deduplication by tenant and operation ID, then calls `markProjected` on the tenant scope once that projection is durable. An acknowledgement may be retried. A failed projection leaves the fact visible in a subsequent poll.

Both replay lookup and bounded retention cleanup preserve pending facts and their results beyond the normal deadline. Once acknowledged, normal expiry can compact the result. The acknowledgement clears the pending fact, so expired markers retain only the scoped key and expiry state.

The real Messaging adapter and the RES-05, RES-04a and NOT-01 call-site wiring follow in their respective deliveries.

## Migration order

Drizzle generated `0017_booking-operation-foundation` from `0016_crm-booking-permissions` after [#248](https://github.com/nanonoir/Agendoxa/pull/248) merged. The versioned chain is exercised by the foundation and HOLD integration suites.
