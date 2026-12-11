# ADR-0003 — Isolate WhatsApp connections and separate handoff from business execution

- **Status:** Accepted
- **Date:** 2026-12-07
- **Level:** 3 (global)
- **Agreement:** Accepted on 2026-12-08 under [DOC-03 §6](../governance.md#6-acuerdos-y-desacuerdos), with two of four favorable votes: [Agustín (@AgustindelosReyes), 2026-12-07](https://github.com/nanonoir/Agendoxa/pull/135#pullrequestreview-6228036567) and [Nahuel (@nanonoir, author), 2026-12-08](https://github.com/nanonoir/Agendoxa/pull/135#issuecomment-7533987649). Both also voted to apply DOC-03 to ADR-0002 and ADR-0003.
- **References:** [MSG-01 #110](https://github.com/nanonoir/Agendoxa/issues/110), [UC-03](../../product-specs/uc-03/business-rules.md), [ERD](../erd.md), [CON-03](../integration-contracts.md), [ADR-0002](./ADR-0002-whatsapp-provider-strategy.md).

## Context

The earlier design assumed one active or paused connection per tenant and a fixed 60-minute AI return. Businesses need distinct numbers for different resources and staff must be able to take over a thread without causing an uncertain or duplicate booking change.

## Problem

Tenant, conversation, identity, permissions and provider session are different boundaries. Conflating them can route a reply from the wrong number, expose another resource or tenant, or allow AI to send after human takeover. Treating takeover as a cancellation of business execution also confuses an interrupted reply with a committed booking operation.

## Decision

- Allow multiple connections per tenant, general or resource-restricted. Each number and each provider instance must be globally unique across active and paused assignments, including across tenants. Resolve tenant from the authenticated connection assignment; reject ambiguous assignments and stale events from retired bindings rather than reassigning by number. Distinguish technical disconnection, administrative pause and retirement. A pause retains ingress and history when events arrive, but blocks outbound via that connection from Agendoxa; it does not block internal CRM notices. Retirement preserves history and frees the assignment.
- Key a thread by connection and validated external sender. Link customer identity across connections inside a tenant only with verifiable evidence under T-2 (verified phone, never name); missing verification does not imply a merge. A reply always uses the original connection. Enforce its resource scope on all WhatsApp booking operations, including both ends of a reschedule. CRM booking authority is independent RBAC. The landing lists only enabled, public, operational numbers and excludes paused, retired and non-operational connections. Resource views include general and covering connections, and general views label restricted entries without selecting for the visitor.
- Share one LangGraph implementation, with isolated history, context and checkpoints per tenant/conversation and at most one current execution per conversation. Resolve authorization in the backend. Messaging owns human intervention and outbound authorization; tenant AI, connection AI, conversation intervention and channel availability are independent checks.
- Confirmed human activity triggers handoff even if preventive ambiguity suspension is disabled. For timed handoff, persist the deadline and update it on each new confirmed human reply using the current per-connection preset (15, 30 or 60 minutes; default 30). Changing the preset takes effect on the next new confirmed human reply, not on an existing deadline. A duplicate does not extend the deadline, and a late event does not overwrite a manual handback. An indefinite CRM takeover has no deadline, is not refreshed or converted to timed handoff by a reply, and ends only by manual handback.
- Initially, ambiguous authorship blocks only automated WhatsApp communication, separately from confirmed handoff; it does not start or extend the human timer. Authorized review or handback may clear this block. Disabling the preventive policy requires an explicit decision after MSG-03 evaluation, with no preset threshold or automatic deactivation. Continue recording ambiguities. Clearing ambiguity does not lift confirmed handoff, restart or authorize execution, revive suppressed replies, or bypass any other control.
- During handoff, keep received messages as context without starting executions from them, then or after handback. Do not admit new mutations from a live graph. An already admitted business command may finish or recover under the same identity, authorization and consistency guarantees. Permanently suppress replies not yet submitted to the provider; handback never revives them. Track already submitted replies separately; they cannot be recalled by an internal state change.
- A successful manual CRM booking action shows visual confirmation only. Each successful automatic booking confirmation, cancellation or reschedule produces one internal CRM notice from the committed result, even if the WhatsApp reply is suppressed. The creation notice comes from successful confirmation, never HOLD acquisition. The notice is recoverable without a phone number, a WhatsApp connection or WAHA. A failed booking operation produces no notice, and failure to publish a notice never reverses a booking.

## Alternatives

- **Keep one number per tenant:** simpler routing but cannot represent resource-specific channels.
- **Advisory channel scope or apply channel scope to all CRM booking actions:** advisory scope leaks cross-resource authority; applying it to CRM transactions improperly reduces staff RBAC.
- **Cancel the graph and its effects on takeover:** couples booking correctness to conversation timing and cannot undo committed operations. Unrestricted continuation would let a live graph admit new mutations while personnel are handling the thread. Separate the admission and dispatch boundaries instead.

## Consequences

Messaging and Reservations must separately serialize and validate their relevant boundaries. Replays must preserve command identity without repeating effects or reviving suppressed replies. An ambiguously classified event can unnecessarily suspend communication; measure before adjusting the preventive policy. CRM tracking and internal notices must be authorized and recoverable independently of provider state, not compensation for a failed response.

## Validation and transition

Before dependent migrations or changes are integrated, obtain the team vote and reconcile DM-13, tenancy, UC, OpenAPI and the integration contract. MSG-04/05/07 must cover two tenants, restricted connections, late or replayed events, concurrent command admission/takeover/send, recovery and uncertainty. NOT-01 verifies one recoverable internal notice per successful automatic creation, cancellation or reschedule; the notice cannot change the reservation. The exact admission/dispatch protocol and persistence are not part of this ADR.
