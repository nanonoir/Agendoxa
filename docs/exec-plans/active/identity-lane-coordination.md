# Carril A — Coordinación IAM-02, AUD-01, IAM-01 y PLT-01

## Objetivo y estado

Entregar los cuatro incrementos sobre `develop` sin activar Identity por defecto. Base inspeccionada y confirmada por fetch al iniciar la ejecución: `ae3cc4487c79f39a0774789f6f3422b5352ba1ce`. IAM-03 entregas 1/1B/2 (#139–#146) y 3 (#171–#180), e INF-01 (#136–#138), están integradas. Los cuatro issues objetivo están abiertos, en Todo y asignados a `@nanonoir`. La rama anterior se preservó. Checkpoint aprobado; ejecución local autorizada.

## Planes y secuencia

1. [IAM-02](../completed/iam-02-tenant-authorization.md): autoridad real sobre la sesión ya integrada; incremento local aceptado, código `d086c8f` (1.087 adiciones + 7 eliminaciones de código, pruebas y SQL; 2.613 adiciones de metadata).
2. [PLT-01](../completed/plt-01-http-idempotency.md): primer consumidor real, siguiendo la precedencia sugerida en T-5. Incremento local aceptado, código `7e29a82` (1.303 adiciones + 61 eliminaciones de código, pruebas y SQL; 2.747 adiciones de metadata).
3. [AUD-01](../completed/aud-01-administrative-audit.md): base transaccional, auditoría de precio de lista e incidentes separados. Incremento local aceptado, código `ac4a4bd` (1.506 adiciones + 20 eliminaciones de código, pruebas y SQL; 3.079 adiciones de metadata). Otros dueños e IAM-01 no se dan por adoptados en esta entrega.
4. [IAM-01](../completed/iam-01-operator-and-memberships.md): usa autorización y auditoría definitivas y conserva la unidad transaccional de IAM-03. Alta y cuentas: `8457a18` (1.029 adiciones + 30 eliminaciones de código, pruebas y SQL; 3.095 adiciones de metadata). Membresías: `e61d611` (1.159 adiciones). Consola y operaciones globales: `94c5890` (1.922 adiciones + 20 eliminaciones). Los tres cortes están aceptados localmente.
5. Validación transversal sobre la punta de la cadena. El código de AUD-01 no depende de PLT-01; si PLT-01 se bloquea, continuar con el trabajo independiente y reconciliar la cadena Drizzle antes de publicar.

```text
IAM-03 (sesiones) + INF-01 (runner/errores) ──► IAM-02 ──► PLT-01
                                                │
                                                └──► IAM-01 ◄── AUD-01
                                                        │          ▲
                                        acciones IAM ───┴──────────┘
```

La última flecha es cobertura funcional, no una dependencia de imports. IAM-04/05, entrega 4 de IAM-03 y frontend integrado quedan fuera. No se usan dobles como evidencia de integración. En cada incremento: Implementer → Reviewer → Fix si corresponde → revalidación independiente → commits y evidencias locales. Archivar solo los planes cuyo alcance de entrega esté verificado, sin cerrar criterios de issue que dependan de otros carriles.

## Entregas, migraciones y coordinación

Previsión: **6 PRs**, encadenados sobre la base real de cada uno, sin publicación ni merges con esta autorización: IAM-02 (1); PLT-01 con una familia de comandos de Catalog (1); AUD-01 base y composición de incidentes, sin consulta HTTP (1); IAM-01: alta, membresías y credenciales/operador (3). Cada plan indica los cortes y sus criterios. Medir antes de cada entrega: objetivo 1.500 y máximo 2.000 líneas añadidas + eliminadas de código, pruebas, fixtures y SQL; documentación, metadata generada y lockfiles por separado. Si un corte se pasa, mover un comportamiento completo con sus pruebas sin dejar una ruta parcialmente protegida ni una acción administrativa sin auditoría.

`0000_core` → `0001_occupancy-history` → `0002_finite-money` → `0003_review-invariants` → `0004_review-transactional-guards` → `0005_catalog-query-indexes` → `0006_user-sessions`. Nunca editar estas migraciones. Numeración nueva provisional: catálogo de permisos, si requiere datos de referencia, luego idempotencia y auditoría/incident(es); IAM-01 solo agrega migración con una necesidad demostrada. Un dueño por cambio, un escritor del journal a la vez; comprobar índice, `when`, `prevId` y SQL antes de publicar. Si otro carril se adelanta, regenerar solo migraciones propias no publicadas ni aplicadas fuera de pruebas. `pg-boss` queda fuera de esta cadena.

- Backend operativo: Catalog para autorización y primer POST candidato; RES-01 consume el adaptador HTTP cuando exista su frontera, no suplantar el coordinador de reservas. Clientes, mensajería y DAT-01 poseen sus acciones y los enlaces de auditoría.
- Frontend: CFG-05 y ACC-01 mantienen sus mocks; coordinar claves y semántica, sin iniciar IAM-04/05 ni entrega 4. AGT-02 conserva su autoridad de cliente y recuperación internas: no se convierten en actor de Staff ni en replay HTTP.
- Plataforma: coordinar permisos de despliegue y la identidad nominada del operador. La prueba local no certifica el acceso productivo.

## Validación

Node 24 y PostgreSQL 18 descartable, proyecto y puerto de pruebas aislados; conexiones independientes sincronizadas para las carreras. Por entrega: formato, lint, tipos, build de paquetes afectados, pruebas unitarias/integración/HTTP focalizadas y `git diff --check`; no esperar CI en `develop`. Por cambio de esquema y sobre la punta: `pnpm db:check`, migración completa desde vacío y upgrade de una base migrada con `0000`–`0006` y datos representativos (incluidos sesión, tenant, membresía e historial); comprobar catálogo nuevo, constraints y conservación. Usar fixtures de sesiones/usuarios no productivos y comprobar que logs, fallos y registros no lleven secretos.

Progreso de base: fetch, inspección del historial, verificación estática del journal, Node `24.23.0`, builds de shared/database y `pnpm db:check` correctos. PostgreSQL `18.7`, aislado: 47 pruebas de `session-http`, `session-writes` y `transaction-runner` (3 archivos), todas correctas; entorno descartable retirado. No son pruebas de aceptación de los cuatro tickets. Al ejecutar, registrar SHA y resultados por entrega.

## Decisiones y resultado

Decisiones aprobadas en el checkpoint de este carril (2026-12-09):

| ID | Decisión y fuente canónica |
|---|---|
| D1A | Fijar solo las claves de consumidores reales; preservar Admin y operaciones no delegables. [API-DM-08](../../design-docs/api-contracts.md#api-dm-08-permissions-are-checked-per-operation-admin-only-operations-stay-admin-only). |
| D2A | `OPERATOR` explícito para acciones de un tenant y registro separado para acciones globales; ambos atómicos con su acción. [TEN-Q2](../../design-docs/tenancy.md#10-open-questions). |
| D3A | Email insensible al caso completo; política compartida, sin fusionar colisiones ni normalizar contraseñas. [Diseño de autenticación](../../design-docs/iam-03-authentication.md#ownership-and-persistence). |
| D4A | PostgreSQL común y replay atómico solo donde el resultado se forma antes del commit; Catalog primero. [API-DM-10](../../design-docs/api-contracts.md#api-dm-10-state-changing-posts-require-an-idempotency-key). |

La aprobación de este plan no sustituye la coordinación y revisión del repositorio ni autoriza publicación. Solo escalar incompatibilidades reales, decisiones de producto, seguridad irresoluble o bloqueos que requieran intervención. Los seis incrementos están aceptados localmente. Falta la evidencia transversal antes del cierre de este plan; no se cierran los issues mientras haya integración pendiente.
