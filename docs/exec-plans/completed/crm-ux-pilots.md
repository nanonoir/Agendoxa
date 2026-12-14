# CRM UX pilots

## Objective and context
Make Operación, Agenda and WhatsApp usable with consistent controls, readable states and both themes. Base bed261b; CRM routes in apps/web/src/app/crm/[tenantId]. Compare with the 2026-12-14 synthetic browser baseline.

## Scope and decisions
Approved D1–D14: retain typography, gold and Midnight, use Phosphor only, persistent theme, contextual Doxa and Turnos. F7 is seven commits ahead: demo only, no individual AI control. No changes to services, permissions, contracts, temporal logic or other workflows.

## Execution and validation
1. Establish scoped tokens, navigation, focus and controls. Apply to three pilots.
2. Check web lint/types, build and relevant tests. Compare synthetic data across six widths and both themes, keyboard, states and landing. Leave local demo running for owner acceptance.
3. Pause for manual approval before extension or formal reconciliation.

## Stages 3.5 and 4 — approved after operational acceptance

Build accessible branded controls in web, apply them to CRM and extend the approved shell to General, catalog, calendars, policies and staff. Preserve form serialization, permissions, retries and tenant time; no backend or F7 changes. Validate focused flows, web checks and responsive authenticated/mock previews; pause for manual acceptance.

Implemented locally. Web lint, typecheck, build, changed-file formatting and diff checks passed. Focused Node checks: 26 passed. Authenticated bookings and agenda: 29 passed, 2 mobile-only skips on desktop. Touch simulation confirmed selection after the menu became interactive; physical phone keyboard not tested. Five administration fixtures, bookings and agenda checked at six sizes in both themes before final refinements. Browser spot checks covered profile discard, resource linking/unlinking, calendar month and time selection, schedule save, policy scope and membership role save. No automated administration suite. Demo restored on 3610 without login using separate synthetic businesses.

Correction 3493b1e: CrmAlert, Spanish custom validation and translated errors; weekly schedule editor with open/closed days, up to two ranges per day, apply/copy to other days and 24:00 closing. Web lint, typecheck and build passed; 120 of 121 logic tests (pre-existing public-catalog failure); Playwright operation, agenda and bookings 50 passed, 3 skipped; Horarios checked by keyboard at 320px in both themes. Owner approved stages 3.5 and 4 without observations on 2026-12-14.

Fix 453268b: ApiHttpError uses explicit fields instead of parameter properties so Node type stripping loads it; public-catalog.test.mjs 3 of 3 passed, web lint and typecheck passed. Next: stage 5 (F7 reconciliation, independent review, docs, archive); delivery stays local until the owner defines it.

F7 reconciliation: calendar rules contract already accepts the editor output (two ranges per day, 24:00 end, closed days as no rules). Owner chose to carry F7's WhatsApp logic after it reached develop (PR #316). Merge 49140f9 keeps the redesign and develop's logic: real WhatsApp settings API, permission gating (connections read/manage, AI manage), demo-conditional copy and pairing, SettingsNav visibility for demo tenants or `messaging.connections.read`, Mensajes and Avisos nav entries; lockfile regenerated and e2e-real selectors updated. Build, web/API lint and typecheck, 123 Node tests and 50 Playwright checks (3 skipped) passed; HTTP checks for permitted and denied WhatsApp tenants. Not run: e2e-real (needs real API, PostgreSQL and WAHA). The inbox and notices visual refresh arrived later from `develop`; the inbox could not be previewed locally because the demo has no mock and `inboxEnabled` is false.

## Stage 3 — approved operational extension
Owner approved the pilots and authorized the five operational pages. Apply shared controls and Turnos copy to list, creation and detail, then customer list and profile. Keep return context within the tenant, preserve permissions and retry semantics. Validate web checks, focused flows, keyboard and both themes on synthetic fixtures; leave local preview for manual review before any administration changes.

## Progress and risks
Clean branch verified. Phosphor SSR imports, shell, shared settings navigation, theme, mobile focus spacing and three pilots implemented locally. No changes to API actions, retry handling or F7.

