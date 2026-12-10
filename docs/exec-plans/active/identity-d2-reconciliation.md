# Identidad — Reconciliación D2 sobre Mensajería e IAM-05

## Objetivo

Reconciliar #193–#198 y las entregas locales posteriores con `origin/develop` `488b539` (Mensajería #214–#225), atender las observaciones de revisión, completar el perfil público de IAM-05 con el CTA multinúmero y publicar solo las correcciones de los seis PRs existentes.

Completo cuando: los seis PRs quedan sin conflictos y con CI informada; la cadena local `*-d2` está validada y revisada de forma independiente; existe una propuesta de publicación de las entregas posteriores.

## Contexto

- Base anterior: [D1A](../completed/identity-d1-reconciliation.md), punta `db2ceb2`, base `b613260`.
- Trabajo restante del carril: [identity-lane-integration.md](identity-lane-integration.md).
- Develop ya ocupa `0007_availability-history`, `0008_booking-policy-deposit-rule` y `0009_messaging-core`.

## Alcance y límites

- Publicados: solo commits nuevos (merge de develop o del corte inferior). Sin force push, rebase, merge remoto, despliegue, cierre de issues ni PRs nuevos.
- D1A se conserva intacto: ninguna rama `*-d1`, `*-ready`, `*-reconciled` se mueve. Las copias posteriores se crean como `*-d2`.
- Migraciones integradas (`0000`–`0009`) byte por byte. Propias: `0010` permisos → `0011` idempotencia → `0012` auditoría → `0013` email canónico → `0014` `tenant.manage`.
- Fuera: pendientes externos de AUD-01, PLT-01, OPS-01 y Plataforma; no reimplementar lo ya entregado.
- Máximo 2.000 líneas manuales por PR.

## Pasos

1. Reconciliar las seis ramas publicadas en orden: merge de develop en #193 y en cascada; regenerar migraciones; resolver `problem-details.filter.ts` (#194) preservando todos los módulos; alinear el documento de coordinación (#197).
2. Reaplicar las entregas posteriores como `*-d2`.
3. Completar IAM-05: lector real de MSG-04, CTA multinúmero y perfil público montado.
4. Validar (format, lint, typecheck, build, `db:check`, unit, E2E, integración PG18, instalación limpia, upgrade poblado desde develop, navegador real, regresiones de Mensajería).
5. Revisión independiente y remediación.
6. Confirmar la condición de migraciones previas, publicar, responder y pedir revisiones; preparar la propuesta de PRs adicionales.

## Condición previa al reemplazo de migraciones

En esta máquina, las bases `agendoxa` y `agendoxa_test` no tienen ninguna migración de Identidad (ni publicada ni D1). Las bases de otras personas no son verificables desde aquí: requiere confirmación del responsable antes de publicar.

## Progreso

- [x] Relevamiento: ramas remotas, revisiones y bases locales.
- [ ] Pasos 1–6.

## Validación

Pendiente.
