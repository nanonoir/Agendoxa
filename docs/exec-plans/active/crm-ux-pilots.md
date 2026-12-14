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
Clean branch verified. Browser checks pending. Preserve existing retry semantics; avoid fixed navigation obscuring focus. Roll back by reverting only pilot commits after stopping local demo.
