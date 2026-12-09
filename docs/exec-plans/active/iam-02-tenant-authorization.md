# IAM-02 · Contexto de tenant y autorización (#81)

## Objetivo y contexto

Reemplazar los dobles BEF-04 en la composición real opt-in, conservándolos en pruebas unitarias. Referencias: [coordinación](identity-lane-coordination.md), [CON-02 DM-07/08/09](../../design-docs/api-contracts.md), [BR-IAM](../../product-specs/uc-03/business-rules.md) y [guía backend](../../references/backend-module-reference.md). No publicar `/me`, roles o pantallas de IAM-04/05 ni registrar Identity en `AppModule`.

## Ejecución y aceptación

1. En la frontera HTTP reutilizar `SessionHttp`/`SessionLifecycle`; verificar Origin/CSRF en mutaciones de cookie. Usar el `tenantId` del path solo como selector. Consultar usuario activo, membresía activa y rol activo del mismo tenant antes de construir `TenantContext`; no entregar a consumidores datos de sesión ni aceptar autoridad del body.
2. Exportar una implementación de `PERMISSION_CHECKER` y adaptar `CatalogAdminContextResolver`. Derivar permisos del catálogo y del rol; ADMIN por `systemKey`, no por nombre ni por flags del cliente. No permitir delegar las operaciones Admin-only; distinguir `admin_only` de `missing_permission`. No cachear en sesión ni en el contexto. D1A aprobado: fijar solo claves de consumidores reales y mantener `PermissionKey` compatible.
3. Reusar INF-01 y errores de sesión: `401` sin sesión, `404` indistinguible sin membresía o recurso de otro tenant, `403` sin permiso y `503` si no se pudo confirmar sesión. En escrituras sensibles comprobar nuevamente autoridad dentro de la transacción guardada, sin cambiar la firma pública existente si basta un seam interno; comprobar carreras con revocación de rol/membresía.
4. Componer Catalog privado con autoridad real en una aplicación de integración explícita. Probar dos tenants y dos usuarios con lecturas/escrituras, falsificación de body y target, cambios de autoridad en la siguiente solicitud, 401/403/404/503 y CSRF; mantener público y `AppModule` sin cambios funcionales.

## Progreso, validación y resultado

Implementación autorizada e iniciada en `feat/81-tenant-authorization`. Un PR estimado; posible migración de datos del catálogo, no cambio estructural de sesiones. Validación: [matriz común](identity-lane-coordination.md#validación), pruebas de composición sin ciclos y E2E contra PostgreSQL; no atribuir a IAM-02 el cierre de IAM-03/04.
