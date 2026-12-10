# MSG-03 to MSG-07 · End-to-End Messaging Lane ExecPlan

> **Issues:** [MSG-02 #111](https://github.com/nanonoir/Agendoxa/issues/111) (reconciliation), [MSG-03 #112](https://github.com/nanonoir/Agendoxa/issues/112), [MSG-04 #113](https://github.com/nanonoir/Agendoxa/issues/113), [MSG-05 #114](https://github.com/nanonoir/Agendoxa/issues/114), [MSG-06 #115](https://github.com/nanonoir/Agendoxa/issues/115), [MSG-07 #116](https://github.com/nanonoir/Agendoxa/issues/116).
> **Lane:** Carril B (Mensajería · EPIC-13 #79).
> **Status:** Active — unified autonomous execution plan preserving traceability with [MSG-03 ExecPlan](./msg-03-waha-gows-adapter-and-qualification.md).
> **Delivery policy:** Local branches and local commits only (no `git push`, no PR creation, no merge until explicit final user authorization). Each stacked branch targets <= 2,000 manual lines (code + tests + docs).

## 1. Reconciliation Summary (2026-12-09)

- Reconciled `feat/112-waha-gows-adapter` with `origin/develop` (`ae3cc44`) via clean merge with zero conflicts and zero history rewriting, preserving all 7 existing MSG-03 commits and the approved Pre-WhatsApp Checkpoint record.
- **ADR ratification:** Both [ADR-0002](../../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md) and [ADR-0003](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md) are `Accepted` (2026-12-08). `MSG-02` (`MessagingTransportPort`, `MessagingSessionLifecyclePort`, `MessagingPresencePort`) matches both accepted ADRs with zero breaking contract changes.
- **Dependency reality audit on `origin/develop`:**
  - **Real and reused:** `JOB-01` (`platform/jobs`: `SchedulerPort`, `PgBossSchedulerAdapter`, `PgBossWorkerService`, `DeterministicSchedulerDouble`, `conversation.group.v1`, `conversation.batch-ready.v1`, `conversation.ai-return.v1`), `AGT-01/02` (`modules/agent`: `ConversationRuntimeFacade`, `DurableConversationRuntime`, `ExecutionCheckpointSaver`, `CentralizedCustomerToolExecutor`, `CustomerAuthorityResolver`), `TenantsModule` (`DrizzleTransactionRunner` + `TenantGuard`), `IdentityModule` (`user_sessions`, `tenant_memberships`, `roles`, `role_permissions`, `permissions`), and `packages/database` (`tenants`, `resources`, `customers`, `bookings`).
  - **Not yet implemented as API modules (narrow ports + replaceable adapters supplied cleanly):**
    - `IAM-02` (#81): `platform/context` defines `TenantContext` and `PermissionChecker`, but no production HTTP resolver or Drizzle `PermissionChecker` exists yet. Messaging controllers inject `MESSAGING_REQUEST_CONTEXT` and `PERMISSION_CHECKER`, with a real PostgreSQL-backed session/RBAC adapter reading `user_sessions`/`tenant_memberships`/`roles`/`role_permissions`/`permissions` ready to be swapped when IAM-02 lands.
    - `CLI-01` (#96): `customers` table exists in PostgreSQL, no `CustomersModule` exists yet. Messaging injects `CUSTOMER_IDENTITY_PORT` backed by a real Drizzle adapter implementing T-2 (`verifiedPhoneE164` unification within tenant, never merging by display name, isolated customers when phone is absent).
    - `AUD-01` (#87): No `audit_events` table or `AuditModule` exists yet. Messaging injects `MESSAGING_AUDIT_WRITER` invoked **inside the initiating tenant-locked transaction** (`INV-AUD-01`) with a structured no-op default and transactional test/runtime adapter so `AUD-01` plugs in with zero business-logic edits.
    - `NOT-01` (#117): Out of scope for messaging transport per `ADR-0002`/`ADR-0003` (internal CRM notices project from committed automatic booking results, never from transport events or reply suppression).
    - Real LLM provider (`AGT-03`): `AgentModule` runs `ScriptedModel`; messaging integrates cleanly against `ConversationRuntimePort` and `DurableConversationRuntime` without coupling to any LLM provider.

## 2. Unified Architecture & Technical Decisions (Level 1 Internal)

### 2.1 Module Graph & Layer Boundaries (`MOD-DM-07`)
- `MessagingModule` (`apps/api/src/modules/messaging/messaging.module.ts`) imports ONLY `DatabaseModule`, `JobsModule` (platform modules), and `TenantsModule` (business module). Registered in `allowedImports` as `MessagingModule: ['TenantsModule']` and in `AppModule`.
- `MessagingModule` **never** imports `AgentModule`, `BookingsModule`, or `workflows`.
- Cross-module orchestration between `MessagingModule` and `AgentModule` (`conversation.batch-ready.v1` consumer, `MessagingAuthorityAdapter` implementing `CustomerAuthorityResolver`, `ArtifactProducer` persisting drafts/summaries, and `escalateToHuman` facade) lives in `apps/api/src/workflows/messaging/` (`MessagingAgentWorkflowModule`), keeping the NestJS module graph strictly acyclic with zero `forwardRef`.

### 2.2 Persistence Schema (`packages/database/src/schema/messaging.ts` · Migration `0009_messaging-core.sql`)
Designed once from MSG-04 to serve MSG-04, MSG-05, MSG-06, and MSG-07 without schema rework:
1. **`channel_connections`**: tenant-owned, `label` (1..80 trimmed), `provider` (`WAHA`), `provider_instance_key`, `phone_number` (E.164), `scope_kind` (`GENERAL | RESOURCES`), `lifecycle` (`ACTIVE | PAUSED | RETIRED`), `connection_status` (`CONNECTED | AWAITING_QR | DISCONNECTED | FAILED`), `last_error_code`, `is_public`, `ai_enabled`, `handoff_preset_minutes` (`15 | 30 | 60`, default `30`), `ambiguity_suspension_enabled` (default `true`), `webhook_credential_ref`, timestamps.
   - Global installation-wide partial unique indexes `WHERE lifecycle IN ('ACTIVE', 'PAUSED')` on `(phone_number)` and `(provider, provider_instance_key)`. `RETIRED` frees both immediately while preserving history and retired-binding detection.
2. **`channel_connection_resources`**: `(tenant_id, connection_id, resource_id)` with composite same-tenant FKs to `channel_connections` and `resources`.
3. **`channel_connection_credentials`**: server-only encrypted webhook HMAC secret storage (`active_secret_encrypted`, optional `previous_secret_encrypted` + mandatory `previous_secret_expires_at` check) using AES-256-GCM envelope encryption. Never exposed in DTOs, logs, or checkpoints.
4. **`channel_external_identities`**: `(tenant_id, connection_id, provider, external_sender_id, verified_phone_e164?, customer_id?)`, unique `(connection_id, external_sender_id)`. Enforces T-2 sender scoping and optional phone.
5. **`conversations`**: keyed by `(connection_id, external_sender_id)`, linked to `external_identity_id` and nullable `customer_id`; carries independent handoff state (`control_mode: AI | HUMAN`, `handoff_kind: NONE | TIMED | INDEFINITE`, `handoff_expires_at`, `handoff_generation`, `taken_over_by_membership_id`, `last_human_reply_at`, `last_handback_at`), independent ambiguity state (`ambiguity_suspended`, `ambiguity_suspended_at`, `ambiguity_reason`), escalation metadata, `control_revision`, batching cursor (`inbound_generation`, `group_job_id`, `ai_return_job_id`, `active_batch_id`), and `last_message_at`.
6. **`messages`**: durable persisted messages (`direction`, `author_kind: CUSTOMER | AI | HUMAN | AMBIGUOUS | UNRESOLVED | SYSTEM`, `technical_origin`, `authorship_evidence`, `author_membership_id`, `provider_message_id`, `quoted_provider_message_id`, `content_kind`, `body`, `media_ref`, `declared_mime_type`, `provider_content_type`, `provider_sent_at`, `received_at`, `timeliness_instant`, `timeliness_basis`, `occurred_at`, `eligible_for_ai`, `batch_id`). Partial unique index `(connection_id, provider_message_id) WHERE provider_message_id IS NOT NULL` for strict intake deduplication and echo correlation.
7. **`conversation_batches`**: durable 5s-grouped batches (`conversation_id`, `inbound_generation` unique, `control_revision`, `message_ids`, `status`, `draft_id`, `draft_text`, `summary_id`, `failure_code`, `deadline_at`).
8. **`outbound_dispatches`**: separates dispatch authorization/suppression from transport outcomes (`dispatch_id` PK, `source_kind: AI_REPLY | CRM_MANUAL`, `author_membership_id`, `attempt_id` unique, `correlation_ref` unique, `authorization_revision`, `dispatch_status: PENDING_SEND | SUBMITTING | ACCEPTED | DELIVERED | READ | REJECTED | FAILED_DEFINITIVE | FAILED_UNCERTAIN | UNKNOWN | SUPPRESSED`, `suppression_reason`, `rejection_code`, `provider_message_id`, `needs_attention`, `delivery_contradiction`, `idempotency_key`).

### 2.3 Durable Jobs (`JOB-01` / `pg-boss`)
- Reuse existing `conversation.group.v1` (5s quiet-window debounce), `conversation.batch-ready.v1` (agent turn), and `conversation.ai-return.v1` (timed handoff expiry).
- Add two additive external-send job kinds to `JOB_KINDS` and `EXTERNAL_SEND_KINDS` (`retryLimit: 0`, zero blind retries):
  - `conversation.reply-dispatch.v1`
  - `conversation.status-recovery.v1`
- Register all handlers + a startup/periodic `MessagingReconciliationRunner` in `PgBossWorkerService` during `onModuleInit`.

### 2.4 HTTP & Shared Contracts (`@agendoxa/shared` + OpenAPI)
- Webhook ingress: `POST /api/v1/webhooks/waha/:connectionId` (raw body preserved in `configureHttp`, HMAC-SHA512 verified against connection's bounded encrypted credential before JSON parsing; never trusts body fields; `200` on persisted/deduped/ignored, `400`/`413` invalid/oversized, `401` invalid credentials/unknown connection, `503` persistence failure).
- Private CRM endpoints under `/api/v1/tenants/:tenantId`:
  - **MSG-04 (`CFG-06`):** `GET/POST /channel-connections`, `GET/PATCH /channel-connections/:connectionId`, `POST /channel-connections/:connectionId/{pause,resume,retire,qr,rotate-webhook-secret}` + `GET /public/businesses/:slug/whatsapp-links` (and composable `PublicWhatsappLinksReader` for `WEB-01`).
  - **MSG-06 (`OPE-05`):** `GET /conversations` (cursor pagination), `GET /conversations/:conversationId`, `GET /conversations/:conversationId/messages` (cursor pagination), `POST /conversations/:conversationId/messages` (CRM manual send with `Idempotency-Key` and dispatch status).
  - **MSG-07 (`CFG-06`, `OPE-05`):** `GET/PUT /settings/ai`, `PATCH /channel-connections/:connectionId/controls` (`aiEnabled`, `handoffPresetMinutes`, `ambiguitySuspensionEnabled`), `POST /conversations/:conversationId/takeover` (`INDEFINITE` or `TIMED`), `POST /conversations/:conversationId/handback`, `POST /conversations/:conversationId/ambiguity/clear`.

### 2.5 Two-Phase Linearization, Suppression & Handoff Invariants (`ADR-0003`)
- Zero DB transactions held across WAHA HTTP calls or LangGraph inference.
- Pre-submit TX1 atomically rechecks all independent controls; if blocked on an AI reply -> permanently marks `SUPPRESSED` (never revived on handback/re-enable); otherwise marks `SUBMITTING` and commits before calling `transport.sendText`.
- Post-submit TX2 records `accepted` (with `providerMessageId`), `rejected`, or `unknown` (with `needsAttention = true` + transactional enqueue of `conversation.status-recovery.v1`).
- Monotonic delivery rank (`ACCEPTED < DELIVERED < READ`); out-of-order lower acks never downgrade; contradictions with `FAILED_*` set `deliveryContradiction = true, needsAttention = true` without triggering resends.
- Timed handoff deadline extends on new confirmed `HUMAN` replies using current preset (preset changes never mutate an active deadline); duplicates never double-extend; late events (`<= lastHandbackAt`) never overwrite manual handback; indefinite takeover never converts to timed.
- Ambiguity suspension blocks automatic WhatsApp communication only, never starts/extends human timer, never blocks already-admitted mutations or CRM manual sends, and releases only by authorized review/handback.
- `capabilities.nativeHumanDetection` remains `'unqualified'` until live Q4 evidence is approved by the user.

## 3. Stacked Branch Delivery Inventory

| Step | Local Branch | Ticket | Scope |
|---|---|---|---|
| 1 | `feat/112-waha-gows-adapter` | MSG-02/03 | Unified ExecPlan, normalizer fixes #1 & #2 + sanitized live-evidence regression tests, MSG-03 checkpoint doc update |
| 2 | `feat/113a-messaging-schema-contracts` | MSG-04 | `packages/database` 8-table messaging schema + migration `0009_messaging-core.sql` (reconciled on top of `origin/develop`'s `0008_booking-policy-deposit-rule.sql`), PostgreSQL integration tests, `@agendoxa/shared` messaging contracts + fixtures |
| 3 | `feat/113b-messaging-connections-core` | MSG-04 | Domain errors, AES-256-GCM credential cipher, Drizzle connection/identity/webhook-secret repositories |
| 4 | `feat/113c-messaging-connections-api` | MSG-04 | `ChannelConnectionsService`, HTTP controllers (`CFG-06`, `WEB-01`), `MessagingModule`, `AppModule` & module-graph wiring, PostgreSQL integration suite |
| 5 | `feat/114a-messaging-intake-persistence` | MSG-05 | `JOB-01` external-send job kinds, raw-body capture, monotonic delivery-state engine, Drizzle intake/dispatch repository |
| 6 | `feat/114b-messaging-intake-dispatch` | MSG-05 | `WebhookIntakeService`, `OutboundDispatchService` (two-phase non-transactional send, echo correlation, uncertain recovery), `WahaWebhookController` |
| 7 | `feat/114c-messaging-durable-worker` | MSG-05 | `MessagingWorkerService` (`pg-boss` handlers + restart reconciler) and real PostgreSQL 18 + `pg-boss` durable intake integration suite |
| 8 | `feat/115-messaging-conversations-api` | MSG-06 | Keyset cursor conversations inbox & message history, manual CRM send with `Idempotency-Key` & originating-connection enforcement, PostgreSQL integration suite |
| 9 | `feat/116a-messaging-handoff-controls` | MSG-07 | `HandoffControlsService` & `HandoffControlsController` (global AI, per-connection controls, timed/indefinite takeover, handback, ambiguity clearance, `escalateToHuman`) |
| 10 | `feat/116b-messaging-agent-orchestration` | MSG-07 | `MessagingAgentWorkflowModule`, `MessagingAuthorityAdapter` (`AGT-02`), `ConversationOrchestrationService`, real PostgreSQL + `pg-boss` + `CentralizedCustomerToolExecutor` integration suite, OpenAPI (`messaging-api.openapi.yaml`) |
| 11 | `fix/116-messaging-review-remediation` | MSG-03..07 | Independent review remediation (all 3 blockers, 5 majors, 7 minors fixed) + PG18/`pg-boss` regression suite (`messaging-review-regressions.integration-spec.ts`) |
| 12 | `chore/116-messaging-validation-kit` | Validation Kit + Live Fixes | Reproducible local validation bootstrap script, local test harness UI, sanitized evidence capture, unified manual validation checklist (`M-01..M-09` all PASS live), and live WAHA QR/media fixes (`382f0d9`, `cfc9b00`) with regression tests |

## 4. Verification & Independent Review Status

- **Reconciliation with `origin/develop` (`1392549`):** Clean forward-merges propagated across all 12 chained branches without rewriting history; messaging migration rechained as `0009_messaging-core.sql` over develop's `0008_booking-policy-deposit-rule` (`1392549`; journal `idx` 9, snapshot `prevId` and `when` regenerated with drizzle-kit, `pnpm db:check` passes; upgrade test starts from the populated 0000..0008 chain); `problem-details.filter.ts` preserves both `RequestValidationException` and `DomainProblemException`.
- **First independent review:** 15 findings (3 blockers, 5 majors, 7 minors) remediated in `fix/116-messaging-review-remediation` with dedicated PostgreSQL 18 + `pg-boss` regression tests.
- **Unified live manual validation (`M-01`..`M-09`, 2026-12-09):** All 9 steps **PASS** with zero-PII sanitized evidence (`M-01` QR/WEB-01, `M-02/Q4` 31 real turns with 0% ambiguity / 0% FP / 0% FN, `M-03/Q9` 2 JPEG + 1 PDF + `maxBytes`, `M-04/Q11` visual + push, `M-05` 5s batch + 1 AI reply, `M-06` 15m takeover + permanent suppression after handback, `M-07` indefinite takeover + global AI independence + paused connection hiding WEB-01, `M-08/Q7/Q8/Q10` post-restart reconnect in 14s without QR + `recoverStatus: READ` + 0 duplicates + post-restart AI reply, `M-09` retire preserving history & freeing number). `capabilities.nativeHumanDetection` promoted to `'qualified'` upon explicit user approval (2026-12-09).
- OpenAPI contract for `CFG-06`, `WEB-01`, and `OPE-05`: [messaging-api.openapi.yaml](../../design-docs/messaging-api.openapi.yaml).
