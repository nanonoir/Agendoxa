# WhatsApp contact names for addressing and the CRM

## Objective

Customers without a CRM name are greeted and listed by their WhatsApp name. Today every one shows "sin nombre registrado".

Completion criteria:
- The CRM inbox and customer detail show "WhatsApp: {name} (agendado|apodo)" when the customer has no CRM `full_name`.
- Luna receives that name as untrusted data with its source and may use it naturally.
- The owner's WhatsApp and CRM test on Onflow Local shows the name. This is the functional acceptance.

## Context

- Product rule: [BR-CLI-01](../../product-specs/uc-03/business-rules.md) and [INV-CAN-01](../../product-specs/uc-03/invariants.md). A display name is never identity, never a full name and never a customer link.
- Sender identity: `channel_external_identities` ([schema](../../../packages/database/src/schema/messaging.ts)). It is upserted by intake in [the connection repository](../../../apps/api/src/modules/messaging/adapters/out/persistence/drizzle-channel-connection.repository.ts).
- Webhook normalizer: [waha-event-normalizer.ts](../../../apps/api/src/modules/messaging/adapters/in/webhook/waha-event-normalizer.ts).
- WAHA session config: [waha-session-lifecycle.adapter.ts](../../../apps/api/src/modules/messaging/adapters/out/waha/waha-session-lifecycle.adapter.ts). `gows.storage.contacts` is currently `false`, per ND-5A in the [MSG-03 plan](msg-03-waha-gows-adapter-and-qualification.md).
- Agent context: [agent-history-loader.ts](../../../apps/api/src/workflows/messaging/agent-history-loader.ts) and the "Quien escribe" line in [dialogue-view.ts](../../../apps/api/src/modules/agent/models/dialogue-view.ts).
- CRM fallback label: [inbox-copy.ts](../../../apps/web/src/app/crm/[tenantId]/inbox/inbox-copy.ts).

Verified on local WAHA `gows-2026.11.1` (2026-12-18, read-only, no data printed):
- Inbound GOWS messages carry `_data.Info.PushName`.
- `GET /api/contacts?contactId=…&session=…` fails with `storage disabled: contacts`, for both `@lid` and `@s.whatsapp.net` ids.
- `GET /api/{session}/lids/{lid}` resolves a LID to its phone JID.
- WAHA docs: `PUT /api/sessions/{session}` stops and restarts a running session with the new config. A restart keeps authentication; only logout erases it.

## Scope

Included:
1. **Spec precision (owner-approved 2026-12-18).**
   - The WhatsApp profile name ("apodo", `PUSH_NAME`) or the business phone's saved contact name ("agendado", `ADDRESS_BOOK`) may be used to address the person and to show in the CRM.
   - It is never identity, never `customers.full_name`, never used to merge or link, and never authorization.
   - Also update the T-2 references and the ERD.
2. **ND-5A change (owner-approved).** GOWS sessions store contacts (`storage.contacts: true`).
   - Privacy effect: WAHA keeps the business phone's contact list. Agendoxa copies only the name of senders who wrote to that connection.
   - Existing sessions get the config through the existing drift-sync path, with one `PUT`, which means one restart.
3. **Schema.** On `channel_external_identities`, add:
   - `display_name`: nullable, sanitized, bounded length;
   - `display_name_source`: `ADDRESS_BOOK | PUSH_NAME`, required together with the name;
   - `display_name_updated_at`.

   `customers.full_name` is untouched.
4. **Push name.**
   - The normalizer extracts `PushName` from customer inbound messages only and sanitizes it: no control or format characters, collapsed whitespace, length cap, empty becomes absent.
   - Intake stores it. It never overwrites an `ADDRESS_BOOK` name.
5. **Saved name.**
   - A background job (pg-boss) asks WAHA for the contact's `name`, resolving `@lid` to the phone JID when needed.
   - It runs when a new sender appears and then periodically, only for identities that wrote.
   - It never runs inside intake. Failures keep the push name.
6. **Display priority:** CRM `full_name`, then the saved name, then the push name, then "sin nombre".
7. **Luna** gets a phrase such as «figura en WhatsApp como "Nahuel" (apodo)» as untrusted data, never as an instruction. It uses the name naturally, not in every message.
8. **CRM** shows the name and its source in the inbox and the customer detail when there is no CRM name.
9. **Deletion.**
   - No erasure exists today: requests are only recorded.
   - Names are not stored or shown for a customer whose deletion was executed.
   - Future erasure must clear them; this is recorded in the spec and the debt tracker.

