# WAHA 2026.11.1 / GOWS Live Technical Qualification Report (`INT-Q-05`)

> **Status:** Complete sanitized live evidence captured (`2026-12-08` & `2026-12-09`) on non-commercial authorized test devices only.
> **Product Gate:** `capabilities.nativeHumanDetection` **promoted to `'qualified'`** in [waha-messaging-transport.adapter.ts](../../apps/api/src/modules/messaging/adapters/out/waha/waha-messaging-transport.adapter.ts) following live **Q4 PASS** (`31/31` real turns, `0%` ambiguity/FP/FN) and explicit product approval (`2026-12-09`).
> **Privacy & Security:** Zero PII, zero phone numbers, zero raw tokens, zero customer numbers, and zero commercial operations enabled.

---

## 1. Qualified Target Runtime

- **Image & pinned digest (D1-A):** `devlikeapro/waha@sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76` (`linux/amd64`, WAHA `2026.11.1`, engine `GOWS`).
- **Deployment topology (ADR-0002):** Private localhost/private-network container (`127.0.0.1:3100`), Swagger & Dashboard disabled, non-individual feeds ignored (`status`, `groups`, `channels`), `gows.storage.messages = true` only.
- **Webhook authentication:** Per-connection callback URL (`/api/v1/webhooks/waha/:connectionId`), raw-body HMAC-SHA512 verified in constant time before JSON parsing.

---

## 2. Qualification Matrix (`Q1`–`Q11` + End-to-End `M-01`–`M-09`)

| Probe | Scope | Result | Sanitized Evidence Summary |
|---|---|---|---|
| **Q1** | Pinned `2026.11.1` / `GOWS` digest & runtime | **PASS** | Verified `/api/version` (`2026.11.1` / `GOWS`) and `RepoDigests` match. |
| **Q2** | Webhook HMAC-SHA512 & size guard | **PASS** | Valid signed webhooks accepted (`200`); unsigned (`401`), tampered (`401`), oversized (`413`) rejected. |
| **Q3** | `@lid` privacy identity preservation | **PASS** | `@lid` preserved as `externalSenderId` without fabricating `verifiedPhoneE164`. |
| **Q4** | Native human detection vs CRM/API echoes (`>= 20` turns) | **PASS (Technical; gate pending explicit approval)** | **31 real alternating turns**: 18 `CUSTOMER` (`fromMe:false`, `source:"app"`), 5 native business mobile (`fromMe:true`, `source:"app"`, `device:0`), 4 native business WhatsApp Web (`fromMe:true`, `source:"app"`, `device:1`), 4 `CRM_MANUAL` (`fromMe:true`, `source:"api"`, `device:3`, 100% correlated to `READ`, 0 duplicates). Ambiguity rate **0/31 (0.0%)**, false positives **0/22 (0.0%)**, false negatives **0/9 (0.0%)**. |
| **Q5** | Timestamps & clock skew | **PASS** | Valid UTC `providerSentAt` observed; measured skew `+186 ms`. |
| **Q6** | Outbound send & delivery acks | **PASS** | Monotonic progression `ACCEPTED -> DELIVERED -> READ` verified on both `CRM_MANUAL` and `AI_REPLY`. |
| **Q7** | `recoverStatus` pre- and post-restart | **PASS** | Pre-restart `known: DELIVERED`; post-`docker restart` `recoverStatus()` returned `known: READ` for both `AI_REPLY` and `CRM_MANUAL`. |
| **Q8** | Out-of-order acks & monotonic state | **PASS** | Late `ack: 2 (DEVICE)` after `READ` ignored without downgrade; zero duplicates after container restart (`36 -> 36`). |
| **Q9** | Real multimedia (`JPEG` / `PDF`) & `maxBytes` | **PASS** | 2 real `image/jpeg` (`268,949 B`, `61,075 B`, magic `ffd8ffe0`) and 1 real `application/pdf` (`136,419 B`, magic `25504446`) persisted, downloaded via `readMessageMedia()` (including post-180s expiry re-hydration), and rejected with `payload_too_large` under strict `maxBytes`. |
| **Q10** | Full container restart & reconnect without QR | **PASS** | `docker restart` reconnected session to `WORKING` in `14 s` without re-scanning QR (`DB status: CONNECTED`), zero duplicate/history-sync messages, post-restart inbound produced batch #2 + 1 `AI_REPLY`. |
| **Q11** | Presence API + visual/push impact | **PASS** | `sendSeen`, `startTyping`, `stopTyping` returned `201 Created`; double blue ticks, typing indicator, WhatsApp Web audio, and linked phone push notifications confirmed without WAHA interference. |

---

## 3. Live Defects Discovered & Remediated With Regression Tests

1. **Normalizer (`fromMe: false` + `source: "app"`):** Real WAHA/GOWS inbound customer events carry `source: "app"`. Fixed in `waha-event-normalizer.ts` while keeping contradictory `fromMe: false` + `source: "api"` indeterminate (`waha-event-normalizer.spec.ts`).
2. **Normalizer (`fromMe: true` + `payload.to: null`):** Real WAHA/GOWS outbound echoes emit `to: null` with counterparty in `_data.Info.Chat` / `payload.from`. Fixed with own-JID rejection and regression coverage (`waha-event-normalizer.spec.ts`).
3. **Session lifecycle (`PUT /api/sessions/:session` restart loop on QR):** WAHA/GOWS stops and restarts sessions on `PUT`, dropping `SCAN_QR_CODE` back into `STARTING`. Fixed in `waha-session-lifecycle.adapter.ts` (`382f0d9`) to compare webhook config in constant time and skip `PUT` when already aligned (`waha-adapter.http-integration.spec.ts`).
4. **Media expiry (`WHATSAPP_FILES_LIFETIME = 180s`):** Expired `/api/files/:session/:mediaRef` files returned `404`. Fixed in `waha-messaging-transport.adapter.ts` (`cfc9b00`) to re-hydrate once on `404` via `?downloadMedia=true` while preserving path-segment, session, linkage, and `maxBytes` guards (`waha-adapter.http-integration.spec.ts`).
