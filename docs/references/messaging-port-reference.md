# Messaging port reference (`MSG-02`)

> **Status:** Implemented in [MSG-02 #111](https://github.com/nanonoir/Agendoxa/issues/111) on branch `feat/111-messaging-port`, reconciled against `origin/develop` (`6d377cd`, including [MSG-01 #110](https://github.com/nanonoir/Agendoxa/issues/110) / [PR #135](https://github.com/nanonoir/Agendoxa/pull/135) merged at `699cea8` from `36a73a3`).
> **Authoritative references:** [ADR-0002](../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md), [ADR-0003](../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md), [CON-03 integration contracts](../design-docs/integration-contracts.md), [CON-01 modules](../design-docs/modules.md), and the [MSG-02 ExecPlan](../exec-plans/completed/msg-02-messaging-port-and-doubles.md). The two ADRs are now `Accepted`; MSG-02's historical record reflects their status when the port was delivered.

## 1. Purpose and ownership boundary

`messaging` owns the provider-neutral WhatsApp transport port exclusively (`INT-DM-01`). Domain modules (`bookings`, `catalog`, `payments`, `notifications`), the LangGraph agent (`agent`), and `@agendoxa/shared` never import this port, provider payloads, QR data, or webhook credentials.

| Surface | Location | Production build (`apps/api/dist`) |
|---|---|---|
| Core transport port + DI token | `apps/api/src/modules/messaging/application/ports/messaging-transport.port.ts` | Included (pure TypeScript) |
| Optional session/QR lifecycle port + DI token | `apps/api/src/modules/messaging/application/ports/messaging-session-lifecycle.port.ts` | Included (pure TypeScript) |
| Ports barrel | `apps/api/src/modules/messaging/application/ports/index.ts` | Included |
| Authenticated ingress factory (inbound adapters and test fixtures only) | `apps/api/src/modules/messaging/adapters/in/webhook/authenticated-webhook-ingress.factory.ts` | Included (pure TypeScript) |
| Deterministic doubles + unit tests | `apps/api/test/doubles/messaging-transport.double{.ts,.spec.ts}` | Excluded (`tsconfig.build.json`) |
| Separated synthetic fixtures | `apps/api/test/conformance/messaging-transport.fixtures.ts` | Excluded (`tsconfig.build.json`) |
| Reusable conformance suite + boundary tests | `apps/api/test/conformance/messaging-transport.conformance{.ts,.spec.ts}` | Excluded (`tsconfig.build.json`) |

Neither port is exported from `@agendoxa/shared` (not an HTTP API contract).

## 2. Port structure and guarantees

### Segregated interfaces (`D1`)

- **`MessagingTransportPort`** (`MESSAGING_TRANSPORT_PORT`): mandatory core for every adapter (`verifyWebhookIngress`, `normalizeEvent`, `sendText`, `readMessageMedia`, `recoverStatus`, `capabilities`).
- **`MessagingSessionLifecyclePort`** (`MESSAGING_SESSION_LIFECYCLE_PORT`): optional server-only port (`ensureInstance`, `readConnection`, `readQr`) implemented only by adapters declaring `capabilities.sessionLifecycle === 'qr_managed'` (e.g., WAHA/GOWS). Provider-managed adapters (YCloud, Meta Cloud API) declare `'provider_managed'` and never implement fictional QR operations.
- **`ReplyPacingPolicy`** (implemented for WAHA on branches `feat/355-waha-pacing-queue` and `feat/355-waha-send-pacing`; [ADR-0007](../design-docs/decisions/ADR-0007-waha-reply-pacing-and-restriction.md)): optional, pure send policy bound only for providers that need reply pacing (WAHA). It decides admission before generation and the earliest submission instant; it performs no I/O, sleeping or scheduling. Without a binding, dispatch proceeds after ordinary grouping and authorization. Restriction, capping and recovery evidence reach `messaging` as provider-neutral connection observations; provider payloads and numeric errors stay in the adapter. Details: [WAHA reply pacing design](../design-docs/msg-waha-reply-pacing.md).

### Raw-body webhook authentication before normalization (`D4`)

1. The HTTP ingress layer (future `MSG-03/04`) resolves the connection's `TrustedConnectionAssignment` and `WebhookCredentialRef` **once** from backend state, never from payload body fields (`tenantId`, `phone`, `apiKey`, `displayName`).
2. `verifyWebhookIngress(input)` checks `rawBody.byteLength <= maxBodyBytes` first, authenticates the exact `Uint8Array` bytes and `headers` against `credential` without copying `rawBody`, parses JSON once, and returns a branded `AuthenticatedWebhookIngress` (`AUTHENTICATED_WEBHOOK_INGRESS`). Adapters build it with `createAuthenticatedWebhookIngress` only there, after authenticating the body. The factory lives in `messaging/adapters/in/`, is not exported by the ports barrel, and only inbound adapters and test fixtures import it.
3. `normalizeEvent(ingress)` accepts only `AuthenticatedWebhookIngress`. Any assignment in `retired`, `stale_binding` (including a mismatched payload instance key), or `ambiguous` state returns `{ kind: 'ignored', reason }` and never becomes a command. A `paused` connection still normalizes inbound events; blocking outbound sends belongs to `messaging`.

### Pure normalization, scoped identity, and authorship (`D2`)

- `normalizeEvent()` is pure, synchronous, and deterministic: zero DB queries, zero network calls, zero durable deduplication, zero durable outbound correlation, and zero handoff decisions.
- `ExternalSenderIdentity` is scoped to `(provider, providerInstanceKey, connectionId, externalSenderId)`. `verifiedPhoneE164` is optional (T-2) and included only when verified by the adapter. Display names are never part of identity or matching. The optional `displayName` (the sanitized WhatsApp push name, only on customer inbound messages) is untrusted data used to address the person and to show them in the CRM; the business phone's saved contact name is read separately through `MessagingContactDirectoryPort` (BR-CLI-01).
- Message authorship preserves four distinct dimensions:
  - `direction`: `'INBOUND' | 'OUTBOUND'`
  - `author`: `'CUSTOMER' | 'AI' | 'HUMAN' | 'AMBIGUOUS' | 'UNRESOLVED'`
  - `technicalOrigin`: `'customer_inbound' | 'api_echo' | 'native_client' | 'provider_system' | 'unknown'`
  - `authorshipEvidence`: `'customer_inbound_signal' | 'provider_confirmed_self_echo' | 'provider_confirmed_native_human' | 'provider_ambiguous_outbound' | 'insufficient_provider_signal'`
- An API-sent outbound echo (`technicalOrigin: 'api_echo'`) is reported with `author: 'UNRESOLVED'` and `authorshipEvidence: 'provider_confirmed_self_echo'` — never blindly labeled `AI` (it could be a CRM operator) and never mistaken for native `HUMAN` intervention. Durable correlation belongs to `messaging` (`MSG-05/07`).
- Contradictory signals (an inbound direction with a self-echo or other non-customer origin) stay indeterminate: the existing `OUTBOUND` / `UNRESOLVED` fallback does not confirm an outbound message and never becomes a customer command.
- `providerSentAt` and trusted `receivedAt` remain separate; an absent or invalid `providerSentAt` (including a non-existent calendar date such as February 30) is omitted (`undefined`), never fabricated from `receivedAt`. Intake applies the CON-03 `receivedAt` fallback.

### Sending, uncertainty, and explicit failure evidence (`D3`)

- `sendText(command)` executes at most one submission on the originating `connectionId` (no reroute, no implicit retry) and returns:
  - `accepted`: provider accepted intake (does **not** imply delivery).
  - `rejected`: definitive evidence the provider did not accept submission.
  - `unknown`: uncertain outcome (`timeout`, `unavailable`, `invalid_response`, etc.) preserving `correlationRef`. Callers must reconcile via `recoverStatus` or evidence and never resend blindly.
- Reply suppression (handoff, ambiguity suspension, AI disabled, pause/retirement) belongs to `messaging` dispatch control, never to `SendOutcome`.
- `DeliveryUpdate` and `RecoverStatusResult` enforce a discriminated union: `state === 'FAILED'` **requires** `failureEvidence: 'definitive' | 'uncertain'`. Post-acceptance failure without verifiable terminal proof must be classified as `'uncertain'`.
- `NOT-01` internal CRM operation notices are completely outside this port: they project from committed automatic booking confirmation, cancellation, or reschedule results — never from `HOLD` acquisition/expiry, reply suppression, or transport delivery events.

## 3. Consumer guide

### `MSG-03` (`#112`, WAHA/GOWS adapter)

- Implement `MessagingTransportPort` (declaring `sessionLifecycle: 'qr_managed'`, `webhookAuthenticationKind: 'cryptographic_signature'`) and `MessagingSessionLifecyclePort`.
- Verify real HMAC signatures on `rawBody: Uint8Array` inside `verifyWebhookIngress()` before JSON parsing; never trust body fields.
- Pin the WAHA image digest and record provider version/engine on technical qualification tests (`ADR-0002`).
- Reuse `runMessagingTransportConformanceSuite(wahaHarness)` from `apps/api/test/conformance/messaging-transport.conformance.ts` by translating `ConformanceProviderEventScenario` values into WAHA/GOWS payloads and signed webhook requests.
- Keep `capabilities.nativeHumanDetection` at `'unqualified'` until the live MSG-03 qualification tests pass.

### `MSG-04`, `MSG-05`, and `MSG-07` (Connections, durable intake, handoff, dispatch)

- Use `FakeMessagingTransportDouble` and `FakeMessagingSessionLifecycleDouble` (`apps/api/test/doubles/messaging-transport.double.ts`) in unit and workflow tests with zero external infrastructure.
- `MSG-04` authorizes channel setup (CU-18), calls `MessagingSessionLifecyclePort` when `capabilities.sessionLifecycle === 'qr_managed'`, and resolves `(TrustedConnectionAssignment, WebhookCredentialRef)` once per inbound webhook.
- `MSG-05/07` owns durable deduplication by `(connectionId, providerMessageId)`, per-conversation ordering, monotonic delivery reconciliation, durable outbound correlation (`api_echo` -> AI vs CRM operator), handoff/ambiguity suspension, reply suppression, and `unknown` reconciliation.

### `MSG-10` (`#123`, YCloud) and `MSG-08` (`#124`, Meta Cloud API)

- Implement `MessagingTransportPort` only, declaring `capabilities.sessionLifecycle: 'provider_managed'`. Do **not** implement `MessagingSessionLifecyclePort`.
- Implement the provider's native webhook signature scheme inside `verifyWebhookIngress()`, map provider delivery/error receipts into `DeliveryUpdate` (honoring `failureEvidence: 'definitive' | 'uncertain'`), and run `runMessagingTransportConformanceSuite` against a provider-specific harness.
- If a provider lacks status lookup or inbound media download in an increment, declare `statusRecovery: false` or `inboundMediaDownload: false` and return `{ kind: 'unsupported', reason: 'capability_unavailable' }`.
- Note for `MSG-08` (Meta Cloud API): Meta webhook POSTs may batch multiple messages/statuses in one HTTP envelope. Because `normalizeEvent()` follows `CON-03 §4.1` (single event per call, suited to WAHA and YCloud), `MSG-08` can either split authenticated envelopes per item at ingress or introduce an additive batch normalization helper when Meta support is built.

## 4. Common conformance suite vs live `MSG-03` qualification

Passing `runMessagingTransportConformanceSuite` with `FakeMessagingTransportDouble` validates the internal contract and test harness only. It does **not** certify WAHA/GOWS, webhook security, or pilot readiness.

| Verification concern | Common conformance suite (`MSG-02`, with double) | Live provider qualification (`MSG-03`, pinned WAHA/GOWS) |
|---|---|---|
| Port contract shapes, discriminated unions & missing-capability degradation | Verified | Re-verified against real adapter |
| Raw-body size cap, single JSON parse & auth-before-normalize type boundary | Verified (simulated header signature) | **Must qualify real cryptographic HMAC**, constant-time comparison, TLS/private-network enforcement |
| Tenant attribution from assignment only & invalid/ambiguous binding rejection | Verified | Re-verified with real connection lookup & webhook routes |
| External sender scope & optional verified phone (`@lid` vs JID) | Verified synthetically | **Must qualify live `@lid` resolution** and when E.164 phone correspondence is genuinely verifiable |
| Differentiated `providerSentAt` vs `receivedAt` | Verified synthetically | **Must qualify live timestamp semantics**, precision, and clock-skew behavior (`INT-Q-05`) |
| Duplicates, out-of-order & contradictory delivery events | Verified synthetically | **Must qualify real provider webhook ordering, retries and ack transitions** |
| Direction vs authorship (`api_echo`, `HUMAN`, `AMBIGUOUS`, `UNRESOLVED`) | Verified synthetically | **Mandatory commercial-pilot gate:** qualify reliable native WhatsApp client human detection and measure ambiguity rates |
| `SendOutcome` (`accepted`/`rejected`/`unknown`) & zero implicit resend | Verified synthetically | **Must qualify live timeouts, disconnect errors and HTTP/provider status mapping** |
| `FAILED` with `definitive` vs `uncertain` evidence & `recoverStatus` | Verified synthetically | **Must qualify real WAHA/GOWS ack codes** and actual recovery API coverage |
| Required flow media (`image`/`pdf`) & `MessagingSessionLifecyclePort` | Verified synthetically | **Must qualify live media download bounds, QR refresh/expiry and session recovery after restart** |