Web lint, typecheck and build passed. 13 targeted Node tests passed; Playwright operation and agenda: 21 passed including setup, two mobile-only checks skipped on desktop. Chromium synthetic captures for pilots and landing at 320/390/768/1280/1440/1920 in both themes are in the local `crm-evidence/after` directory. No document overflow or failed opaque text samples in the CRM matrix. Confirmed demo global switch round trip, scope, test QR and denied staff state. No real provider, full assistive technology audit or production authorization tested. A screenshot-time caret style hydration warning did not reproduce during ordinary interaction.

Pilots approved. The initial standalone WhatsApp fixture is separate from the authenticated preview.

Stage 3 approved: five operational screens, contextual list returns and confirmation summary. Web lint, typecheck and build passed, as did 35 focused Node tests and 50 booking/lifecycle Playwright checks. Chromium: no document overflow across five screens at six widths in both themes. Verified customer search and limit returns, plus keyboard clearance on both lists and creation at 390px. Customer restriction mutations were not exercised in the browser.

## Progress

Stage 5 completed. Independent review findings were resolved: the «Lu a Vi» copy preset now selects weekdays other than the source day (with tests); WhatsApp connection forms use unique IDs and scope validation focus to the submitted form, covered by a browser regression test. The test runs in the standard Playwright configuration with a dedicated Admin fixture restricted to the WhatsApp demo tenant.

The CRM redesign from `develop` was retained for Mensajes and Avisos; the takeover form's original empty value for indefinite takeover was restored. CRM theme hydration now uses shell-owned React state initialized from the cookie. Owner-approved landing additions provide an independent `landing-theme` preference (`system`, `light`, or `dark`) and a theme toggle, plus dedicated unauthenticated theme coverage. The landing CRM preview now uses light/dark captures of the redesigned Agenda with fictitious data; `docs/references/agendoxa-landing.md` records this.

Final independent review: PASS, after resolving the final PASS WITH FINDINGS. Validation: build, web/API lint and typecheck passed; Node script tests 126/126; agenda/operation/bookings/lifecycle Playwright 52 passed and 3 skipped; WhatsApp validation E2E 3 passed; landing theme E2E 3 passed. Browser checks covered the landing theme and preview captures at 320/390/1280px in both themes; HTTP checks covered WhatsApp-allowed and denied tenants.

Not verified: the real-provider WhatsApp E2E (requires real API, PostgreSQL and WAHA; selectors were updated); inbox rendering, because the demo has no inbox mock and `inboxEnabled` is false; physical phone keyboard behavior; and a full assistive-technology audit. These limitations do not block closure of this UX increment.

## Implementation Outcome

### Implemented

CRM UX improvements across the approved operational screens, with review fixes to weekly-schedule copying and WhatsApp form validation; refreshed inbox/notices visuals from `develop`; corrected CRM theme hydration; and an independently persisted landing theme toggle with tests and light/dark Agenda captures. Updated areas include CRM and landing web UI, browser tests, and the landing reference.

### Deviations from Design

The landing theme uses a separate `landing-theme` cookie from the CRM theme, as explicitly approved by the owner. The landing toggle updates a server-rendered attribute outside React; review noted maintenance risk but no current defect. The inbox visual refresh could not be rendered in the demo because no mock is available and `inboxEnabled` is false.

### Validation

Build, web/API lint and typecheck passed; Node script tests 126/126; agenda/operation/bookings/lifecycle Playwright 52 passed, 3 skipped; WhatsApp validation E2E 3 passed; landing theme E2E 3 passed. Browser responsive/theme checks and HTTP tenant authorization checks passed. Final independent review: PASS.

### Follow-up

Track the unpreviewable inbox, unrun real-provider WhatsApp E2E, separate theme preferences, landing theme attribute ownership, and the existing Node `MODULE_TYPELESS_PACKAGE_JSON` warning in the technical-debt tracker. Physical phone keyboard and full assistive-technology testing remain unverified.
