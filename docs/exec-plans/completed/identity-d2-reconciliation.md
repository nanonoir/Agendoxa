# Identidad — Reconciliación D2 sobre Mensajería e IAM-05

## Objetivo

Reconciliar #193–#198 y las entregas locales posteriores con `origin/develop` `488b539` (Mensajería #214–#225), atender las observaciones de revisión, completar el perfil público de IAM-05 con el CTA multinúmero y publicar solo las correcciones de los seis PRs existentes.

Completo cuando: los seis PRs quedan sin conflictos y con CI informada; la cadena local `*-d2` está validada y revisada de forma independiente; existe una propuesta de publicación de las entregas posteriores.

## Contexto

- Base anterior: [D1A](identity-d1-reconciliation.md), punta `db2ceb2`, base `b613260`.
- Trabajo restante del carril: [identity-lane-integration.md](../active/identity-lane-integration.md).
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

En esta máquina, las bases `agendoxa` y `agendoxa_test` no tienen ninguna migración de Identidad (ni publicada ni D1). El responsable confirmó que ningún integrante del equipo aplicó las migraciones de Identidad publicadas a una base no descartable. La base de desarrollo local `agendoxa` conserva una migración de Mensajería previa a la integración que no figura en ninguna ref (nota de entorno local de Mensajería; fuera del alcance de este plan).

## Progreso

- [x] Relevamiento: ramas remotas, revisiones y bases locales.
- [x] Paso 1: seis ramas publicadas reconciliadas solo con commits nuevos, sin merge. Cabezas `d33c0be`, `63a65b4`, `8c2bc53`, `ffecdae`, `d863c19`, `2b83ea4`.
- [x] Paso 2: cadena `*-d2` sobre `2b83ea4` hasta el CTA IAM-05 en `feat/84-public-profile-cta-d2`; migraciones propias `0010`–`0014`; cada cabeza compila, tipa y pasa `db:check`.
- [x] Paso 3: `feat/84-public-profile-cta-d2` monta el perfil público con el lector real de MSG-04 y la landing consume el endpoint real.
- [x] Paso 4: autovalidación y revisión independiente con navegador real y PostgreSQL 18 (ver Validación).
- [x] Paso 5: revisión independiente **PASS WITH FINDINGS** en `e34e6eb`; correcciones en `8305173` (landing durante caída de API) y en la rama independiente `fix/115-messaging-session-digest` `bb9f8f0` (digest de sesión alineado con Identity); re-revisión focal **PASS**, incluido login real de Identity contra lectura y mutación de Mensajería en el estado combinado.
- [x] Paso 6: condición de migraciones confirmada; comentarios con evidencia en los seis PRs; revisiones re-solicitadas (Nuria en todos; Gonza en #194–#196); propuesta de publicación encadenada documentada en [identity-lane-integration.md](../active/identity-lane-integration.md). Estado al cierre: Nuria aprobó #194–#198 sobre las cabezas nuevas; #193 conserva la aprobación previa sobre `aa4dde7` y falta confirmarla sobre `d33c0be`. Sin merge. La CI de GitHub no corre en PRs hacia `develop`.

## Validación

Autovalidación del 2026-12-10 sobre `f18e2a8`, Node `24.23.0` y PostgreSQL 18 aislado:

- Instalación frozen, formato, lint, tipos, build y `db:check`; `db:generate` sin cambios.
- **739** unitarias, **29** E2E, **124** integraciones de base, **264** integraciones de API (incluida Mensajería) y **62** pruebas web.
- Migraciones desde vacío; upgrade poblado desde `0009` a `0014` con datos conservados; aborto por emails que colisionan sin cambios parciales.
- API compilada arrancada con Identity apagado y encendido, y landing compilada contra ella, con perfil disponible y fallando.

Evidencia en cabezas de los seis PR reconciliados (`2b83ea4`): **715** unitarias, **23** E2E, **124** DB, **206** integraciones de API, format/lint/typecheck/build/`db:check`.

Revisión independiente (navegador real, PG 18): ver Progreso paso 5. Tras `8305173` y `bb9f8f0` no se reejecutaron suites completas; solo comprobaciones focalizadas.

No verificado en este cierre: CI de GitHub, WAHA real, cookie/perfil HTTPS e ingress productivo, consola de operador en TTY Linux real.

## Implementation Outcome

### Implemented

- Reconciliación D2 de #193–#198 sobre `origin/develop` `488b539` con commits nuevos únicamente; cabezas `d33c0be` → `2b83ea4`; respuestas en PR con evidencia y revisiones re-solicitadas.
- Cadena local `*-d2` con migraciones `0010_permission-catalog` → `0014_tenant-manage-permission`, preservando `0000`–`0009` integrados byte por byte.
- IAM-05: `GET /api/v1/public/businesses/{slug}` montado por defecto; CTA multinúmero vía lector real MSG-04 (`listPublicWhatsappLinks`); landing contra API real.
- Remediación post-revisión: manejo de caída de API en landing (`8305173`); alineación de digest de sesión de Mensajería con Identity en rama `fix/115-messaging-session-digest` `bb9f8f0` (base `develop`, recomendada antes del stack de publicación propuesto).
- Propuesta de publicación encadenada (no autorizada aún) registrada en el plan de integración del carril; D1A y su documentación completada permanecen intactos.

### Deviations from Design

Ninguna material respecto al alcance D2 acordado. La numeración `0010`–`0014` sustituye la cadena local D1A `0008`–`0012` por la integración de `0009_messaging-core` en `develop`; la semántica de las migraciones propias se conservó al regenerar.

### Validation

| Fase | Entorno | Resultado |
|---|---|---|
| Seis PR reconciliados (`2b83ea4`) | Node 24, PG 18 | PASS — 715 unit, 23 E2E, 124 DB, 206 API integration, format/lint/typecheck/build/`db:check` |
| Cadena `*-d2` CTA (`f18e2a8`) | Node 24.23.0, PG 18 aislado | PASS — 739 unit, 29 E2E, 124 DB, 264 API integration, 62 web; instalación limpia y upgrade `0009`→`0014` |
| Revisión independiente inicial | PG 18, navegador real | PASS WITH FINDINGS (`e34e6eb`) |
| Remediación + re-revisión focal | PG 18, login Identity + Mensajería | PASS (`8305173`, `bb9f8f0`) |

Revisión de código independiente sobre la cadena reconciliada: **PASS**. Sin merge remoto ni cierre de issues.

### Follow-up

- Aprobación humana y publicación/merge de #193–#198 y del stack propuesto A–I; merge recomendado primero de `fix/115-messaging-session-digest` (`bb9f8f0`) con revisión de Mensajería.
- Pendientes de carril cruzado y externos: ver [identity-lane-integration.md](../active/identity-lane-integration.md) y entradas nuevas del [debt tracker](../tech-debt-tracker.md) cuando corresponda.
- CI GitHub en PRs a `develop` (política DOC-02); entornos productivos, WAHA, HTTPS e ingress (OPS-01); provisión operativa de purga idempotencia (PLT-01/TD-09); adopción de auditoría real en Mensajería (AUD-01).