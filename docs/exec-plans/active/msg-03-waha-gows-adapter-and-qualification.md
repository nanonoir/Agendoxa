# MSG-03 · WAHA/GOWS adapter and technical qualification (`INT-Q-05`)

> **Issue:** [MSG-03 #112](https://github.com/nanonoir/Agendoxa/issues/112) · **Lane:** Carril B (Mensajería) · **Branch:** `feat/112-waha-gows-adapter` (branched from `origin/develop` at `b230997`, after PR #147 merged MSG-02 #111).
> **Status:** Active (autonomous offline phase I1–I5 in progress; mandatory stop before real WhatsApp linking / live I6–I7).

## Objective

Implement the concrete **WAHA `2026.11.1` / GOWS** messaging adapter in `apps/api/src/modules/messaging/` satisfying the provider-neutral contracts of `MSG-02` (`MessagingTransportPort`, `MessagingSessionLifecyclePort`) plus the approved segregated optional `MessagingPresencePort`, integrate real cryptographic HMAC-SHA512 webhook verification with bounded secret rotation, prepare isolated local qualification infrastructure (`waha-qual`), and execute live technical qualification (`INT-Q-05`) only after the mandatory pre-WhatsApp checkpoint and explicit user authorization.

## Authoritative references

- [AGENTS.md](../../../AGENTS.md), [CONTRIBUTING.md](../../../CONTRIBUTING.md), [ARCHITECTURE.md](../../../ARCHITECTURE.md), [docs/PLANS.md](../../PLANS.md).
- [Messaging port reference](../../references/messaging-port-reference.md), [MSG-02 completed ExecPlan](../completed/msg-02-messaging-port-and-doubles.md), and [MSG-02 PR #147 corrections](../completed/msg-02-pr147-corrections.md).
- [ADR-0002 WhatsApp provider strategy](../../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md) and [ADR-0003 WhatsApp connections and handoff](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md). *(Note: both ADRs were merged verbatim in MSG-01 and still show `Status: Proposed` in their headers; MSG-03 records this observation without editing those ADR files.)*
- [CON-03 integration contracts](../../design-docs/integration-contracts.md) (§§1–4.3, §8, §10, §11/`INT-DM-12`, §12 `INT-Q-05`), [CON-01 modules](../../design-docs/modules.md) (§§5, 7, 8.2), [DOM-02 tenancy](../../design-docs/tenancy.md) (`TEN-DM-07`), [UC-03 business rules](../../product-specs/uc-03/business-rules.md) (`BR-CH`, `BR-CLI-01`, `BR-HND-02`–`07`), [UC-03 invariants](../../product-specs/uc-03/invariants.md) (`INV-MSG`, `EJ-65`–`EJ-69`).
- [Backend module reference](../../references/backend-module-reference.md), [Functional increment 01 roadmap](../../references/roadmap.md) (§§4–7).

## Approved decisions

### Original decisions (D1–D6)

- **D1-A:** Pin WAHA `2026.11.1`, engine `GOWS`, immutable digests recorded for both `linux/amd64` and `linux/arm64`, using `amd64` locally:
  - `amd64` tag: `devlikeapro/waha:gows-2026.11.1`
    - OCI Index digest: `sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76`
    - `linux/amd64` manifest digest: `sha256:c1a5ec9829927917cac14cd368d1bd15aa935b33e78db251494b20dba3302c21`
  - `arm64` tag: `devlikeapro/waha:gows-arm-2026.11.1`
    - OCI Index digest: `sha256:748ea1b7d5d58fda52f1041a6e69c9d84fd8d491fdef055086b25b683e4df720`
    - `linux/arm64` manifest digest: `sha256:b29474ab937c09ac07089724336a85f58a14c2bb6177fc2c9031fab2c69ec347`
- **D2-A:** Native Node.js `fetch`, `AbortSignal`, and `node:crypto`. Zero additional npm dependencies (`package.json` and `pnpm-lock.yaml` untouched).
- **D3-A:** Local Docker Compose via an optional isolated profile (`waha-qual`).
- **D4-A:** Qualification-only webhook receiver under `apps/api/test/qualification/` (excluded from production build `apps/api/dist/`), zero provisional production HTTP endpoints.
- **D5-A:** Implement documented WAHA capabilities, verify offline and live, and keep `capabilities.nativeHumanDetection: 'unqualified'` until live `INT-Q-05` evidence is approved.
- **D6-A:** Start from updated `origin/develop` (`b230997`) with on-demand documentation access for all subagents.

### New decisions (ND-1–ND-6)

- **ND-1A:** Branch `feat/112-waha-gows-adapter` directly from `origin/develop` (`b230997`), never stacked on `feat/111-messaging-port`.
- **ND-2A:** Add segregated optional `MessagingPresencePort` (`MESSAGING_PRESENCE_PORT`, `MessagingPresenceCapabilities`, `MarkReadCommand`, `TypingSignalCommand`, `PresenceSignalResult`), `WahaPresenceAdapter` (`POST /api/sendSeen`, `POST /api/startTyping`, `POST /api/stopTyping`), deterministic double, unit/HTTP/live qualification tests. Best-effort, short timeouts, no retries, no artificial delays, never framed as anti-ban protection; orchestration stays in `MSG-05/07`.
- **ND-3A:** Standalone `infra/docker-compose.waha-qual.yml` with profile `waha-qual`, private network, isolated named volume, localhost-only binding, Windows Docker Desktop reachability (`host.docker.internal`), leaving `infra/docker-compose.yml` untouched.
- **ND-4B:** Defer `MessagingModule` NestJS wiring, `AppModule` registration, public module barrel, and `allowedImports` entries to `MSG-04`. Still run `apps/api/src/module-graph.spec.ts` to guard against regressions.
- **ND-5A:** Implement `recoverStatus` using WAHA/GOWS `GET /api/{session}/chats/{chatIdOrAll}/messages/{messageId}?downloadMedia=false` with `gows.storage.messages = true` (no unnecessary extra storage categories). Without `providerMessageId`, return conservative `{ kind: 'unresolved', reason: 'pending' }`. Never resend, never match by text, never invent IDs, never query another connection. Document storage, privacy, persistence, and retention effects; subject `statusRecovery` to live `INT-Q-05` qualification.
- **ND-6A:** Implement `WebhookSecretResolver` supporting an active key plus bounded-window expiring previous keys per `(credentialRef, connectionId, providerInstanceKey)`. No indefinite historical secrets; keep inbound webhook secrets, outbound WAHA API key, and CRM credentials strictly separated; never leak secrets in logs, errors, DTOs, fixtures, docs, or commits.

### Mandatory MSG-02 PR #147 corrections enforced

1. **Contradictory authorship:** An inbound direction contradicting a self-echo or non-customer signal (e.g. `fromMe: false` with `source: 'api'`) stays indeterminate (`direction: 'OUTBOUND'`, `author: 'UNRESOLVED'`, `technicalOrigin: 'unknown'`, `authorshipEvidence: 'insufficient_provider_signal'`) and never becomes a customer command.
2. **Strict `providerSentAt` validation:** Only real calendar dates / valid finite epoch timestamps are emitted as `providerSentAt`; invalid or absent values are omitted (`undefined`) so intake uses trusted `receivedAt`. Never accept JS date rollover (e.g. `2026-02-30`) or hour `24:00:00`.
3. **Authenticated ingress factory boundary:** `createAuthenticatedWebhookIngress` lives in `apps/api/src/modules/messaging/adapters/in/webhook/authenticated-webhook-ingress.factory.ts`. Only inbound adapters (`apps/api/src/modules/messaging/adapters/in/`) and test fixtures may import it. `WahaWebhookVerifier` therefore lives in `apps/api/src/modules/messaging/adapters/in/webhook/waha-webhook-verifier.ts`, and `WahaMessagingTransportAdapter` delegates to it without importing the factory.

## Scope

- **Included (offline I1–I5):** Pinning and config, `MessagingPresencePort` + deterministic double, WAHA HMAC-SHA512 webhook verifier with secret rotation, pure WAHA event normalizer, native Node `fetch` HTTP client with anti-SSRF and streaming byte bounds, `WahaMessagingTransportAdapter`, `WahaSessionLifecycleAdapter`, `WahaPresenceAdapter`, unit and simulated-HTTP integration tests, conformance harness (subject to resolution of the two documented provider-capability incompatibilities below), isolated `waha-qual` Docker Compose, qualification webhook receiver + tests, live qualification runner, runbook, independent review, and local atomic commits (`Refs #112`).
- **Included (live I6–I7, strictly gated by mandatory checkpoint):** Live `INT-Q-05` qualification against pinned WAHA/GOWS with authorized OnflowLabs test accounts, sanitized qualification report (`docs/references/waha-gows-qualification-report.md`), final review, and ExecPlan archival if all gates pass.
- **Strictly excluded:** Connection persistence, channel CRUD/UI, CRM QR management (`MSG-04 #113`), production webhook endpoints, SQL migrations, durable intake/deduplication/ordering/batching/outbound correlation/handoff/presence orchestration (`MSG-05/07 #114`), LangGraph (`AGT-01/02`), `NOT-01`, `pg-boss`, YCloud (`MSG-10`), Meta Cloud API (`MSG-08`), Coexistence, VPS deployment, or any Git push/PR/merge/issue edits.

## Material incompatibilities discovered in MSG-02 conformance suite (`I4` pause point)

Inspecting `apps/api/test/conformance/messaging-transport.conformance.ts` on `origin/develop` (`b230997`) uncovered **two provider-capability assumptions** incompatible with real documented WAHA/GOWS behavior:

1. **QR webhook push vs pull-only (`conformance.ts` L501–L522):** The suite assumes every `sessionLifecycle === 'qr_managed'` adapter pushes `qrData` inside a webhook event normalized by `normalizeEvent()`. Real WAHA/GOWS emits `session.status` with `status: 'SCAN_QR_CODE'` **without** `qrData`, and serves QR content only via pull (`GET /api/{session}/auth/qr?format=raw`, exposed by `MessagingSessionLifecyclePort.readQr()`).
2. **`FAILED` with `failureEvidence: 'definitive'` (`conformance.ts` L981–L997 and L1032–L1096):** The suite unconditionally asserts that both `normalizeEvent()` (delivery webhook) and `recoverStatus()` (when `statusRecovery === true`) produce `state: 'FAILED', failureEvidence: 'definitive'` (and `failureCode: 'recipient_blocked'`). Real WAHA/GOWS `message.ack` and `GET /api/{session}/chats/{chatId}/messages/{messageId}` only emit numeric `ack: -1` (`ackName: 'ERROR'`) with no documented terminal failure code proving definitive non-delivery; per `CON-03` / `INT-DM-12`, WAHA must classify `ack: -1` conservatively as `failureEvidence: 'uncertain'`.

Per project policy ("no inventar payloads", "no debilitar garantías ni omitir silenciosamente pruebas obligatorias", "detener únicamente el incremento afectado y presentar alternativas"), `messaging-transport.conformance.ts` is **not** modified without explicit user choice. All independent increments (`I1`, `I2`, `I3`, `I4` HTTP integration suite, and `I5`) proceed and are validated independently, while `waha-transport.conformance.spec.ts` awaits user selection between explicit alternatives.

## Execution increments

- [x] **I1:** Branch `feat/112-waha-gows-adapter` from `origin/develop` (`b230997`), active ExecPlan, `waha-pinning.ts`, `waha-config.ts`, `MessagingPresencePort` + deterministic double + unit & boundary tests.
- [x] **I2:** `adapters/in/webhook/waha-webhook-verifier.ts` (HMAC-SHA512 + bounded rotation + size cap + single parse) and `adapters/in/webhook/waha-event-normalizer.ts` (pure normalization, `@lid`/E.164, strict `providerSentAt`, contradictory authorship, `SCAN_QR_CODE` without fabricating QR payloads, `ack: -1` conservative `uncertain`) + unit tests.
- [x] **I3:** `adapters/out/waha/waha-http.client.ts`, `waha-messaging-transport.adapter.ts`, `waha-session-lifecycle.adapter.ts`, `waha-presence.adapter.ts`, `adapters/out/waha/index.ts` (no `MessagingModule`) + unit tests.
- [ ] **I4 (partially completed, paused on conformance-suite decision):**
  - [x] Simulated-HTTP end-to-end integration tests (`apps/api/test/messaging/waha-adapter.http-integration.spec.ts`).
  - [ ] `apps/api/test/conformance/waha-transport.conformance.spec.ts` paused pending explicit user decision on the two documented `messaging-transport.conformance.ts` provider-capability incompatibilities (QR pull-only vs webhook push; WAHA `ack: -1` conservative `uncertain` vs `definitive` `FAILED`).
- [x] **I5 (implementation & offline checks complete; independent review pending I4 completion):** `infra/docker-compose.waha-qual.yml`, `apps/api/test/qualification/{waha-webhook-receiver.ts,waha-webhook-receiver.spec.ts,waha-live-qualification.runner.ts,README.md}`.
- [ ] **Offline review & mandatory checkpoint:** Complete `waha-transport.conformance.spec.ts`, run independent `reviewer` over full I1–I5, apply fixes, re-validate, and stop at the mandatory checkpoint before linking any real WhatsApp account or running `I6`/`I7`.
- [ ] **I6 (gated):** Live `INT-Q-05` qualification against pinned WAHA/GOWS with authorized OnflowLabs test accounts.
- [ ] **I7 (gated):** Sanitized qualification report (`docs/references/waha-gows-qualification-report.md`), final validation, independent review, and ExecPlan archival if criteria are met.

## Validation log

*Runtime note: local environment runs Node `v26.13.1` (`win32/x64`), while repository `.nvmrc` baseline is Node `24`. All commands below ran on Node `v26.13.1`.*

- `pnpm --filter @agendoxa/shared build` & `pnpm --filter @agendoxa/database build`: passed.
- `pnpm --filter @agendoxa/api test`: passed (**26 test files, 233 tests**, including `src/module-graph.spec.ts` [8 tests], MSG-02 conformance + updated boundary tests [53 tests], `waha-config.spec.ts` [5], `messaging-presence.double.spec.ts` [3], `waha-webhook-verifier.spec.ts` [5], `waha-event-normalizer.spec.ts` [6], `waha-http.client.spec.ts` [4], `waha-presence.adapter.spec.ts` [2], `waha-adapter.http-integration.spec.ts` [5], and `waha-webhook-receiver.spec.ts` [1]).
- `pnpm --filter @agendoxa/api lint` (`oxlint --type-aware --deny-warnings src/ test/`): passed (**0 warnings, 0 errors** on 84 files).
- `pnpm --filter @agendoxa/api typecheck` (`tsc --noEmit`): passed.
- `pnpm --filter @agendoxa/api build` (`nest build`): passed; verified `apps/api/dist/` contains **0** files matching `test|doubles|conformance|qualification|spec|fixture`.
- `pnpm format:check`: passed.
- `git diff --check`: passed.
- `docker compose -f infra/docker-compose.waha-qual.yml --profile waha-qual config --quiet`: passed (`exit 0`); Docker Engine `29.9.3 (linux/x86_64)` available; no containers started and no WhatsApp session linked.
- **Not yet run:** `waha-transport.conformance.spec.ts` (paused pending user choice on the two `messaging-transport.conformance.ts` incompatibilities), independent `reviewer` pass over full I1–I5, and live `INT-Q-05` (`I6`/`I7`, strictly gated by checkpoint).
