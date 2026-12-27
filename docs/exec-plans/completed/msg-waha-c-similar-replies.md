# MSG · WAHA similar-reply delay and personalized greeting (delivery C)

> **Status:** Completed — implemented on its branch and independently reviewed (2026-12-27); the review findings are fixed. The `agt-prompt-15` live model evaluation is pending ([TD-35](../tech-debt-tracker.md)). Not merged or deployed. **Branch:** `feat/356-waha-similar-replies`, chained on [B](msg-waha-b-reply-pacing.md) (B2, PR #360). **Issue:** [#356](https://github.com/nanonoir/Agendoxa/issues/356).
> **Order:** third of three deliveries ([A](msg-waha-a-restriction-detection.md) → B → C).

## Objective

Reduce identical automatic replies on the same number: add one extra wait before an automatic reply that is nearly identical to a recent one, and let Doxa greet by the contact's name when known.

Completion is observable when:

- An automatic reply whose normalized word set overlaps 85% or more with any of the last 20 automatic replies, accepted or in flight, of the same connection in the previous hour gets one sampled 30–60 s extra delay, persisted once per dispatch (zero recorded for a negative check).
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
- [x] Steps 2–5 (2026-12-27): migration `0034`, similarity function and profile, check inside B's send gate, greeting.
- [x] Independent review of `8041bfc` (2026-12-27): passed with two warnings and two suggestions; all four are fixed in `471f140`, checked by the primary session.
- [x] Live check on the local WAHA (2026-12-27): near-identical replies were delayed as described under Validation.
- [x] Closure (2026-12-27, step 6): outcome recorded, plan moved to `completed/`; design index and technical design state that A, B and C are implemented on their branches.
- [ ] Pending, recorded in [TD-35](../tech-debt-tracker.md): live model evaluation of `agt-prompt-15` for greeting by name (registered, WhatsApp, none, hostile and business-like names) and the owner's manual test of the basic case.

## Decisions

- Similar replies get extra wait, never block or rewrite (owner, 2026-12-21).
- Greeting by contact name when known (owner, 2026-12-21).
- The inbox wait and attention notices moved to [B](../completed/msg-waha-b-reply-pacing.md), following the technical design.

Implementation decisions (2026-12-27):

- Compared replies are `AI_REPLY` dispatches in `ACCEPTED`, `DELIVERED`, `READ` or `SUBMITTING`, timed by `submitted_at`, with one window and one limit for all. The ones in flight count because a slow provider could otherwise let an identical reply follow a few seconds later. They are read through the status index; the partial index did not change. Manual, `UNKNOWN` and refused ones are not compared.
- Words are letter and digit runs after removing case and accents (`ñ` compares as `n`); emojis and punctuation do not count.
- The extra wait is read from `similarity_checked_at + extra_delay_ms`, because each reschedule overwrites `not_before`. It does not move the spacing of the number.
- Greeting: the name already reached Doxa in the "Quien escribe" line. The prompt (`agt-prompt-15`) asks to greet with it when the conversation starts: the registered name or, without one, the WhatsApp name. The line omits a WhatsApp name with fewer than two letters or six or more digits, and removes `«»` from it. CRM display is unchanged. No rule for business names exists, so none was added.

## Validation

Self-check of 2026-12-27 (implementer; PostgreSQL on the disposable test container, WAHA and jobs unconfigured):

- API and database lint and typecheck, database build, `db:check`, `format:check` and `git diff --check`: pass.
- Unit, conformance and workflow specs (messaging, agent, workflows, jobs platform, `test/`): 72 files, 1031 tests pass.
- PostgreSQL, API messaging suites: 9 files, 177 pass; the pacing suite has 96 cases, including the real pg-boss reschedule. Database package: 167 pass.
- Guard removal checked: the similar-reply cases fail without the stored wait floor, the once-per-dispatch guard, the delay, the connection, manual, status, window or count filters, and with a body written to the console.
- Not run: any model call (the live evaluation of the prompt, including greeting with a name, without one and with a hostile one, is pending), any WhatsApp send, a build of the API, `agent-history` and `agent-runtime` suites and `verify-privileges.sh` (the grant is `ON ALL TABLES`).

Review fixes (2026-12-27):

- API lint and typecheck, `format:check` and `git diff --check`: pass.
- Unit, conformance and workflow specs (messaging, agent, workflows, `test/`): 69 files, 1007 tests pass. PostgreSQL messaging suites: 9 files, 180 pass; the pacing suite has 99 cases.
- Checked against the old behavior: the new cases fail when replies in flight are not compared, when the limit of 20 is not shared, when another number's reply in flight counts, when holding a similar reply moves the spacing of the number, and with the previous greeting sentence.
- The greeting cases check the instruction and the data the model receives, not what it writes: no model was called.

Live check on the local WAHA (2026-12-27, real WhatsApp messages, code of `8041bfc`):

- The same question was sent twice and produced two identical replies. The first was checked with zero delay and sent. The second got a sampled extra delay of 51.2 s, was sent once, unchanged, 52.1 s after its check, and was `DELIVERED`.
- Not observed live: greeting by name. The test conversation already had history, so the greeting was not exercised. Comparison with in-flight replies is covered only by tests.

## Release and rollback

Migration `0034` is additive: apply it before starting an API with C and leave it on rollback. An API with B2 ignores both columns, so a reply waiting for similarity may go out before its extra wait ends.

## Final implementation outcome

### Implemented

- Migration `0034` (additive): dispatch fields `similarity_checked_at` and `extra_delay_ms`, with the index for recent automatic replies per connection.
- Pure similarity profile (case and accent folding, letter and digit words, word-set intersection over union, empty sets ignored) with `WAHA_PACING_SIMILARITY_*` and `WAHA_PACING_EXTRA_*` code defaults.
- Check inside B's send gate at the first otherwise eligible automatic send: at most the last 20 `AI_REPLY` dispatches in `ACCEPTED`, `DELIVERED`, `READ` or `SUBMITTING` on the same connection within one hour. A match of 85% or more adds one sampled 30–60 s wait, persisted once per dispatch (zero for a negative check). Replies are never rewritten or rejected.
- Greeting by name: the "Quien escribe" line carries the registered name or, without one, the WhatsApp name, with a plausibility filter; `agt-prompt-15` asks to greet with it when the conversation starts. CRM display is unchanged.
- **Main areas:** `apps/api` messaging send gate and dispatch (`send-pacing`, messaging intake repository), the WAHA similarity profile, dialogue prompt (`agt-prompt-15`), `packages/database` (schema, migration `0034`).
- Nothing is merged or deployed.

### Deviations from Design

None. The similar-reply rules and the greeting follow the [technical design §B/C](../../design-docs/msg-waha-reply-pacing.md) and BR-AGT-16. The implementation choices (zero-delay floor read from `similarity_checked_at + extra_delay_ms`, the plausibility filter for WhatsApp names, the status set compared) are recorded in [Decisions](#decisions).

### Validation

- Self-check and review fixes, with results in [Validation](#validation) above: API and database lint and typecheck, `db:check`, `format:check`, `git diff --check`, unit, conformance and workflow specs, and PostgreSQL messaging suites (the pacing suite has 99 cases).
- Independent review of `8041bfc`: passed with two warnings and two suggestions. All four are fixed in `471f140`. That last commit was checked by the primary session, not by a second independent review.
- Live on the local WAHA: near-identical replies were delayed as described in [Validation](#validation).
- Not run or not observed: any live model evaluation of `agt-prompt-15` (greeting with a registered, WhatsApp, absent, hostile or business-like name), the greeting live, any manual test with the owner, `agent-history` and `agent-runtime` suites, and `verify-privileges.sh` (the grant is `ON ALL TABLES`).

### Follow-up

- [TD-35](../tech-debt-tracker.md): live evaluation of the greeting prompt and the owner's manual test of the basic case.
- [TD-36](../tech-debt-tracker.md): limits of the similar-reply check (UNKNOWN not compared, regenerated replies can wait again, short templated replies often match).
- [TD-37](../tech-debt-tracker.md): rollback to B2 can send a waiting reply before its extra wait ends.
- Delivery A and B follow-ups remain in their own plans and in the [debt tracker](../tech-debt-tracker.md) (TD-27 to TD-34).
