# IAM-02 · Contexto de tenant y autorización (#81)

## Objetivo y contexto

Reemplazar los dobles BEF-04 en la composición real opt-in, conservándolos en pruebas unitarias. Referencias: [coordinación](../active/identity-lane-coordination.md), [CON-02 DM-07/08/09](../../design-docs/api-contracts.md), [BR-IAM](../../product-specs/uc-03/business-rules.md) y [guía backend](../../references/backend-module-reference.md). No publicar `/me`, roles o pantallas de IAM-04/05 ni registrar Identity en `AppModule`.

Este plan cierra el **primer PR (PR1)** de IAM-02 en la rama `feat/81-tenant-authorization`: autoridad real demostrada en composición explícita de integración. No cierra el issue [#81](https://github.com/nanonoir/Agendoxa/issues/81); activación por defecto en producción y HTTP privado de Catalog/CRM en `AppModule` quedan fuera o diferidas.

## Ejecución y aceptación

1. En la frontera HTTP reutilizar `SessionHttp`/`SessionLifecycle`; verificar Origin/CSRF en mutaciones de cookie. Usar el `tenantId` del path solo como selector. Consultar usuario activo, membresía activa y rol activo del mismo tenant antes de construir `TenantContext`; no entregar a consumidores datos de sesión ni aceptar autoridad del body.
2. Exportar una implementación de `PERMISSION_CHECKER` y adaptar `CatalogAdminContextResolver`. Derivar permisos del catálogo y del rol; ADMIN por `systemKey`, no por nombre ni por flags del cliente. No permitir delegar las operaciones Admin-only; distinguir `admin_only` de `missing_permission`. No cachear en sesión ni en el contexto. D1A aprobado: fijar solo claves de consumidores reales y mantener `PermissionKey` compatible.
3. Reusar INF-01 y errores de sesión: `401` sin sesión, `404` indistinguible sin membresía o recurso de otro tenant, `403` sin permiso y `503` si no se pudo confirmar sesión. En escrituras sensibles comprobar nuevamente autoridad dentro de la transacción guardada, sin cambiar la firma pública existente si basta un seam interno; comprobar carreras con revocación de rol/membresía.
4. Componer Catalog privado con autoridad real en una aplicación de integración explícita. Probar dos tenants y dos usuarios con lecturas/escrituras, falsificación de body y target, cambios de autoridad en la siguiente solicitud, 401/403/404/503 y CSRF; mantener público y `AppModule` sin cambios funcionales.

## Progreso, validación y resultado

Implementación autorizada e iniciada en `feat/81-tenant-authorization`. Un PR estimado para este corte; migración de datos del catálogo `0007_permission-catalog`, sin cambio estructural de sesiones. Validación: [matriz común](../active/identity-lane-coordination.md#validación), pruebas de composición sin ciclos y E2E contra PostgreSQL; no atribuir a IAM-02 el cierre de IAM-03/04.

**Implementer (entrega inicial):** Node `24.23.0` — 259 pruebas unitarias API, 6 E2E, 72 integración PostgreSQL; `pnpm format:check`, lint, typecheck, build de dependencias y `pnpm db:check` correctos. Autoridad real en composición explícita y `0007_permission-catalog`, sin registrar Identity ni Catalog privado en `AppModule`.

**Primera revisión independiente:** PostgreSQL `18.7`, Node `24.23.0` — 6 pruebas de integración de autoridad de tenant, 61 unitarias, typecheck y `db:check` correctos; upgrade poblado `0006` → `0007` preservó sesión, membresía e historial. No aprobada: faltaba `bookings.create` en el catálogo de permisos y un `55P03` acotado al chequeo transaccional se mapeaba a `503` en lugar de `409` (`resource_busy`).

**Fix-agent:** 12 pruebas de integración PostgreSQL (incl. semántica de `503` por sesión no confirmable), lint, typecheck, Prettier en archivos tocados y `db:check`.

**Revisión final independiente:** PASS. PostgreSQL `18.7`, Node `24.23.0` — 7 pruebas en `tenant-authority.integration-spec.ts`; upgrade poblado `0006` → `0007` preservó sesión, membresía, historial de reservas, grants y las tres claves D1A (`schedule.view`, `catalog.manage`, `bookings.create`); build API correcto. Tras correcciones: `55P03` acotado → `409` (`resource_busy`); indisponibilidad de confirmación de sesión sigue en `503`. Sin publicación ni merges autorizados con este cierre de plan.

## Implementation Outcome

### Implemented

- Resolución de contexto de tenant en la frontera HTTP (`tenant-request-context`) sobre sesión existente: `tenantId` de path como selector, membresía y rol activos del mismo tenant, sin autoridad desde el body.
- Adaptador de persistencia `DrizzleTenantAuthority` y puertos en Identity; export de `PERMISSION_CHECKER` real.
- `CatalogAdminContextResolver` y flujos de Catalog admin adaptados a permisos derivados del catálogo y del rol (ADMIN por `systemKey`).
- Migración `0010_permission-catalog` con claves D1A para consumidores reales, incluida `bookings.create`. Se generó como `0007_permission-catalog` y se regeneró, con el mismo SQL, detrás de las migraciones `0007`–`0009` de `develop`; la evidencia fechada de este plan la nombra `0007`.
- Composición de integración explícita que demuestra autoridad real (multi-tenant, permisos, CSRF y mapeos 401/403/404/503/409 acordados para el alcance probado).
- Ajustes en `problem-details.filter` para distinguir `resource_busy` (`409`) de fallos transitorios de sesión (`503`).
- `AppModule` y rutas públicas sin cambios funcionales de activación; Identity no registrado por defecto en la aplicación de producción.

### Deviations from Design

Ninguna respecto al alcance acordado de PR1. La activación por defecto en la aplicación principal y el cableado HTTP de Catalog/CRM privado con sesiones reales en el arranque estándar fueron excluidos a propósito en este corte (siguiente trabajo en el carril / issue #81).

### Validation

| Fase | Entorno | Evidencia |
|---|---|---|
| Implementer | Node 24.23.0 | 259 unitarias API, 6 E2E, 72 PG; format, lint, typecheck, build, `db:check` |
| Revisión inicial | PG 18.7, Node 24.23.0 | 61 unitarias, 6 PG tenant-authority, typecheck, `db:check`; upgrade poblado 0006→0007 OK salvo hallazgos |
| Fix-agent | — | 12 PG (incl. sesión→503), lint, typecheck, Prettier, `db:check` |
| Revisión final | PG 18.7, Node 24.23.0 | **PASS** — 7 PG tenant-authority; 0006→0007 preservó sesión, membresía, booking history, grants y 3 claves D1A; build API; revalidación 409 vs 503 |

No se actualizó GitHub ni se publicaron merges con este archivo de cierre.

### Follow-up

- Completar el resto de IAM-02 / #81 fuera de PR1: registrar Identity y Catalog privado en `AppModule` cuando el carril lo autorice, activación en producción y pruebas HTTP/E2E de consumidores reales (Catalog, CRM) con sesión integrada.
- Actualizar enlaces en [identity-lane-coordination](../active/identity-lane-coordination.md) y planes dependientes (`iam-01`, `plt-01`, etc.) al path `../completed/iam-02-tenant-authorization.md` (orquestador).
- Cerrar el issue #81 solo cuando el alcance total del ticket esté entregado y aceptado; este plan no equivale a cierre de issue.