# WhatsApp settings: QR readiness and retired connections

**Status:** Completed. Local verification and independent review PASS. Owner acceptance pending.

## Objective

One click should show a QR when the session becomes ready within the wait window. Keep enabled and paused connections visible and place retired connections in a collapsed, read-only group with a count.

## Context

`ChannelConnectionsService.requestQrChallenge` ensures the session and immediately reads the QR. `WahaSessionLifecycleAdapter.readQr` currently reports several conditions as `not_ready`, mapped to `qr_expired`. This explains a possible first-click failure; it has not been reproduced on a live session. The web request in `whatsapp-settings.ts` has a 10 s timeout. The WhatsApp settings page renders every connection in one grid.

## Scope and decisions

Keep provider states internal. Ensure once, retry only transient reads, never restart a session to retry. Preserve tenant permissions, lifecycle checks, QR secrecy and expiry. No transaction across network calls or delays. Group by lifecycle, not technical status. No deletion, schema changes, new dependencies or changes to chats, AI or production.

## Execution plan

1. Add focused tests with simulated session responses and controlled time. Distinguish startup and temporary QR unavailability from terminal states and errors.
2. Read immediately, then retry transient reads about once per second. Target an 8 s total provider budget including setup and network time, below the web deadline. Bound each call by remaining time. Stop on success, connection, terminal failure or timeout. Recheck lifecycle before publishing a result if the connection changed during the wait.
3. Show “Preparando QR…” on the disabled pending action. Preserve renewal, manual retry, expiry and distinct error feedback.
4. Keep active and paused cards in the main grid. Add “Conexiones retiradas (N)” below, collapsed by default, keyboard accessible and absent at zero. Handle empty and retired-only lists. Reuse read-only cards and preserve existing actions for other states.
5. Validate and review, then report results for owner acceptance.

## Validation

- Focused adapter/service tests: immediately ready, delayed ready, timeout, already connected, failure and concurrent retirement. Assert one setup and no repeated writes.
- API and web: `pnpm --filter @agendoxa/api lint` and `pnpm --filter @agendoxa/api typecheck`; repeat for `@agendoxa/web`. Check formatting and `git diff --check`.
- Orca with simulated data: pending state, retry, counts, keyboard toggle, mobile/desktop layout, mixed and empty lists. No live QR requests, session changes, WAHA restarts or full suites.

## Progress

- [x] Inspected the QR flow and connection list.
- [x] Owner approved implementation. API and UI implemented.
- [x] API and web lint and typecheck passed. Final focused service and simulated HTTP run: 29 tests passed. Formatting and diff checks passed.
- [x] Orca on an isolated copy using the WhatsApp mock handler: a 3.5 s delay showed the disabled spinner and “Preparando QR…” for initial request and renewal. Tested empty, paused, mixed and retired-only lists, keyboard expansion, read-only cards, counts and no horizontal overflow at 1398 and 390 px. The full mock server could not start because of an unrelated customer fixture missing `whatsappName`; only the isolated WhatsApp handler was used. No real QR or session interaction.
- [x] Corrected the initial loading indicator after browser verification. Bounded credential lookup and distinguished shared deadline exhaustion from provider failure after review.
- [x] Independent reviewer verdict after corrections: **PASS**. “The fixes resolve both previously reported findings. No residual blockers were identified.” Confirmed design in `7538362`: provider I/O and delays outside transactions, followed by a short tenant transaction with `findByIdForUpdate` and a conditional status write under the same row lock. Web implementation: `a5b2ca9`.
- [x] Closure.

## Implementation Outcome

### Implemented

- API: `requestQrChallenge` performs one session ensure, then reads the QR with transient-only retries (about 1 s apart) inside an 8 s shared budget, each provider call bounded by the remaining time. Provider states stay internal; startup and temporary QR unavailability are distinguished from terminal states and errors. Credential lookup is bounded by the same budget. Provider I/O and waits run outside transactions; a short tenant transaction then rechecks the connection with `findByIdForUpdate` and applies a conditional status write under the same row lock. Commit `7538362`.
- Web: the QR action shows a disabled "Preparando QR…" state during the wait (initial request and renewal). Connections are grouped by lifecycle: enabled and paused stay in the main grid; retired connections sit in a collapsed, keyboard-accessible "Conexiones retiradas (N)" group of read-only cards, absent at zero. Commit `a5b2ca9`.
- Affected areas: messaging channel connections service, WAHA session lifecycle adapter and port, related HTTP integration test, and the WhatsApp settings page and forms.

### Deviations from Design

None. The plan's "recheck lifecycle before publishing" is implemented as a short locked transaction after the provider work, not across it, consistent with "No transaction across network calls or delays."

### Validation

- Focused service and simulated HTTP tests: 29 passed. Covered immediate and delayed readiness, timeout, already connected, failure and concurrent retirement, with one setup and no repeated writes.
- API and web lint and typecheck passed; formatting and `git diff --check` passed.
- Orca on an isolated copy with the WhatsApp mock handler: pending state for initial request and renewal, counts, empty, paused, mixed and retired-only lists, keyboard expansion, and no horizontal overflow at 1398 and 390 px.
- Independent review: PASS, no residual blockers.
- Not performed: live QR requests, real session or WAHA interaction, real database races, and full suites. Owner acceptance is not claimed.

### Follow-up

- The full mock server does not start because an unrelated customer fixture lacks `whatsappName`. Only the isolated WhatsApp handler was used. Fix in the fixture owner's scope.
