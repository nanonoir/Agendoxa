# Carril A — Publicación e integración restante

## Objetivo

Agotar el trabajo local verificable de IAM-01/02/03/04/05, PLT-01 y AUD-01, sin duplicar escritores de otros carriles. El [plan de los seis incrementos](../completed/identity-lane-coordination.md) conserva la evidencia de base; este plan no repite esos cambios.

## Publicación y restricciones

- Publicados y encadenados, **sin merge** (aprobados #194–#198 sobre las cabezas nuevas; #193 pendiente de reconfirmación sobre `d33c0be`): [#193](https://github.com/nanonoir/Agendoxa/pull/193) → [#194](https://github.com/nanonoir/Agendoxa/pull/194) → [#195](https://github.com/nanonoir/Agendoxa/pull/195) → [#196](https://github.com/nanonoir/Agendoxa/pull/196) → [#197](https://github.com/nanonoir/Agendoxa/pull/197) → [#198](https://github.com/nanonoir/Agendoxa/pull/198). Tras reconciliación D2 sobre `origin/develop` `488b539`, cabezas con commits nuevos únicamente: `d33c0be`, `63a65b4`, `8c2bc53`, `ffecdae`, `d863c19`, `2b83ea4`. Comentarios con evidencia publicados; revisiones re-solicitadas (Nuria en todos; Gonza en #194–#196). Revisión independiente de código **PASS**. La CI de GitHub no corre en PRs hacia `develop` ([DOC-02](../design-docs/doc-02-quality-ci.md)); la evidencia de cabezas reconciliadas incluye 715 unitarias, 23 E2E, 124 DB, 206 integraciones de API, format/lint/typecheck/build/`db:check` en `2b83ea4`.
- `develop` en `488b539` integra Mensajería (#214–#225) hasta `0009_messaging-core`. Las migraciones integradas `0000`–`0009` no se alteran. La cadena local D2 añade `0010`–`0014` (permisos, idempotencia, auditoría, email canónico, `tenant.manage`). Un solo dueño del journal; coordinar índices con otros carriles sin reescribir retrospectivamente.
- Condición previa: el responsable confirmó que nadie aplicó migraciones de Identidad publicadas a bases no descartables; bases locales comprobadas sin ellas.
- Revalidación habitual antes de merge: Node `24.23.0`, PostgreSQL 18, instalación frozen, builds, checks y suites proporcionales al corte; `db:check` y `git diff --check` cuando haya esquema.
- No modificar issues, Project ni despliegues desde este carril salvo instrucción explícita. Objetivo ~1.500, máximo 2.000 líneas manuales (código/pruebas/SQL) por PR; docs, metadata y lockfiles aparte.

### Publicación D2 (autorizada y abierta, sin merge)

Stack encadenado: cada PR con base = cabeza del anterior; el primero parte de la rama de #198 (`feat/30-operator-cli-publish`). Conteos manuales = código, pruebas y SQL.

| Id | Rama | Cabeza | ~Líneas | Ticket / nota |
|---|---|---|---|---|
| A · [#230](https://github.com/nanonoir/Agendoxa/pull/230) | `docs/30-operator-pilot-runbook-d2` | `420ef65` | 746 | #81 / #85 / #30 — adopción Catalog, purga, runbook |
| B · [#231](https://github.com/nanonoir/Agendoxa/pull/231) | `feat/82-identity-runtime-d2` | `f3e01bc` | 582 | #82 |
| C · [#232](https://github.com/nanonoir/Agendoxa/pull/232) | `feat/83-staff-contracts-and-context-d2` | `0a32ce3` | 1053 | #83 |
| D · [#233](https://github.com/nanonoir/Agendoxa/pull/233) | `feat/83-audited-role-admin-d2` | `3d96cf8` | 1652 | #83 |
| E · [#234](https://github.com/nanonoir/Agendoxa/pull/234) | `feat/83-membership-http-d2` | `8842e58` | 910 | #83 |
| F · [#235](https://github.com/nanonoir/Agendoxa/pull/235) | `feat/83-staff-crm-d2` | `31aee30` | 1334 | #82 / #83 web |
| G · [#236](https://github.com/nanonoir/Agendoxa/pull/236) | `feat/84-tenant-profile-d2` | `34a40bd` | 1035 | #84 — migración `0014` |
| H · [#237](https://github.com/nanonoir/Agendoxa/pull/237) | `feat/84-public-regular-hours-d2` | `8e6763c` | 1048 | #84 |
| I · [#238](https://github.com/nanonoir/Agendoxa/pull/238) | `feat/84-public-profile-cta-d2` | punta de rama tras [cierre D2](../completed/identity-d2-reconciliation.md); código en `8305173` | 779 manual (código/pruebas/SQL, sin docs) | #84 — CTA y landing |

PR independiente [#229](https://github.com/nanonoir/Agendoxa/pull/229), recomendado **antes** del stack (base `develop`, no encadenada): `fix/115-messaging-session-digest` `bb9f8f0` (~84 líneas) — digest de sesión alineado con Identity; defecto preexistente en `develop`; re-revisión focal **PASS**; requiere revisión del carril Mensajería.

La evidencia D1A en [identity-d1-reconciliation.md](../completed/identity-d1-reconciliation.md) no se modifica (numeración `0008`–`0012` y ramas `*-d1` / `*-ready`).

## Trabajo restante, criterios y orden

| Orden | Entrega local y aceptación | Límite o dependencia real |
|---|---|---|
| 1 · IAM-02 #81 | Extraer la composición privada real de Catalog del arnés de pruebas a una frontera explícita reutilizable. Usar sesión, contexto, checker, guard, idempotencia y auditoría definitivos; probar HTTP cruzado, revalidación y rollback. Preparar esa composición para el runtime de entrega 4. | La frontera HTTP de Reservas #31 y Clientes #96 pertenece a Gonza. No crear rutas paralelas. `/me` pertenece a IAM-04. |
| 2 · PLT-01 #85 | Verificar inventario de POST materializados. Conservar exclusiones de sesión. Cerrar TD-08 con purga acotada de plataforma, reutilizando el índice; evidencia de borrado, límite, carreras y no afectar replay activo. | Clientes #96 especifica composición poscommit, sin escritor HTTP desplegable en la base. Antes de ampliar el protocolo sobre un consumidor real, presentar Multiple Choice. No reintentar efectos ya confirmados. |
| 3 · AUD-01 #87 | Conservar los eventos reales de Catalog e IAM-01; auditar mutaciones reales adicionales en sus transacciones. Los escritores de roles de este carril se entregan con IAM-04, no como implementación paralela. | Restricciones #96 (Gonza), takeover/handback e IA global #113–#115 (Mensajería, Nahuel), precio acordado (Reservas/pagos, Gonza) y DAT-01 #131 (Nahuel) requieren escritores o procedimiento de sus dueños. Informar estado real y no usar dobles como aceptación. |
| 4 · IAM-01 #30 | Completar runbook local: aprovisionar cuentas POSIX nominadas/SSH, mapa protegido, privilegios mínimos y conexión de base, verificaciones sin secretos y chequeo de colisiones. Repetir smoke POSIX solo si cambia el comportamiento. | Validación del host, base y cuentas reales del piloto requiere acceso separado. No acceder a producción. |
| 5 · IAM-03 #82 entrega 4 | Reutilizar `IdentityModule`, `SessionHttp` y los cuatro contratos de sesión. Configuración validada de runtime y composición por defecto cuando está configurada; transporte único mediante rewrite `/api` y cookie SSR allowlisted. Probar navegador con PG18: login 0/1/N, logout, expiración, revocación en pestañas, `503` distinguible de `401`, Origin/CSRF. | Coordinar con ACC-01 #102 (Nuria), layout compartido con Agus y configuración de proxy/Origin con OPS-01. No duplicar #102 ni decidir ingress productivo. La autorización local de entrega 4 está otorgada; no presume acuerdo de integración externa. |
| 6 · IAM-04 #83 | Contratos primero: `TenantContextView`, permisos, roles y membresías con CFG-05 #107 y ACC-01. Implementar `/me`, lectura de permisos/roles/membresías y comandos de roles y membresías; mutaciones non-delegable, permisos efectivos, ADMIN inmutable, último Admin, auditoría y aislamiento. Usar Idempotency-Key en POST de roles y `MembershipCommands` para reasignar/desactivar. | G-5 deja alta al operador; invitaciones siguen diferidas en #133. No publicar contratos provisionales como definitivos sin verificar sus consumidores. |
| 7 · IAM-05 #84 | Contrato compartido y fixtures; `GET/PATCH` privado con autoridad de tenant, proyección pública allowlisted por slug, caché contractual y catálogo real. Incorporar horarios y conexiones reales únicamente cuando sus lectores puedan componerse. Probar 404, aislamiento y no filtrar datos privados. | CAT-02 #89 (Gonza, [#191](https://github.com/nanonoir/Agendoxa/pull/191)) para horario; MSG-04 #113 (Nahuel/Mensajería) para CTA operativo multinúmero según MSG-01. No convertir ausencia de integración en lista vacía que simule éxito. |

## Validación y progreso

Por corte: Implementer, Reviewer independiente, corrección y revalidación cuando corresponda; Node 24, PG18 aislado, builds y checks afectados, HTTP y casos de autorización, rollback, concurrencia, redacción y contrato. Por cambio de esquema: `db:check`, desde vacío y upgrade poblado. Registrar evidencia y SHA exactos; los bloqueos de dueños no frenan los cortes independientes.

Primer corte local (historial pre-D2): `feat/81-catalog-authority-adoption`, parte de `3a31bfe`. Reviewer **PASS** en Node `24.23.0` y PG `18.7`: 29 integraciones y 9 pruebas de grafo. La sonda de Nest comprobó una única instancia de Identity al compartir el mismo objeto de `IdentityModule.register()`, y rechazo de la composición si falta HTTP.

Cadena D2 local validada hasta IAM-05 CTA: autovalidación en `f18e2a8` (739 unit, 29 E2E, 124 DB, 264 API integration, 62 web; upgrade `0009`→`0014`) y revisión independiente con navegador real **PASS** tras remedación (`8305173` en `feat/84-public-profile-cta-d2`). La publicación A–I (#230–#238) y #229 está autorizada y abierta; integrar requiere aprobación y autorización de merge.

D1A–D4A se preservan. Siguiente corte: purga TD-08 mediante mantenimiento de plataforma, por lotes con límite temporal y de filas, sin borrar replay vigente ni introducir un scheduler paralelo; proveer la invocación para planificación operativa externa, sin instalarla en un entorno real.

**Purga TD-08 — PASS:** Reviewer comprobó 9 integraciones, 3 unitarias y una sonda de índice/deadline en Node `24.23.0`/PG `18.7`. Implementer comprobó 20 integraciones incluyendo replay existente, 9 unitarias de plataforma, builds y smoke del CLI. No hay nueva migración. La implementación y el runbook de purga están listos localmente; programarla, otorgar la credencial de mantenimiento y alertar por backlog son pasos de provisión. Los cuatro POST materializados son los dos de Catalog (adoptados) y las dos excepciones expresas de sesión. No hay escritor HTTP poscommit materializado: no corresponde alterar D4A ahora.

**Auditoría:** no se agrega un segundo escritor para #96, #113–#115, cambios de precio acordado o #131. Las mutaciones de roles se auditan cuando se entreguen en IAM-04. Ya están conectados Catalog (precio de lista), altas, membresías y comandos de operador.

**IAM-01 operativo:** [runbook de aprovisionamiento y smoke](../../references/operator-console-runbook.md), commit `5b24266`. No se configuró ni utilizó el piloto.

**IAM-03 runtime:** configuración opt-in en el arranque real, Origin y perfil coherentes, una sola instancia de Identity con Catalog. Revisión independiente: 16 unitarias y 5 pruebas PG de runtime, PASS del código; corregida la línea histórica del estado del plan. Autovalidación: 31 PG, 12 E2E, build y checks. Falta transporte web y evidencia de navegador; proxy/IP y capacidad productiva siguen con OPS-01.

**IAM-03 transporte de referencia:** rama `feat/82-same-origin-session`, base `2dd3997`. Implementer probó Nest + Next + PG real y Chromium: cookie/Origin/CSRF, 0/1/N, logout entre pestañas, revocación selectiva, `Retry-After` y caída temporal sin logout falso. Reviewer comprobó expiración, build de web en producción y, tras corregir tres hallazgos, dio **PASS** en Orca sobre PostgreSQL: confirmación explícita ante login incierto, páginas dinámicas con flag al arrancar y logout 0/N. La prueba HTTPS independiente en `abba036` confirmó en Chrome `__Host-agendoxa_session` con Secure, HttpOnly, Path `/` y sin Domain, reenvío SSR y borrado tras logout con TLS local descartable. UX final de ACC-01 e infraestructura productiva permanecen fuera de la aceptación local.

**Cortes IAM-04:** publicar primero schemas/fixtures y OpenAPI compatibles con los mocks existentes de CFG-05 (`protected_role`, `role_name_taken`, `membership_inactive`, `last_active_admin`), junto a `/me` real sobre la autoridad de IAM-02. Después, endpoints de Admin: rol nuevo con replay antes de commit, cambio de nombre y reemplazo de permisos con auditoría, y listado/reasignación/desactivación de membresías reutilizando IAM-01. No alta/invitación por HTTP. Conservar trazabilidad de 403/404/409 y separar validación del hardware/ingress del piloto.

**IAM-04 contratos y `/me`:** revisión independiente con Node `24.23.0` y PG `18.7`: 20 pruebas de contratos, 2 de compatibilidad CFG-05, 6 PostgreSQL, tipos y lint. Reconciliado el texto canónico de CON-02: no se promete `POST /memberships` y los conflictos están enumerados. Quedan endpoints de administración y conexión del consumidor real.

**IAM-04 roles:** endpoints reales de roles y permisos en la misma Identity. Reviewer **PASS** después de comprobar 22 integraciones y build API en Node `24.23.0`/PG `18.7`. Se corrigió el replay de `409 role_name_taken` para que no pueda producir una nueva escritura después de liberar el nombre, y se preservó el `403` de no-Admin antes de validar los inputs de mutación. D4A no cambia: resultado, efecto y evento se resuelven antes del commit; el estado transitorio no se memoriza.

**D1A y cortes posteriores:** se aceptó localmente la cadena que une ACC-01, membresías, gestión de personal y CFG-01 con Identity real. Ver el [plan de reconciliación D1A](../completed/identity-d1-reconciliation.md) para ramas, evidencia transversal y numeración histórica `0008`–`0012`. El cierre D2 está en [identity-d2-reconciliation.md](../completed/identity-d2-reconciliation.md). El perfil privado y el horario semanal usan PostgreSQL real. No se cerró ningún issue con estos planes.

> Numeración D2: la deuda que este plan llama `TD-08` (retención de idempotencia) es hoy `TD-09`, porque `develop` ocupó `TD-08`. Los resultados fechados conservan el nombre original.

**IAM-05 completo (D2):** `GET /api/v1/public/businesses/{slug}` está montado en la aplicación por defecto, sin depender de la configuración de Identity, WAHA ni jobs. Los enlaces salen del lector de MSG-04 (`listPublicWhatsappLinks`) por la superficie exportada de Mensajería, y la landing lo consume con el contrato compartido. Reemplaza lo dicho arriba sobre el perfil sin montar. La ubicación sigue `null` (API-Q-10).

**Pendientes externos vigentes (D2):**

- **AUD-01 #87:** los escritores de toma/devolución e IA ya existen en `develop`, pero Mensajería usa `NoopMessagingAuditWriter`; adoptar la auditoría sigue siendo de su dueño. Siguen igual las restricciones de clientes #96, el precio acordado y DAT-01 #131.
- **PLT-01 #85:** programar la purga, otorgar su credencial de mantenimiento y alertar por backlog; no hay consumidor HTTP poscommit materializado.
- **OPS-01 #126:** host, base y cuentas del piloto, ingreso/proxy, límite por IP, secretos y capacidad.
- **Plataforma:** la validación en esos entornos reales y la planificación operativa quedan fuera de la aceptación local.

**Convivencia con Mensajería (D2):** el runtime arranca con y sin Identity; las rutas de Mensajería conservan su contexto y su `PERMISSION_CHECKER` propios (las claves `messaging.*` no están en el catálogo de Identity: roles personalizados no pueden otorgarlas y migrar el checker a Identity negaría incluso a Admin). Ese checker no considera el estado del usuario; membresía inactiva devuelve `403`, no `404`. Toma/devolución e IA siguen con `NoopMessagingAuditWriter` en Mensajería; `audit_actor_kind` no incluye actor IA.

Digest de sesión: en `develop`, Identity hashea los 32 bytes del token y Mensajería el texto de la cookie → `401 session_invalid` tras login real. Corrección en `fix/115-messaging-session-digest` `bb9f8f0` (recomendada antes del stack de publicación); re-revisión focal **PASS** con login Identity y lectura/mutación de Mensajería.

HTTPS y origen: con perfil `https`, Mensajería requiere `SESSION_COOKIE_NAME` y `CRM_ALLOWED_ORIGIN` alineados con Identity. Sin `CRM_ALLOWED_ORIGIN` en desarrollo, Mensajería puede aceptar un `Origin` incorrecto. Detalle en [TD-10](../tech-debt-tracker.md) y [TD-11](../tech-debt-tracker.md).
