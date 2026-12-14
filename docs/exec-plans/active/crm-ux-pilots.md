# CRM UX pilots

## Objective and context
Make Operación, Agenda and WhatsApp usable with consistent controls, readable states and both themes. Base bed261b; CRM routes in apps/web/src/app/crm/[tenantId]. Compare with the 2026-12-14 synthetic browser baseline.

## Scope and decisions
Approved D1–D14: retain typography, gold and Midnight, use Phosphor only, persistent theme, contextual Doxa and Turnos. F7 is seven commits ahead: demo only, no individual AI control. No changes to services, permissions, contracts, temporal logic or other workflows.

## Execution and validation
1. Establish scoped tokens, navigation, focus and controls. Apply to three pilots.
2. Check web lint/types, build and relevant tests. Compare synthetic data across six widths and both themes, keyboard, states and landing. Leave local demo running for owner acceptance.
3. Pause for manual approval before extension or formal reconciliation.

## Progress and risks
Clean branch verified. Phosphor SSR imports, shell, shared settings navigation, theme, mobile focus spacing and three pilots implemented locally. No changes to API actions, retry handling or F7.

Web lint, typecheck and build passed. 13 targeted Node tests passed; Playwright operation and agenda: 21 passed including setup, two mobile-only checks skipped on desktop. Chromium synthetic captures for pilots and landing at 320/390/768/1280/1440/1920 in both themes are in the local `crm-evidence/after` directory. No document overflow or failed opaque text samples in the CRM matrix. Confirmed demo global switch round trip, scope, test QR and denied staff state. No real provider, full assistive technology audit or production authorization tested. A screenshot-time caret style hydration warning did not reproduce during ordinary interaction.

Manual acceptance pending on loopback 3610 with mock 3101: standalone fixtures use different businesses and no authenticated account menu; authenticated operational scenarios tested separately. Do not extend or archive before owner feedback. Roll back by reverting only pilot commits after stopping local demo.
