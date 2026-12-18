# WhatsApp settings: QR readiness and retired connections

**Status:** Awaiting owner approval. No implementation started.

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
- [ ] Owner approval, implementation, focused validation and review.

## Final implementation outcome

Pending.
