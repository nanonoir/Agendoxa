# MSG-02 · PR #147 review corrections

## Objective

Close the three corrections requested on [PR #147](https://github.com/nanonoir/Agendoxa/pull/147#issuecomment-7503476870) for [MSG-02 #111](https://github.com/nanonoir/Agendoxa/issues/111), each with a focused regression test.

## Context

The [MSG-02 plan](../msg-02-messaging-port-and-doubles.md) is archived; this plan only tracks the review corrections. Contract: [messaging port reference](../../references/messaging-port-reference.md) and [CON-03 §4.1](../../design-docs/integration-contracts.md).

## Scope

- Included: the three corrections below, their tests and the affected reference text.
- Excluded: Nest wiring, live providers, HTTP endpoints, persistence and new dependencies.

## Execution plan

1. An inbound direction that contradicts a self-echo (or other non-customer origin) stays indeterminate and is never a customer command.
2. A `providerSentAt` that is not a real calendar date is omitted, so intake can fall back to `receivedAt`. Calendar validity is checked for `providerSentAt`; this does not add general validation of all timestamp inputs.
3. Move the `AuthenticatedWebhookIngress` factory out of the application ports into `messaging/adapters/in/`, usable only by inbound adapters and test fixtures.

## Progress

- [x] Checkpoint recorded before implementation.
- [x] Corrections and regression tests.
- [x] Focused validation (implementer self-check).

## Decisions

- Contradictory signals reuse the existing indeterminate classification (`OUTBOUND` / `UNRESOLVED` / `unknown` / `insufficient_provider_signal`); the port types do not change.
- The fallback remains `OUTBOUND` / `UNRESOLVED` where inbound direction contradicts self-echo or another non-customer origin. This is an indeterminate classification, not confirmation that the provider sent an outbound message.
- Strict calendar-date validation is intentionally scoped to `providerSentAt`, which is omitted when invalid so intake can use trusted `receivedAt`.

## Validation

- `pnpm --filter @agendoxa/api lint`: passed.
- `pnpm --filter @agendoxa/api typecheck`: passed after `pnpm --filter @agendoxa/shared build`. The initial failure was due to local shared output predating the develop merge.
- Node 24 revalidation: focused tests including conformance and module graph passed (3 files, 78 tests); API build, root formatting check, and `git diff --check` passed.
- Independent review: PASS.
- `git diff --check`: passed.
- Not run: live provider qualification or persistence validation; these are outside this correction's scope.

## Final implementation outcome

The three corrections are implemented with regression tests. The factory is at `apps/api/src/modules/messaging/adapters/in/webhook/`, so the future `MSG-03` implementation of `verifyWebhookIngress` must construct the ingress from `messaging/adapters/in/`. The restriction is enforced by a source-scan test, not by the compiler. The corrections were integrated on the updated `develop` base (`5ddbd07`) via `cc18afb5`, without conflicts.

## Implementation Outcome

### Implemented

Updated contradictory authorship normalization, scoped strict calendar validation to `providerSentAt`, and moved the authenticated-ingress factory to inbound adapters. Added regression coverage and clarified the messaging port reference.

### Deviations from Design

The strict calendar check is limited to `providerSentAt`; other timestamp inputs were not generalized. The contradictory inbound/non-customer case retains the existing `OUTBOUND` / `UNRESOLVED` fallback as indeterminate, not as confirmed outbound direction.

### Validation

Node 24 revalidation passed: focused tests including conformance and module graph (3 files, 78 tests), API build, root formatting check, and `git diff --check`. API lint and typecheck passed in implementer/reviewer validation. Independent review: PASS.

### Follow-up

Live provider qualification and persistence were deliberately excluded. The factory boundary currently relies on a source-scan test rather than compiler enforcement.
