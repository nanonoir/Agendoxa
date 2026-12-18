# MSG-03 · WAHA/GOWS adapter and technical qualification (`INT-Q-05`)

> **Issue:** [MSG-03 #112](https://github.com/nanonoir/Agendoxa/issues/112) · **Lane:** Carril B (Mensajería) · **Branch:** `feat/112-waha-gows-adapter` (branched from `origin/develop` at `b230997`, after PR #147 merged MSG-02 #111).
> **Status:** Active (offline phase I1–I5 approved; Pre-WhatsApp Checkpoint approved on 2026-12-08; partial live `INT-Q-05` evidence captured and two live normalizer defects fixed with regression tests on 2026-12-09; remaining manual live probes Q4, Q9, Q11 and post-restart Q7/Q8/Q10 grouped into the unified final manual validation checklist per [MSG-03 to MSG-07 ExecPlan](./msg-03-to-07-messaging-lane.md)).

## Objective

Implement the concrete **WAHA `2026.11.1` / GOWS** messaging adapter in `apps/api/src/modules/messaging/` satisfying the provider-neutral contracts of `MSG-02` (`MessagingTransportPort`, `MessagingSessionLifecyclePort`) plus the approved segregated optional `MessagingPresencePort`, integrate real cryptographic HMAC-SHA512 webhook verification with bounded secret rotation, prepare isolated local qualification infrastructure (`waha-qual`), and execute live technical qualification (`INT-Q-05`) only after the mandatory pre-WhatsApp checkpoint and explicit user authorization.

## Authoritative references

- [AGENTS.md](../../../AGENTS.md), [CONTRIBUTING.md](../../../CONTRIBUTING.md), [ARCHITECTURE.md](../../../ARCHITECTURE.md), [docs/PLANS.md](../../PLANS.md).
- [Messaging port reference](../../references/messaging-port-reference.md), [MSG-02 completed ExecPlan](../completed/msg-02-messaging-port-and-doubles.md), and [MSG-02 PR #147 corrections](../completed/msg-02-pr147-corrections.md).
- [ADR-0002 WhatsApp provider strategy](../../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md) and [ADR-0003 WhatsApp connections and handoff](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md) (both `Accepted` on 2026-12-08 via PR #181).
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
  - **ND-5A amendment (2026-12-18, [msg-contact-names](../completed/msg-contact-names.md)):** sessions now also set `gows.storage.contacts = true`. Privacy effect: WAHA stores the business phone's whole contact list. Agendoxa copies only the name of a sender who wrote, as `channel_external_identities.display_name`. An existing session with `contacts === false` is synchronized by one `PUT` (restart, auth kept, no QR); an unreported value is not drift.
- **ND-6A:** Implement `WebhookSecretResolver` supporting an active key plus bounded-window expiring previous keys per `(credentialRef, connectionId, providerInstanceKey)`. No indefinite historical secrets; keep inbound webhook secrets, outbound WAHA API key, and CRM credentials strictly separated; never leak secrets in logs, errors, DTOs, fixtures, docs, or commits.

### Mandatory MSG-02 PR #147 corrections enforced

1. **Contradictory authorship:** An inbound direction contradicting a self-echo or non-customer signal (e.g. `fromMe: false` with `source: 'api'`) stays indeterminate (`direction: 'OUTBOUND'`, `author: 'UNRESOLVED'`, `technicalOrigin: 'unknown'`, `authorshipEvidence: 'insufficient_provider_signal'`) and never becomes a customer command.
2. **Strict `providerSentAt` validation:** Only real calendar dates / valid finite epoch timestamps are emitted as `providerSentAt`; invalid or absent values are omitted (`undefined`) so intake uses trusted `receivedAt`. Never accept JS date rollover (e.g. `2026-02-30`) or hour `24:00:00`.
3. **Authenticated ingress factory boundary:** `createAuthenticatedWebhookIngress` lives in `apps/api/src/modules/messaging/adapters/in/webhook/authenticated-webhook-ingress.factory.ts`. Only inbound adapters (`apps/api/src/modules/messaging/adapters/in/`) and test fixtures may import it. `WahaWebhookVerifier` therefore lives in `apps/api/src/modules/messaging/adapters/in/webhook/waha-webhook-verifier.ts`, and `WahaMessagingTransportAdapter` delegates to it without importing the factory.

## Scope

- **Included (offline I1–I5):** Pinning and config, `MessagingPresencePort` + deterministic double, WAHA HMAC-SHA512 webhook verifier with secret rotation, pure WAHA event normalizer, native Node `fetch` HTTP client with anti-SSRF and streaming byte bounds, `WahaMessagingTransportAdapter`, `WahaSessionLifecycleAdapter`, `WahaPresenceAdapter`, unit and simulated-HTTP integration tests, conformance harness (subject to resolution of the two documented provider-capability incompatibilities below), isolated `waha-qual` Docker Compose, qualification webhook receiver + tests, live qualification runner, runbook, independent review, and local atomic commits (`Refs #112`).
- **Included (live I6–I7, strictly gated by mandatory checkpoint):** Live `INT-Q-05` qualification against pinned WAHA/GOWS with authorized OnflowLabs test accounts, sanitized qualification report (`docs/references/waha-gows-qualification-report.md`), final review, and ExecPlan archival if all gates pass.
- **Strictly excluded:** Connection persistence, channel CRUD/UI, CRM QR management (`MSG-04 #113`), production webhook endpoints, SQL migrations, durable intake/deduplication/ordering/batching/outbound correlation/handoff/presence orchestration (`MSG-05/07 #114`), LangGraph (`AGT-01/02`), `NOT-01`, `pg-boss`, YCloud (`MSG-10`), Meta Cloud API (`MSG-08`), Coexistence, VPS deployment, or any Git push/PR/merge/issue edits.

## Material incompatibilities resolved in MSG-02 conformance suite (Decision C-A)

Inspecting `apps/api/test/conformance/messaging-transport.conformance.ts` on `origin/develop` (`b230997`) uncovered two provider-capability assumptions incompatible with documented WAHA/GOWS behavior, resolved via approved **Option C-A** (explicit harness properties in `MessagingTransportConformanceHarness`, leaving `MessagingTransportPort` and `MessagingProviderCapabilities` completely intact):

1. **QR webhook push vs pull-only (`qrDeliveryMode?: 'webhook_push' | 'pull_only'`, default `'webhook_push'`):** For `pull_only` providers (WAHA/GOWS), the suite positively asserts that `session.status: SCAN_QR_CODE` normalizes to `connection: DISCONNECTED` (never fabricating a `qr` webhook event) **and** that `sessionLifecycle.readQr()` returns a valid `QrChallenge` with non-empty `qrData`.
2. **Definitive vs conservative uncertain `FAILED` (`supportsDefinitiveDeliveryFailure?: boolean`, default `true`):** For providers without verifiable terminal failure codes (WAHA/GOWS `ack: -1` / `ERROR`), the suite positively asserts that both `normalizeEvent()` and `recoverStatus()` classify failure signals as `{ state: 'FAILED', failureEvidence: 'uncertain' }` and never promote insufficient evidence to `'definitive'`.

## Execution increments

- [x] **I1:** Branch `feat/112-waha-gows-adapter` from `origin/develop` (`b230997`), active ExecPlan, `waha-pinning.ts`, `waha-config.ts`, `MessagingPresencePort` + deterministic double + unit & boundary tests.
- [x] **I2:** `adapters/in/webhook/waha-webhook-verifier.ts` (HMAC-SHA512 + bounded rotation + size cap + single parse) and `adapters/in/webhook/waha-event-normalizer.ts` (pure normalization, `@lid`/E.164, strict `providerSentAt`, contradictory authorship, `SCAN_QR_CODE` without fabricating QR payloads, `ack: -1` conservative `uncertain`) + unit tests.
- [x] **I3:** `adapters/out/waha/waha-http.client.ts`, `waha-messaging-transport.adapter.ts`, `waha-session-lifecycle.adapter.ts`, `waha-presence.adapter.ts`, `adapters/out/waha/index.ts` (no `MessagingModule`) + unit tests.
- [x] **I4 (complete with Decision C-A):**
  - [x] Simulated-HTTP end-to-end integration tests (`apps/api/test/messaging/waha-adapter.http-integration.spec.ts`).
  - [x] Explicit harness capability variants (`qrDeliveryMode: 'pull_only'`, `supportsDefinitiveDeliveryFailure: false`) in `apps/api/test/conformance/messaging-transport.conformance.ts` and `apps/api/test/conformance/waha-transport.conformance.spec.ts`.
- [x] **I5:** `infra/docker-compose.waha-qual.yml`, `apps/api/test/qualification/{waha-webhook-receiver.ts,waha-webhook-receiver.spec.ts,waha-live-qualification.runner.ts,README.md}`, offline validations (Node `24.23.0` & Node `26.13.1`), pinned Docker `amd64` image pull/verification, independent review (`PASS_WITH_MINOR_NOTES`), and minor fixes applied + revalidated.
- [x] **Mandatory checkpoint (APPROVED 2026-12-08):** 10-point Pre-WhatsApp Checkpoint report approved by project owner; explicit authorization granted for live `I6` (`INT-Q-05`) and `I7` using authorized OnflowLabs test accounts (Number A for WAHA, Number B as test client counterparty) with local-only commits.
- [ ] **I6 (in progress):** Live `INT-Q-05` qualification against pinned WAHA/GOWS with authorized OnflowLabs test accounts.
- [ ] **I7 (gated):** Sanitized qualification report (`docs/references/waha-gows-qualification-report.md`), final validation, independent review, and ExecPlan archival if criteria are met.

## Validation log

### Node `v24.23.0` (project `.nvmrc` baseline `24`)

- `pnpm --filter @agendoxa/api test`: passed (**27 test files, 257 tests**, including `waha-transport.conformance.spec.ts` [23], `messaging-transport.conformance.spec.ts` [53], `src/module-graph.spec.ts` [8], `waha-config.spec.ts` [5], `messaging-presence.double.spec.ts` [3], `waha-webhook-verifier.spec.ts` [5], `waha-event-normalizer.spec.ts` [6], `waha-http.client.spec.ts` [5], `waha-presence.adapter.spec.ts` [2], `waha-adapter.http-integration.spec.ts` [5], and `waha-webhook-receiver.spec.ts` [1]).
- `pnpm --filter @agendoxa/api lint` (`oxlint --type-aware --deny-warnings src/ test/`): passed (**0 warnings, 0 errors** on 85 files).
- `pnpm --filter @agendoxa/api typecheck` (`tsc --noEmit`): passed.
- `pnpm --filter @agendoxa/api build` (`nest build`): passed; verified `apps/api/dist/` contains **0** files matching `test|doubles|conformance|qualification|spec|fixture`.
- `pnpm format:check` & `git diff --check`: passed.

### Node `v26.13.1` (default host runtime)

- `pnpm --filter @agendoxa/shared build` & `pnpm --filter @agendoxa/database build`: passed.
- `pnpm --filter @agendoxa/api test`: passed (**27 test files, 257 tests**; previous pre-C-A baseline was 26 files / 233 tests -> +23 WAHA conformance tests + 1 mid-body timeout regression test = +24 tests).
- `pnpm --filter @agendoxa/api lint`, `typecheck`, `build`, `pnpm format:check`, `git diff --check`: passed.

### Docker & image pinning verification (no containers started, no WhatsApp linked)

- `docker compose -f infra/docker-compose.waha-qual.yml --profile waha-qual config --quiet`: passed (`exit 0`).
- `docker pull --platform linux/amd64 devlikeapro/waha@sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76`: succeeded; `docker image inspect` confirmed `Os/Architecture: linux/amd64` and `RepoDigests: ["devlikeapro/waha@sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76"]`.
- Docker Engine: `29.9.3 (linux/x86_64)`; **0** WAHA containers running.

### Independent review (`msg03-reviewer`, `gemini-4-neon-medium`)

- **Verdict:** `PASS_WITH_MINOR_NOTES` (0 Blockers, 0 Majors, 2 Minors, 1 Doc Note).
- **Fixes applied & revalidated:**
  1. Separated `await response.text()` from `JSON.parse()` in `waha-http.client.ts` so mid-body timeouts/socket drops return `{ kind: 'network_error', failure }` instead of `invalid_response` + added regression test in `waha-http.client.spec.ts`.
  2. Added `.catch(...)` error boundary around `handleRequest` in `waha-webhook-receiver.ts` and wrapped `receiver.stop()` in `try/finally` in `waha-live-qualification.runner.ts`.
  3. Updated this validation log with final post-C-A and post-review counts.

### Partial live `INT-Q-05` evidence captured (2026-12-08) & normalizer fixes (2026-12-09)

- **Confirmed live (sanitized):**
  - **Q1:** `2026.11.1` + `GOWS` pinned `amd64` digest verified.
  - **Q2:** Real HMAC-SHA512 signed webhooks accepted; unsigned (`401`), tampered (`401`), and oversized (`413`) rejected.
  - **Q3 (`@lid`):** Inbound customer arrived as `@lid` in `payload.from` (with `@s.whatsapp.net` only in `_data.Info.SenderAlt`); normalizer preserved `@lid` without fabricating `verifiedPhoneE164`.
  - **Q5 (timestamps):** Valid UTC `providerSentAt`, measured skew `+186 ms`.
  - **Q6 (acks):** Real `sendText` -> `accepted`, `message.ack` `2 (DEVICE)` -> `DELIVERED` (+502 ms), `3 (READ)` -> `READ` (+6.2 s).
  - **Q7 (pre-restart `recoverStatus`):** `GET /api/{session}/chats/{chatId}/messages/{messageId}?downloadMedia=false` returned `200 OK` -> `known: DELIVERED`.
  - **Q8 (out-of-order ack observed):** Late `ack: 2 (DEVICE)` arrived 11 minutes after `READ` (`outOfOrderDetected: true`), confirming the need for monotonic delivery state in MSG-05.
  - **Q11 (API call side):** `markRead`, `startTyping`, and `stopTyping` returned `applied` on `@lid` (visual/push-notification confirmation deferred to final manual checklist).
- **Two live normalizer defects fixed with sanitized regression tests (`waha-event-normalizer.ts` / `waha-event-normalizer.spec.ts`):**
  1. `fromMe: false` + `source: "app"` (observed on real WAHA/GOWS inbound customer messages) now normalizes to `INBOUND / CUSTOMER`, while contradictory `fromMe: false` + `source: "api"` (or `_data.Info.IsFromMe: true`) stays indeterminate (`OUTBOUND / UNRESOLVED`).
  2. `fromMe: true` with `payload.to: null` (observed on real WAHA/GOWS outbound `message.any` echoes) now resolves counterparty JID from `_data.Info.Chat` / `payload.from` when distinct from own session JID (`envelope.me`), rejecting own-JID-only payloads (`missing_stable_identity`) and non-individual chats (`unsupported_event`).
- **Completed live manual qualification session (2026-12-09, sanitized zero-PII evidence recorded; `capabilities.nativeHumanDetection` promoted to `'qualified'` with explicit product approval):**
  - **Q4 (PASS — 31 real alternating turns across all 4 origins):** 18 `CUSTOMER` (`fromMe: false`, `source: "app"`, mobile + Web + media), 5 native business mobile (`fromMe: true`, `source: "app"`, `device: 0`), 4 native business WhatsApp Web (`fromMe: true`, `source: "app"`, `device: 1`), and 4 `CRM_MANUAL` (`fromMe: true`, `source: "api"`, `device: 3`, 100% `api_echo` correlated to `READ` with zero duplicates). Ambiguity rate: **0/31 (0.0%)**; false positives: **0/22 (0.0%)**; false negatives: **0/9 (0.0%)**; native timed handoff activated/extended cleanly.
  - **Q9 (PASS — live media + bounded download):** 2 real `image/jpeg` (`268,949 B` & `61,075 B`, magic `ffd8ffe0`) and 1 real `application/pdf` (`136,419 B`, magic `25504446`) persisted and downloaded via `WahaMessagingTransportAdapter.readMessageMedia()`, with strict `maxBytes` enforcement (`payload_too_large`). Live defect found and fixed (`cfc9b00`): on `404` after WAHA's 180 s `WHATSAPP_FILES_LIFETIME` expiry, `readMessageMedia()` now re-hydrates once via `?downloadMedia=true` while preserving session/filename/linkage checks and byte caps (regression test added).
  - **Q11 (PASS — live API + visual/push):** `sendSeen`, `startTyping`, `stopTyping` returned `201 Created`; visual double blue ticks, typing indicator, WhatsApp Web audio, and linked phone push notifications confirmed without WAHA interference.
  - **Q7 / Q8 / Q10 post-restart (PASS):** `docker restart` reconnected WAHA session to `WORKING` in 14 s without re-scanning QR (`DB status: CONNECTED`), `0` duplicate/history-sync messages (`36 -> 36`), post-restart `recoverStatus()` returned `known: READ` for both `AI_REPLY` and `CRM_MANUAL`, and subsequent inbound message produced batch #2 + 1 `AI_REPLY`.
  - **Live QR defect found and fixed (`382f0d9`):** `WahaSessionLifecycleAdapter.ensureInstance()` now compares existing `config.webhooks` (URL, events, constant-time HMAC key) before calling `PUT /api/sessions/:session` so WAHA/GOWS does not stop/restart an active `SCAN_QR_CODE` or `WORKING` session into `STARTING` (using `POST /start` for `STOPPED`/`FAILED` and `PUT` only on drift/secret rotation; regression test added).