Excluded:
- Production changes, and the other local connection ("Doxa Local").
- Using names for identity or for linking.
- Model changes.
- The evaluation dataset and harness.

## Execution plan

1. Spec and design docs.
2. Migration and schema, then database checks.
3. Normalizer and intake persistence, with tests.
4. WAHA contact lookup port and adapter, the job and its scheduling, with tests.
5. Session config `storage.contacts` and drift detection, with tests.
6. Agent context and prompt line, with tests.
7. CRM read models and UI.
8. Local activation with the owner:
   - build, migrate the local DB, restart the API;
   - verify Onflow Local is WORKING;
   - one config sync (restart), then verify WORKING again;
   - check the contact count. Only if the address book did not arrive does the owner re-link from the phone and scan the CRM QR;
   - verify names in the CRM.

## Progress

- [x] 1–7 implementation (uncommitted on the working tree, 2026-12-18)
- [x] 8 local activation (2026-12-18). Done in this order:
  1. **Build and migrate.** `pnpm build`. Migration 0029 was applied to the local DB as the schema owner, recorded in `drizzle.__drizzle_migrations` with the hash Drizzle computes. The runtime role cannot create the `drizzle` schema, which is expected least privilege.
  2. **API restart.** Restarted with `node .runtime/doxa-local/start.mjs`.
  3. **Re-link instead of a separate restart.** The contacts-storage drift sync runs only inside `ensureInstance`, which is reached by a QR request or a secret rotation, not at startup. So the owner unlinked Onflow Local and re-linked it from the CRM, which applied the config and paired in one interruption.
  4. **WAHA after re-link.** WORKING on GOWS with `storage.contacts: true`. The webhook (HMAC, `message.any,message.ack,session.status`) is delivering with HTTP 200. The contact list synced: 305 contacts, 206 with a saved name.
  5. **Saved-name lookup.** The owner's identity had been checked at startup, while storage was still disabled. Its `saved_name_checked_at` was reset in the local DB, and the next refresh stored an `ADDRESS_BOOK` name.
  6. **Final state.** No errors or warnings in the API logs. Onflow Local is CONNECTED with AI on, and the model is unchanged (GPT-6 Luna, low).
  - Follow-up: a re-link does not trigger an early refresh. Names wait up to the 12 h interval unless the sender is new. Recorded as debt in TD-23.
- [ ] Owner acceptance

## Decisions

- Push name is the fallback for the saved name; the CRM name always wins (owner, 2026-12-18).
- Names are shown in the CRM (owner, 2026-12-18).
- Contacts storage is enabled; restarting and re-linking Onflow Local is approved by the owner (2026-12-18).

## Validation

Steps 1–7 (focused, 2026-12-18; never against the local dev DB, WAHA or OpenAI):

- `pnpm --filter @agendoxa/database db:generate --name msg-contact-names` (migration `0029_msg-contact-names.sql`) and `pnpm db:check`.
- Isolated PostgreSQL: `pnpm test:db` (167 tests) and `test/messaging-durable-intake.integration-spec.ts` (11 tests, including push name persistence, saved-name precedence and no name for an EXECUTED customer). `messaging-conversations`, `messaging-connections` and `private-crm` integration specs also pass.
- Unit: contact names, normalizer, WAHA adapter and agent history specs; `src/modules/agent`, `src/workflows/messaging`, `src/platform/jobs`.
- Lint and typecheck: API, database, shared, web.

Design: job `contact.name-lookup.v1` (generation `initial` on a new customer sender, enqueued after the intake commit, best effort; `refresh-<12h window>` from the periodic reconciler `contact-name-refresh`, batch 25, per-process scan gap 15 min). The lookup clock is its own column, `saved_name_checked_at`: a lookup always sets it, push-name writes never touch it, and the refresh selects and orders by it (NULLS FIRST). `display_name_updated_at` only moves when the name or its source changes, so a sender who writes often (a pre-existing one with no `initial` lookup) is still looked up. Drift: only an explicit `gows.storage.contacts === false` triggers the single session `PUT`.

## Final implementation outcome

Pending.
