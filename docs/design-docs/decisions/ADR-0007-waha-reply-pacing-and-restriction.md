# ADR-0007 — Isolate reply pacing and restriction detection behind a provider-neutral boundary

- **Status:** Accepted
- **Date:** 2026-12-21
- **Level:** 3 (global)
- **Agreement:** The team approved the direction unanimously in a poll on Saturday 2026-12-19 (record communicated by the product owner on 2026-12-21; [DOC-03 §6](../governance.md#6-acuerdos-y-desacuerdos)). Product-owner decisions on the detailed rules were agreed on 2026-12-21. Tracking: [#354](https://github.com/nanonoir/Agendoxa/issues/354), [#355](https://github.com/nanonoir/Agendoxa/issues/355), [#356](https://github.com/nanonoir/Agendoxa/issues/356).
- **References:** [ADR-0002](ADR-0002-whatsapp-provider-strategy.md), [ADR-0003](ADR-0003-whatsapp-connections-and-handoff.md), [ADR-0005](ADR-0005-adopt-pg-boss-for-durable-jobs.md), [CON-03](../integration-contracts.md), [technical design](../msg-waha-reply-pacing.md).

## Context

An explicit WhatsApp connection serves several conversations. WAHA can report temporary limits independently of session connectivity or the outcome of a particular submission. The CRM and Doxa share the number; confirmed phone replies also change its history.

## Problem

Transport-only throttling would leave generated replies aging behind other conversations, conceal waits from personnel and lose ordering across restarts. Conversely, making WAHA behavior a mandatory application rule would impose its limits on unrelated providers. A healthy session alone cannot authorize lifting a restriction.

## Decision

Messaging owns an optional, provider-neutral send-policy port. Bind a WAHA policy for WAHA connections; keep provider observations, payload recognition and error mapping in adapters. A provider without a policy (for example a future official Cloud API integration) proceeds immediately after ordinary grouping and authorization, without these artificial delays. Missing required WAHA configuration is not a policy opt-out.

Messaging durably orders eligible conversations **before generation**, then reserves actual submission separately under current controls. The workflow obtains urgency and validity from the business owner. A provider-neutral connection error, `PROVIDER_RESTRICTED`, blocks automated and manual sends independently of delivery evidence. Only positive recovery evidence clears it. Provider restrictions do not authorize rerouting or resending.

## Alternatives

- **Sleep inside transport:** cannot arbitrate generation, recover a wait or reflect takeover before transport is called.
- **Gate only after generation:** consumes runtime and may create time-sensitive offers long before presentation.
- **Store only `next_allowed_at`:** cannot reconstruct rolling first contacts, fair ordering, uncertain reservations or concurrent starts.
- **Per-connection settings:** add configuration, authorization and support costs without a current need for distinct policies. Use one deployment-wide profile with isolated state per connection.

## Consequences

Additional durable state, reconciliation and coordinated CRM readers are necessary. A conservative block may require personnel attention if provider evidence is incomplete. Pacing can increase latency and cannot extend a business deadline, guarantee delivery, guarantee protection from account restrictions or replace provider compliance. Acceptance does not qualify WAHA or assert deployment.
