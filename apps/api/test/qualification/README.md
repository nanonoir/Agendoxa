# WAHA/GOWS live technical qualification runbook (`INT-Q-05` · MSG-03 `#112`)

> **Scope:** Isolated local qualification harness for [MSG-03 #112](https://github.com/nanonoir/Agendoxa/issues/112) under `apps/api/test/qualification/` (excluded from `apps/api/dist/`).
> **Mandatory gate:** Do **not** link any WhatsApp account, scan a QR code, or run live probes without explicit authorization and authorized OnflowLabs test accounts/numbers.
> **ADR status note:** `ADR-0002` and `ADR-0003` were merged in MSG-01 (`699cea8`) and still show `Status: Proposed` in their headers pending team vote; MSG-03 records this observation without altering MSG-01 ADR files.

## 1. Pinned WAHA/GOWS runtime (`D1-A`)

| Property | Value |
|---|---|
| Version | `2026.11.1` |
| Engine | `GOWS` (`WHATSAPP_DEFAULT_ENGINE=GOWS`, zero automatic fallback) |
| Local image (`linux/amd64`) | `devlikeapro/waha:gows-2026.11.1` (`devlikeapro/waha@sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76`) |
| `linux/amd64` manifest digest | `sha256:c1a5ec9829927917cac14cd368d1bd15aa935b33e78db251494b20dba3302c21` |
| `linux/arm64` tag & index digest | `devlikeapro/waha:gows-arm-2026.11.1` (`sha256:748ea1b7d5d58fda52f1041a6e69c9d84fd8d491fdef055086b25b683e4df720`, manifest `sha256:b29474ab937c09ac07089724336a85f58a14c2bb6177fc2c9031fab2c69ec347`) |

## 2. Isolated Docker Compose (`ND-3A`)

Uses standalone [infra/docker-compose.waha-qual.yml](../../../../infra/docker-compose.waha-qual.yml) with profile `waha-qual`, private bridge network `waha_qual_net`, isolated named volume `waha_qual_sessions`, and localhost-only binding (`127.0.0.1:${WAHA_QUAL_PORT:-3100}:3000`). The main `infra/docker-compose.yml` is untouched.

### Required environment variables (local shell only, never committed)

- `WAHA_QUAL_API_KEY`: outbound REST API key for WAHA (must be distinct from `WAHA_QUAL_WEBHOOK_HMAC_SECRET`).
- `WAHA_QUAL_WEBHOOK_HMAC_SECRET`: inbound webhook HMAC-SHA512 secret for the qualification session.
- `WAHA_QUAL_PORT`: optional local WAHA port (default `3100`).
- `WAHA_QUAL_RECEIVER_PORT`: optional local receiver port (default `3199`).
- `WAHA_QUAL_FULL_SYNC`: optional `false` (default) or `true` when measuring history-sync behavior.

### Windows Docker Desktop reachability

`infra/docker-compose.waha-qual.yml` adds `extra_hosts: ["host.docker.internal:host-gateway"]`. When the qualification webhook receiver listens on `0.0.0.0:3199` (or loopback forwarded by Docker Desktop) on the host, WAHA inside the container posts signed webhooks to:

`http://host.docker.internal:3199/webhooks/waha`

Verify container-to-host reachability against the receiver's `GET /health` endpoint before scanning any QR code.

## 3. Impact of `gows.storage.messages = true` (`ND-5A`)

Enabling `config.gows.storage.messages = true` (while keeping `groups`, `chats`, `labels`, and `contacts` set to `false`) allows `recoverStatus()` to query `GET /api/{session}/chats/{chatIdOrAll}/messages/{messageId}?downloadMedia=false`, with the following trade-offs that must be evaluated during `INT-Q-05` and governed before production:

- **Additional storage:** WAHA persists GOWS message metadata/content inside the isolated `waha_qual_sessions` SQLite/Bolt store.
- **Privacy & PII:** Stored messages remain inside WAHA's private volume outside PostgreSQL. Qualification volumes must be destroyed (`docker compose ... down -v`) after testing, and production deployments must treat the WAHA volume as encrypted/private PII storage.
- **Persistence & restarts:** Stored messages survive container restarts on the named volume, which also affects how restart recovery behaves.
- **Retention:** WAHA does not enforce Agendoxa's tenant retention policies automatically; if `statusRecovery` proves unreliable or creates unacceptable storage/retention overhead in `INT-Q-05`, degrade `capabilities.statusRecovery` to `false` explicitly instead of widening WAHA storage categories.

## 4. `INT-Q-05` live qualification matrix (Phase I6)

| # | Gate / Scenario | Evidence to capture (sanitized, zero PII/secrets) |
|---|---|---|
| Q1 | Runtime pinning | `GET /api/version` confirms `2026.11.1` + `GOWS`; `docker inspect` confirms `amd64` digest. |
| Q2 | Real HMAC-SHA512 | `WahaQualificationWebhookReceiver` accepts WAHA-signed `X-Webhook-Hmac` + `X-Webhook-Hmac-Algorithm: sha512`, rejects tampered/unsigned requests. |
| Q3 | `@lid` vs E.164 (`T-2`) | Observe inbound JIDs (`@lid`, `@c.us`, `@s.whatsapp.net`) from authorized test numbers; verify `verifiedPhoneE164` is never inferred from `@lid` or `pushName`. |
| Q4 | **Commercial pilot gate:** `api_echo` vs native `HUMAN` | Send via API (`sendText`) and send manually from linked phone/WhatsApp Web; verify `source: 'api'` vs `source: 'app'`; measure ambiguity rate across >= 20 turns (keep `nativeHumanDetection: 'unqualified'` unless gate passes and is explicitly approved). |
| Q5 | Timestamps & clock skew | Measure `receivedAt - providerSentAt` across inbound/outbound events; confirm valid UTC RFC 3339 conversion. |
| Q6 | Real `message.ack` & `FAILED` | Observe `0/1/2/3/4` and error (`-1`) transitions; confirm conservative `FAILED/uncertain` classification. |
| Q7 | `recoverStatus` & `storage.messages` | Query `recoverStatus()` for accepted sends (with serialized ID and after restart); verify whether GOWS reliably returns latest ack. |
| Q8 | Duplicates, out-of-order & history sync | Measure duplicate webhook deliveries, out-of-order acks, and message floods on session connect/restart (`WAHA_GOWS_DEVICE_REQUIRE_FULL_SYNC=false`). |
| Q9 | Media (`image` & `pdf`) | Send authorized JPEG/PNG/PDF receipts; verify real `media.url` path (`/api/files/{session}/{file}` vs single-segment), `readMessageMedia()` byte download, and streaming `maxBytes` enforcement. |
| Q10 | Session lifecycle, QR refresh & restart | Observe `SCAN_QR_CODE` webhook, `readQr()` rotation before scan, `WORKING` after scan, and session recovery after `docker compose restart waha-qual`. |
| Q11 | Presence (`ND-2A`) & phone notifications | Test `markRead` (`sendSeen`), `startTyping`, and `stopTyping` against `@lid` and phone JIDs; verify typing indicator clears promptly and document any effect on linked phone push notifications (WAHA auto-online behavior). Never frame presence as anti-ban protection. |

## 5. Teardown after qualification

```powershell
docker compose -f infra/docker-compose.waha-qual.yml --profile waha-qual down -v
```
