# MSG · WAHA similar-reply delay and personalized greeting (delivery C)

> **Status:** Active — planned, not started (2026-12-21). **Branch:** task branch from `origin/develop` after [B](../completed/msg-waha-b-reply-pacing.md) is integrated. **Issue:** [#356](https://github.com/nanonoir/Agendoxa/issues/356).
> **Order:** third of three deliveries ([A](../completed/msg-waha-a-restriction-detection.md) → B → C).

## Objective

Reduce identical automatic replies on the same number: add one extra wait before an automatic reply that is nearly identical to a recent one, and let Doxa greet by the contact's name when known.

Completion is observable when:

- An automatic reply whose normalized word set overlaps 85% or more with any of the last 20 accepted automatic replies of the same connection in the previous hour gets one sampled 30–60 s extra delay, persisted once per dispatch (zero recorded for a negative check).
- Similar replies are never rewritten or rejected; restarts reuse the persisted delay.
- Greetings use a known display name as untrusted presentation data; without a name the greeting falls back cleanly.
- No reply body, word set or contact data appears in logs or metrics.

## Context

- Behavior: [UC-03 BR-AGT-16](../../product-specs/uc-03/business-rules.md) (similar replies and greeting).
- Design: [technical design §B/C](../../design-docs/msg-waha-reply-pacing.md), [ADR-0007](../../design-docs/decisions/ADR-0007-waha-reply-pacing-and-restriction.md).
- Origin: in the 2026-12-18 incident, 9 of 10 new contacts sent the same prefilled text, producing near-identical replies.
- Reply bodies are stored in `outbound_dispatches.body`; there is no index by connection and time yet.

## Scope

**Included**

- Dispatch fields `similarity_checked_at` and `extra_delay_ms`; index for recent accepted automatic replies per connection.
- Similarity check at the first otherwise eligible automatic send, under B's serialization, reusing B's dispatch rescheduling.
- Greeting personalization with the existing contact name data.
- `WAHA_PACING_SIMILARITY_*` and `EXTRA_*` code defaults.

**Excluded**

- A second queue, regeneration or rejection for similarity; CRM manual replies; per-connection settings.

**Dependencies**

- B integrated (dispatch reservation and rescheduling).

**Unresolved**

- None beyond B's open items.

## Execution plan

1. Branch from `origin/develop` after B; link the Issue.
2. Migration, schema and index; grants if needed.
3. Pure similarity function (normalization, word-set intersection over union, empty-set handling) with unit tests.
4. Integrate into the final submission check; persist check and delay once per dispatch.
5. Greeting personalization in Doxa's reply composition with the known display name.
6. Validation (below); close the plan in the delivering PR.

## Progress

- [x] Specs, ADR-0007 and technical design written (2026-12-21).
- [ ] Steps 1–6.

## Decisions

- Similar replies get extra wait, never block or rewrite (owner, 2026-12-21).
- Greeting by contact name when known (owner, 2026-12-21).
- The inbox wait and attention notices moved to [B](../completed/msg-waha-b-reply-pacing.md), following the technical design.

## Validation

Planned focused checks (to be recorded with real results):

- Unit: threshold boundaries, empty history, normalization.
- PostgreSQL integration: simultaneous drafts, restart after sampling, expiry during the extra delay.
- API lint and typecheck; telemetry contains no bodies.

## Final implementation outcome

Pending.
