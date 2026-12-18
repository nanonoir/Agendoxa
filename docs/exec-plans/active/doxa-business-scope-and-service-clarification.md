# Doxa: stay within the business and wait for service clarification

**Status:** Implemented and tested locally on 2026-12-18. Awaiting owner acceptance and explicit approval to close.

## Objective

- **TD-24:** Doxa stays within the connected tenant's business before, during and after a booking. It politely declines unrelated requests even after insistence, without suggesting staff help or changing a booking. Greetings, brief small talk and legitimate business questions still work. For mixed requests, handle the legitimate part.
- **TD-20:** For the observed Monday → Tuesday → afternoon burst, send one clarification, not a question followed by an offer. Once asked, a service choice remains unresolved until the customer clarifies it. Retain day and time preferences.

## Context

See the [debt tracker](../tech-debt-tracker.md) and [previous Doxa plan](../completed/doxa-llm-first-conversation.md). Both recipe replies used no tools. Free wording checks facts, not relevance. The main prompt buries scope under confidentiality; final composition can suggest staff for missing details.

On 2026-12-18 (local time), “A la tarde” arrived at 06:10:05.771, after the first batch formed but before TX2 recorded its dispatch at 06:10:11.867. The second frozen history contained all three inbound messages and no question. `listServices` prevented the first reply from qualifying as conversational. An exact catalog match alone does not establish customer intent.

## Scope and decisions

Keep GPT-6 Luna with low reasoning. Share one scope instruction across both prompts; no extra model call, framework, keyword matching, semantic regex or scripted replies. Keep the quiet window, frozen history, tenant isolation, control, transactions and consent guarantees. Leave TD-25 as debt unless a small, independently safe fix is demonstrated.

## Execution plan

1. Add focused regressions for persistent scope instructions, ambiguous service selection, and the observed batch ordering. Cover a question already sent followed by a time-only correction and then an actual service selection.
2. Update `dialogue-prompt.ts` and bump the prompt version. Distinguish unrelated topics from missing business information. Tell Luna not to treat a date or time correction as a service choice.
3. In `conversation-graph.ts`, distinguish runs limited to successful catalog reads from other tool sequences. In `conversation-orchestration.service.ts`, retain TX2's newer-inbound and presentation checks. Only supersede safe replies with unchanged dialogue state. Test that offers, confirmation presentations, operation results and mixed tool sequences remain protected.
4. Validate both behaviors, review independently and correct findings. If Luna still guesses or answers unrelated requests, record the failure and revisit the safeguard before acceptance.
5. Build and restart only the identified local API with `node .runtime/doxa-local/start.mjs`. Verify `/health` and Onflow Local connected with AI active. Give the owner the exact WhatsApp test messages and wait for acceptance.

## Validation

- Run `pnpm --filter @agendoxa/api lint`, `typecheck` and `build` as separate API scripts. Run `pnpm --filter @agendoxa/api test` **with explicit file paths** for affected agent and messaging specs, including `dialogue-model.spec.ts` and `conversation-orchestration.superseded.spec.ts`.
- Use isolated synthetic data, real Luna and simulated dispatch, not WhatsApp. Replay recipe → insistence after confirmation, then a legitimate follow-up; include a mixed request. Replay the burst with controlled timing and assert one clarification and no premature slot search. Check the already-sent variant separately.
- No full suites, 50-scenario run or edits to `apps/api/test/agent-evaluation`. No production changes, WAHA restart, session changes, QR, database reset/deletion or exposure of credentials or contact details. Local commits only; preserve untracked images and leave GitHub untouched.

## Progress

- [x] Confirmed incident timing and frozen history; branched from updated `develop` after PRs #342–348 merged.
- [x] Owner approved implementation and authorized the manual test through Orca.
- [x] Focused regressions, fixes, synthetic Luna runs, review and local API verification.
- [ ] Owner manual acceptance and explicit approval to close.

## Final implementation outcome

Local outcome, pending acceptance:

- `agt-prompt-13` shares the business boundary and distinguishes service choice from preferences. The graph tracks successful catalog-only runs; existing TX2 guards decide whether to skip dispatch. No extra inference step.
- Both new prompt checks failed before the fix. API lint, `tsc --noEmit`, build, changed-file formatting and diff checks passed. Final focused run: 149 tests across dialogue model, runtime, booking graph and supersession. Factory and presence specs also passed in earlier focused runs.
- Isolated GPT-6 Luna (low), synthetic context, no real tools or dispatch: declined recipe plus two follow-ups after confirmation, answered a legitimate service question, communicated a mixed confirmation without a recipe, asked for service with both burst histories and after a sent question, then proposed a search only after explicit choice.
- Restarted only the identified local API. Health returned 200; Onflow Local connected with AI enabled. Orca WhatsApp test: declined both recipe attempts without referral. In the original wording replay the correction arrived 298 ms **after** TX2 queued the question; two clarifications, no guessed service or new offer. In a second burst the correction arrived **before** TX2: successful `listServices`, first batch `SUPERSEDED` with no dispatch, one reply using the corrected day and asking for service. No booking mutation. The wording linked the catalog to the requested afternoon without a slot search; it did not verify availability.
- Independent review passed with a recovery warning after expanded regression coverage. TD-20 remains open: recovered/resumed drafts without proof of safe supersession are still sent, as are protected results. Already queued replies cannot be withdrawn here. TD-24 relies on model adherence, not a deterministic filter. TD-25 unchanged.
