# Doxa: contextual decisions and verified replies

## Objective and scope

Make Luna Low interpret the whole WhatsApp turn, including corrections and explicit consent, and communicate verified results. Keep the existing tenant, customer, control, evidence, terms, transaction, recovery and dispatch boundaries ([integration contracts](../../design-docs/integration-contracts.md)). Local only, based on develop 9800c6f. No production, remote delivery, dataset or harness changes.

## Decisions and execution

1. Bind acceptance to the current presented action and complete ordered customer batch. Reject stale generations under lock. Remove lexical consent and phrase gates, not delivery or terms checks.
2. Delegate dialogue decisions to Luna using authorized numbered references, contextual corrections, prompt and state. Keep time preferences when ranking alternatives.
3. Compose verified results without further commands. Recover committed effects, preserve evidence and fall back safely on budget/time failure.
4. Check compilation and essential local functionality. Provision isolated PostgreSQL, jobs, checkpoints, CRM, WAHA and Luna. Stop before phone pairing; verify channel and CRM after owner confirmation.

## Progress and validation

Approved 2026-12-18. Implemented in ec88e36, 22d8c1f, 53e3bde and a395adb. Shared, database and API builds succeeded. Real Luna Low selected `confirmHoldWithoutDeposit` for a colloquial acceptance in an isolated model check; no booking was executed in that check. Local PostgreSQL, jobs, checkpoints, tenant seed, authenticated CRM bookings and WhatsApp pages, tenant and channel AI, and QR generation were checked. A stale, unpaired WAHA session needed a local restart after the QR window expired. Owner explicitly deferred qualification; see [accepted debt](../tech-debt-tracker.md#doxa--deferred-local-qualification-2026-12-18).

## Outcome

Awaiting owner pairing with a non-production number and real inbound, outbound and persisted booking verification. Local rollback: stop only task processes and switch to develop at 9800c6f; keep the isolated data and existing assets. No remote delivery.
