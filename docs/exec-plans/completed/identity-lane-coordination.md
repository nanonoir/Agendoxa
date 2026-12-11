# Carril A — Coordinación IAM-02, AUD-01, IAM-01 y PLT-01

## Objetivo y estado

Entregar los cuatro incrementos sobre `develop` sin activar Identity por defecto. Base inspeccionada al inicio: `ae3cc4487c79f39a0774789f6f3422b5352ba1ce` (`origin/develop`). IAM-03 entregas 1/1B/2 (#139–#146) y 3 (#171–#180), e INF-01 (#136–#138), están integradas. Los cuatro issues objetivo permanecen abiertos (sin cierre de issue con este plan). **Flujo local completado:** seis cortes aceptados, cuatro planes hijo archivados en `completed/`, validación transversal registrada; punta de código de referencia `94c5890`, cambios posteriores solo de documentación (cierre IAM adicional `963f460` en metadatos, no en la cadena de código de los seis cortes). Sin publicación, merges ni escrituras Git autorizadas por este cierre.

## Planes y secuencia

1. [IAM-02](./iam-02-tenant-authorization.md): autoridad real sobre la sesión ya integrada; incremento local aceptado, código `83784fc` (1.094 adiciones netas de código, pruebas y SQL; 2.613 adiciones de metadata generada).
2. [PLT-01](./plt-01-http-idempotency.md): primer consumidor real, siguiendo la precedencia sugerida en T-5. Incremento local aceptado, código `ba8dd08` (1.364 adiciones netas de código, pruebas y SQL; 2.747 adiciones de metadata generada).
3. [AUD-01](./aud-01-administrative-audit.md): base transaccional, auditoría de precio de lista e incidentes separados. Incremento local aceptado, código `837d69a` (1.526 adiciones netas de código, pruebas y SQL; 3.079 adiciones de metadata generada). Otros dueños e IAM-01 no se dan por adoptados en esta entrega.
4. [IAM-01](./iam-01-operator-and-memberships.md): usa autorización y auditoría definitivas y conserva la unidad transaccional de IAM-03. Alta y cuentas: `8457a18` (1.059 adiciones netas de código, pruebas y SQL; 3.095 adiciones de metadata generada). Membresías: `e61d611` (1.159 adiciones netas de código, pruebas y SQL; metadata generada contabilizada en el corte anterior). Consola y operaciones globales: `94c5890` (1.942 adiciones netas de código, pruebas y SQL). Los tres cortes IAM-01 están aceptados localmente.
5. Validación transversal sobre la punta de la cadena (`94c5890`). El código de AUD-01 no depende de PLT-01; la cadena Drizzle local quedó reconciliada antes de este cierre.

Totales de los seis cortes (código, pruebas, fixtures y SQL): **8.144** líneas netas contabilizadas; metadata generada (Drizzle/journal, por separado de documentación de cierre): **11.534** líneas; documentación de cierre IAM (`963f460`) fuera de esos totales.

```text
IAM-03 (sesiones) + INF-01 (runner/errores) ──► IAM-02 ──► PLT-01
                                                │
                                                └──► IAM-01 ◄── AUD-01
                                                        │          ▲
                                        acciones IAM ───┴──────────┘
```

La última flecha es cobertura funcional, no una dependencia de imports. IAM-04/05, entrega 4 de IAM-03 y frontend integrado quedan fuera. No se usan dobles como evidencia de integración. En cada incremento: Implementer → Reviewer → Fix si corresponde → revalidación independiente → commits y evidencias locales. Los planes hijo cuyo alcance de entrega quedó verificado están en `completed/` junto con este orquestador.

## Entregas, migraciones y coordinación

Previsión cumplida en local: **6 cortes** encadenados sobre la base real de cada uno, sin publicación: IAM-02 (1); PLT-01 con una familia de comandos de Catalog (1); AUD-01 base y composición de incidentes, sin consulta HTTP (1); IAM-01: alta, membresías y credenciales/operador (3). Cada plan indica los cortes y sus criterios. Medición aplicada: objetivo 1.500 y máximo 2.000 líneas añadidas + eliminadas de código, pruebas, fixtures y SQL; documentación, metadata generada y lockfiles por separado.

`0000_core` → `0001_occupancy-history` → `0002_finite-money` → `0003_review-invariants` → `0004_review-transactional-guards` → `0005_catalog-query-indexes` → `0006_user-sessions`. Nunca editar estas migraciones. Numeración nueva local: catálogo de permisos, datos de referencia según necesidad, idempotencia y auditoría/incident(es); IAM-01 agregó migración solo con necesidad demostrada. Un dueño por cambio, un escritor del journal a la vez; índice, `when`, `prevId` y SQL verificados en validación transversal. `pg-boss` queda fuera de esta cadena.

- Backend operativo: Catalog para autorización y primer POST candidato; RES-01 consume el adaptador HTTP cuando exista su frontera, no suplantar el coordinador de reservas. Clientes, mensajería y DAT-01 poseen sus acciones y los enlaces de auditoría.
- Frontend: CFG-05 y ACC-01 mantienen sus mocks; coordinar claves y semántica, sin iniciar IAM-04/05 ni entrega 4. AGT-02 conserva su autoridad de cliente y recuperación internas: no se convierten en actor de Staff ni en replay HTTP.
- Plataforma: coordinar permisos de despliegue y la identidad nominada del operador. La prueba local no certifica el acceso productivo.

## Validación

Node 24 y PostgreSQL 18 descartable, proyecto y puerto de pruebas aislados; conexiones independientes sincronizadas para las carreras. Por entrega: formato, lint, tipos, build de paquetes afectados, pruebas unitarias/integración/HTTP focalizadas y `git diff --check`; no esperar CI en `develop`. Por cambio de esquema y sobre la punta: `pnpm db:check`, migración completa desde vacío y upgrade de una base migrada con `0000`–`0006` y datos representativos (incluidos sesión, tenant, membresía e historial); comprobar catálogo nuevo, constraints y conservación. Usar fixtures de sesiones/usuarios no productivos y comprobar que logs, fallos y registros no lleven secretos.

Progreso de base (inicio de carril): fetch, inspección del historial, verificación estática del journal, Node `24.23.0`, builds de shared/database y `pnpm db:check` correctos. PostgreSQL `18.7`, aislado: 47 pruebas de `session-http`, `session-writes` y `transaction-runner` (3 archivos), todas correctas; entorno descartable retirado.

**Validación transversal final (punta `94c5890`):** revisión independiente **PASS**; Node `24.23.0`, PostgreSQL `18.7`; siete archivos focalizados, **87** pruebas correctas; `pnpm db:check` correcto; migración desde vacío y upgrade poblado **`0006` → `0010`** con preservación de sesión, tenant, membresía e historial; colisión de unicidad sanitizada (`23505`) con rollback de lote pendiente completo frente a migraciones ya comprometidas. Composición sobre la misma base: onboarding en base → login real → repetición con clave de idempotencia en Catalog con un solo efecto → auditoría de precio de lista → revocación de operador y cookie obsoleta → `401`; sin credenciales ni tokens CSRF en cuerpos almacenados ni en registros de auditoría revisados.

**Reconciliación con `develop` `488b539` (2026-12-10):** la cadena publicada integró `develop` con merges. Las migraciones del carril se regeneraron, con el mismo SQL, detrás de `0007`–`0009` de `develop`: `0010_permission-catalog`, `0011_http-idempotency`, `0012_administrative-audit` y `0013_users-email-case-insensitive`. Los números `0007`–`0010` y los SHA de la evidencia anterior son los de la cadena local previa.

## Decisiones y resultado

Decisiones aprobadas en el checkpoint de este carril (2026-12-09):

| ID | Decisión y fuente canónica |
|---|---|
| D1A | Fijar solo las claves de consumidores reales; preservar Admin y operaciones no delegables. [API-DM-08](../../design-docs/api-contracts.md#api-dm-08-permissions-are-checked-per-operation-admin-only-operations-stay-admin-only). |
| D2A | `OPERATOR` explícito para acciones de un tenant y registro separado para acciones globales; ambos atómicos con su acción. [TEN-Q2](../../design-docs/tenancy.md#10-open-questions). |
| D3A | Email insensible al caso completo; política compartida, sin fusionar colisiones ni normalizar contraseñas. [Diseño de autenticación](../../design-docs/iam-03-authentication.md#ownership-and-persistence). |
| D4A | PostgreSQL común y replay atómico solo donde el resultado se forma antes del commit; Catalog primero. [API-DM-10](../../design-docs/api-contracts.md#api-dm-10-state-changing-posts-require-an-idempotency-key). |

La aprobación de este plan no sustituyó la coordinación y revisión del repositorio ni autorizó publicación. Los seis incrementos quedaron aceptados localmente y la evidencia transversal quedó registrada con este cierre.

## Criterios explícitos que siguen fuera de este cierre

- **Sin activación por defecto de Identity** en `AppModule` ni cableado HTTP productivo de consumidores privados con sesión real en el arranque estándar.
- **IAM-03 entrega 4, IAM-04, IAM-05 y CRM** integrado (p. ej. `/me`, selección de negocio, pantallas y contratos de front).
- **Integraciones HTTP de dueños posteriores** inactivas en el runtime por defecto, incluida composición post-commit y acciones externas de **AUD / #87** no entregadas en este carril.
- **Mapeo y credenciales de operador en producción** (la consola local no certifica identidad nominada ni permisos de despliegue reales).
- **[TD-09](../tech-debt-tracker.md)** — retención y purga acotada de registros de idempotencia HTTP (PLT-01); no bloquea este cierre local del carril pero sigue abierto para volumen/compliance.
- **Ningún issue** de los cuatro tickets del carril se cerró con este plan.

## Implementation Outcome

### Implemented

- Orquestación local del carril A: seis cortes encadenados (IAM-02 `83784fc`, PLT-01 `ba8dd08`, AUD-01 `837d69a`, IAM-01 `8457a18` / `e61d611` / `94c5890`) sobre `develop` `ae3cc44`, con los cuatro ExecPlans hijos archivados. Todos respetan el máximo de 2.000 líneas; AUD-01 y la consola superan el objetivo de 1.500 sin superar el límite.
- Autoridad de tenant real, idempotencia HTTP con primer consumidor Catalog, auditoría administrativa transaccional (precio de lista e incidentes) y flujos IAM-01 de alta, membresías, credenciales y consola de operador, todos sin registrar Identity por defecto en la aplicación principal.
- Validación transversal independiente en punta `94c5890` con matriz de esquema (`db:check`, vacío, upgrade `0006`→`0010`) y flujo compuesto de aceptación descrito en [Validación](#validación).

### Deviations from Design

Ninguna material respecto a las decisiones D1A–D4A y al alcance de carril acordado. La exclusión deliberada de activación por defecto, front IAM-04/05 y adopción por otros dueños HTTP permanece como trabajo de integración posterior, no como desvío de implementación local.

### Validation

| Fase | Entorno | Evidencia |
|---|---|---|
| Base de carril | Node 24.23.0 | Journal estático, build shared/database, `db:check`; 47 pruebas session/runner (3 archivos) en PG 18.7 |
| Por incremento | Node 24.23.0, PG 18.7 | Evidencia en cada plan hijo en `completed/` (implementer, revisión, fix cuando aplicó) |
| Transversal final | Node 24.23.0, PG 18.7 | **PASS** — 7 archivos, 87 pruebas; `db:check`; vacío y upgrade poblado 0006→0010; composición onboarding→login→Catalog idempotente→auditoría precio→revocar operador/cookie 401; sin secretos en cuerpos/auditoría |

Sin publicación GitHub ni merges con este archivo de cierre.

### Follow-up

- Publicar la cadena de PRs encadenados y reconciliar `develop` cuando el repositorio lo autorice.
- Activar Identity y consumidores HTTP reales en `AppModule` solo con decisión explícita del carril/issue; completar IAM-03/4, IAM-04/05, CRM y acciones AUD #87 en sus dueños.
- Producción: identidad nominada del operador, credenciales y permisos de despliegue; purga acotada idempotencia ([TD-09](../tech-debt-tracker.md)) cuando volumen o compliance lo exijan.
- Cerrar issues #81, #85, #87 y #30 solo cuando cada alcance total del ticket esté entregado y aceptado en remoto; este plan no equivale a cierre de issue.
