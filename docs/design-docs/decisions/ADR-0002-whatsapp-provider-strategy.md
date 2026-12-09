# ADR-0002 — Use WAHA behind a provider-neutral messaging boundary

- **Status:** Accepted
- **Date:** 2026-12-07
- **Level:** 3 (global)
- **Agreement:** Accepted on 2026-12-08 under [DOC-03 §6](../governance.md#6-acuerdos-y-desacuerdos), with two of four favorable votes: [Agustín (@AgustindelosReyes), 2026-12-07](https://github.com/nanonoir/Agendoxa/pull/135#pullrequestreview-6228036567) and [Nahuel (@nanonoir, author), 2026-12-08](https://github.com/nanonoir/Agendoxa/pull/135#issuecomment-7533987649). Both also voted to apply DOC-03 to ADR-0002 and ADR-0003.
- **References:** [MSG-01 #110](https://github.com/nanonoir/Agendoxa/issues/110), [MSG-03 #112](https://github.com/nanonoir/Agendoxa/issues/112), [roadmap G-2 and T-1](../../references/roadmap.md), [CON-03](../integration-contracts.md), [ADR-0003](./ADR-0003-whatsapp-connections-and-handoff.md).

## Context

The MVP uses WhatsApp for conversational self-service. Current implementation has no provider adapter. Earlier designs named Evolution API/Baileys; the functional roadmap selects WAHA, but the change requires team agreement and runtime qualification.

## Problem

Consumers need a stable boundary before implementing messaging, reservations, or agent tools. A vendor-specific boundary would carry session identifiers, delivery semantics and security assumptions into the business core, making both outages and a future migration harder to contain.

## Decision

WAHA is the sole MVP provider. Run it as a separate service on a private network, with GOWS as the first engine subject to qualification. The WAHA adapter authenticates inbound webhooks against the raw request body before using event data, normalizes verified input, and translates outbound operations and delivery evidence. Messaging owns routing and delivery policy; a verified event is not itself a tenant or permission grant.

Keep the internal port neutral: inbound identity with optional phone, correlated send and status evidence, and capabilities declared by the adapter. Keep raw payloads, credentials, provider session mechanics and provider-specific identifiers out of LangGraph and the booking domain. Never switch provider, engine or number automatically. CRM and Reservations remain operational on provider failure.

Distinguish provider acceptance (not delivery), definitive failure supported by correlated evidence, and an uncertain outcome. Reconcile uncertain outcomes without blindly resending. The port does not assume event order, history replay or coverage, equivalence between sender identifiers, or idempotent provider resends. A confirmed echo of the integration's own send is not human activity; outgoing direction alone does not establish authorship.

WhatsApp replies are conversational, not transactional notices. The MVP sends no independent WhatsApp notifications. Internal CRM notices follow [ADR-0003](./ADR-0003-whatsapp-connections-and-handoff.md), not the provider's transport outcomes. Meta's official API and Coexistence are possible later additions, not MVP features or an implicit fallback. YCloud is not required. Do not prebuild their onboarding, template or conversation-window models.

## Alternatives

- **Keep Evolution API/Baileys:** avoids changing the old proposal but conflicts with the functional roadmap and still requires dedicated qualification.
- **WAHA with a different engine:** a candidate if GOWS fails required cases, not interchangeable without evidence. Document the alternative and requalify before adoption.
- **Official API first:** removes dependence on an unofficial client but introduces different onboarding and sending constraints before the MVP. Preserve the option without making it a delivery dependency.

## Consequences

The system has one adapter and one operational dependency now. WAHA is not an official WhatsApp client: disconnection, changes in behavior and account restriction remain risks. For later provider changes, qualify a new adapter against the same contract. Do not assume session credentials, external IDs or histories transfer; use a new connection assignment when changing provider and preserve prior thread history. Follow the identity rules of ADR-0003.

## Validation and transition

MSG-03 pins version, image digest and engine, then verifies signed ingress, session recovery, identity without phone, send/ack correlation, duplicates, ambiguous origin and uncertain outcomes using OnflowLabs and explicitly authorized test numbers only. **Reliable identification of human WhatsApp replies is mandatory before commercial pilot use**; manual CRM takeover and preventive ambiguity handling do not substitute for it. Measure ambiguity and its operational impact before deciding whether to disable preventive suspension, without a preset threshold or automatic deactivation. Do not claim a qualified engine or a ban-free setup based on documentation alone.

## Relations

Replaces Evolution-specific active design direction on acceptance, not the historical record or deferred product rules. [ADR-0003](./ADR-0003-whatsapp-connections-and-handoff.md) owns connection scope and automated communication controls.
