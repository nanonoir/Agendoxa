# Conversational booking operation foundation

[RES-05 #95](https://github.com/nanonoir/Agendoxa/issues/95), [RES-04a #93](https://github.com/nanonoir/Agendoxa/issues/93) and [NOT-01 #117](https://github.com/nanonoir/Agendoxa/issues/117) share the scoped result and notice contracts. [ADR-0003](decisions/ADR-0003-whatsapp-connections-and-handoff.md) defines the separation between conversational admission and the booking effect.

## Admission and recovery

The [AdmissionPort](../../apps/api/src/workflows/contracts/admission-port.ts) is the proposed adapter boundary for confirmation with @nanonoir. Messaging owns admission, the confirmation and late-acceptance evidence linked to source messages, and serialization with a human takeover. Under the caller's opaque scope, the adapter checks tenant, connection, conversation, requester, operation identity and fingerprint. A new admission also checks the current control revision and applicable confirmation and late-acceptance evidence. During takeover, a matching existing admission can return `already_admitted` with the original `admissionId`. A new command is refused. The port does not commit independently.

The initiating coordinator takes locks in this order.

1. Tenant guard.
2. Messaging conversation through `AdmissionPort.admitInScope`.
3. Booking operation result for the requester, command and `operationId`.
4. Booking and occupancy.

Pass the original operation identity and Messaging's `admissionId` to the [bookings operation store](../../apps/api/src/modules/bookings/contracts/booking-operation-store.ts). Reserve and record the customer-safe result on the same transaction as the effect. Recovery requires the scoped operation identity, fingerprint and admission ID to match. A mismatch returns `operation_id_conflict` and exposes no recorded outcome. Existing rows without an admission remain available to the existing path only. Expired markers keep the operation key and clear the admission ID, fingerprint and result. They still block re-execution.

## Recoverable CRM notices

Use the [bookings-owned pending notice contract](../../apps/api/src/modules/bookings/contracts/pending-booking-notices.ts) from NOT-01. The fact is structurally compatible with `InternalOperationNotice` 1.0. Bookings owns the fact and has no dependency on Notifications.

A successful automatic confirmation, cancellation or reschedule supplies the booking ID and confirmation instant when recording the operation result. The store derives `CREATE`, `CANCEL` or `RESCHEDULE` from the command. The notice identity is tenant plus the successful operation's ID. The Messaging adapter must prevent reusing an operation ID for a different logical operation in the tenant, including after acknowledgement. Bookings rejects duplicate pending facts for the same tenant and ID. HOLD acquisition and refused commands produce no fact.

With a tenant scope, `listPending` returns facts by ascending `confirmedAt` and `operationId`. The default page size is 100 and larger pages cap at 500. The caller projects with NOT-01's deduplication by tenant and operation ID, then calls `markProjected` on the tenant scope once that projection is durable. An acknowledgement may be retried. A failed projection leaves the fact visible in a subsequent poll.

Both replay lookup and bounded retention cleanup preserve pending facts and their results beyond the normal deadline. Once acknowledged, normal expiry can compact the result. The acknowledgement clears the pending fact, so expired markers retain only the scoped key and expiry state.

The real Messaging adapter and the RES-05, RES-04a and NOT-01 call-site wiring follow in their respective deliveries.

## Migration order

Generate migration 0017 after [#248](https://github.com/nanonoir/Agendoxa/pull/248) merges and 0016 is visible in the `develop` journal. The draft stays out of integration until the migration and its snapshot are available and the PostgreSQL suites pass against the versioned chain.
