# Identity — Reconciliación D1A

## Objetivo y límites

Sobre `origin/develop` `38933e3` con CAT-02 #191/#199/#202 y ACC-01 #200, construir una cadena local de reemplazo de #193–#198 y reaplicar los cortes locales posteriores. D1A aprobado. Conservar todas las ramas publicadas y la rama local anterior hasta `c82b6fd`; no merge, push, issue/Project ni producción. El perfil/horario público no se habilita sin el lector real de MSG-04.

## Ejecución

1. Reaplicar los seis cortes con sus bases nuevas. Al copiar una entrega, excluir solo sus archivos de migración propuestos; volver a generar su migración equivalente en la cadena nueva, con la misma semántica y sus SQL manuales. `0007_availability-history` integrado queda byte por byte, incluido su snapshot. Ningún branch publicado cambia.
2. Reaplicar composición Catalog, mantenimiento, runbook, runtime, roles/membresías, perfiles y horarios desde `c82b6fd`. En la entrega web conservar el transporte, la UI y los contratos de ACC-01 #200; portar solo garantías faltantes y adaptar los consumidores del carril a esa única implementación. No reintroducir los módulos alternativos de transporte.
3. Numeración candidata: `0008` catálogo de permisos → `0009` idempotencia → `0010` auditoría → `0011` email → `0012` `tenant.manage`. **Coordinación Messaging:** estas posiciones son locales y no se reservan en remoto. Propuesta de integración Identity primero y Messaging a continuación de la última entrada integrada; si Messaging entra primero, reconciliar únicamente la nueva copia aún local contra ese journal real ya fusionado (rerun/append solo en copias no publicadas). Un escritor del journal a la vez. Antes de cualquier publicación, confirmar si alguien aplicó #193–#198 fuera de bases descartables y volver a verificar el orden con el responsable de Messaging.
4. Revisión independiente de preservación del trabajo integrado, migraciones desde vacío y upgrade poblado desde CAT-02, colisión de email, validaciones API/web, browser de sesión y consumidores, y presupuesto por base real. Los criterios de piloto y las adopciones de escritores ausentes quedan abiertos y se distinguen de la validación local.

## Progreso y validación

- Fetch confirmado `38933e3`; ramas publicadas intactas. Reconstruidos los seis cortes en ramas `*-reconciled`, punta `890e8b3`; conservaron el SQL integrado `0000`–`0007`, incluida la historia de disponibilidad. La nueva cadena llega hasta `0011_users-email-case-insensitive`.
- Reaplicados Catalog, purga, runbook, runtime, contratos `/me`, roles y la parte HTTP de membresías en ramas locales (hasta `6aa4eea`). El transporte reemplazado por ACC-01 no se reaplicó: se actualiza su implementación canónica y después se reconectan las pantallas de personal/perfil. Preflight PG/API en curso; no marcar reconciliación ni tickets como completos hasta verificar los resultados.
- Preflight API **PASS** en `6aa4eea`: Node `24.23.0`, PostgreSQL `18.7` descartable, builds shared/database/API y `db:check`; **63 pruebas PostgreSQL** en seis suites (ventanas CAT-02, reservas, onboarding, runtime real, roles y membresías). No cubre todavía el navegador reconciliado ni el upgrade poblado final.
- Sonda directa del orquestador `0007`→`0011`, Node `24.23.0`/PG `18.7` descartable: preservó calendario RESOURCE archivado, atribución de excepción retirada, cierre `24:00`, sesión, membresía y email legado. El `CHECK` de CAT-02 aún rechaza archivar un calendario TENANT. Una colisión de email abortó el lote pendiente entero, sin dirección en el error y con las dos cuentas intactas. La primera ejecución del reviewer falló por capacidad del proveedor: no se presenta esa sonda como revisión independiente.
- Transporte ACC-01: revisión en Orca con Node `24.23.0`/PG `18.7` comprobó login, logout, recuperación de sesión tras caída y redirección por expiración. Primer veredicto **FAIL**: el guard de rutas aún permitía que la normalización de un segmento codificado sacara la solicitud del prefijo API. Corregir y revalidar antes de conectar consumidores de ese helper. No se probó ingress de producción en esa pasada.
- Revalidación del transporte **PASS**: 5 pruebas Node `24.23.0`. El helper usa la URL validada, rechaza rutas ambiguas antes de `fetch`, no sigue redirects ni reintenta; las cuatro operaciones de sesión mantienen sus rutas fijas. Se conserva G-6 de ACC-01: un rewrite de desarrollo y en producción `/api` a cargo de ingress, no un proxy Next adicional.
- Personal en ACC-01: 15 pruebas Node `24.23.0` (incluyen mismo intento con 408/5xx, cambio de cuenta y Web Crypto en HTTP); en Orca, el API real/PG `18.7` respondió `201` al alta y `200` al cambio de rol con una sola fila de replay. Esa revisión de navegador usó Node 26; la siguiente validación transversal usará exclusivamente Node 24. El flujo conserva CFG-05 mock y el enlace de Catalog de #201.
- Durante el trabajo apareció `develop` `86bf10d` (#206–#207, agenda). Sus cambios no tocan Drizzle, el API ni el cliente canónico; no se solapan con el diff confirmado del carril. Incorporar esos commits como base de las copias listas y probar la composición web en esa punta; conservar las copias intermedias.
- API reconciliado hasta `f67b832` (+ `0012_tenant-manage-permission`): **66 integraciones PostgreSQL** en ocho suites (perfil privado/público, `/me`, roles, replay, purga, ventanas y operaciones del operador), Node `24.23.0`/PG `18.7`, `db:check`, builds, lint y typecheck. Las pruebas parten de bases vacías; evidencia del upgrade poblado permanece separada.
- Rama final candidata `feat/84-live-business-profile-crm-ready` (`8bea494`, punta de trabajo local `bd12f4d`) y 18 cortes predecesores `*-ready`, construidos sobre `86bf10d` sin conflictos ni movimientos de refs publicadas. El diff de las copias anteriores solo suma los cambios de agenda de #206/#207. Todos los cortes respetan el máximo de 2.000; el mayor tiene 1.942 líneas de código/pruebas/SQL.
- Sonda `0011`→`0012` en dos bases pobladas: insertó el permiso delegable cuando faltaba, conservó la política preexistente cuando existía, y una segunda ejecución no duplicó la fila. Ambas bases terminaron en 13 migraciones.
- Revisión transversal de navegador **PASS** (Node `24.23.0`, PostgreSQL `18.7` aislado, API y web reales): rewrite de desarrollo ACC-01, `/me` SSR, edición de perfil, alta de rol con grants y membresía, viewer y caída/recuperación de sesión. **33** pruebas focalizadas Node/web; web lint, typecheck y build correctos.

## Implementation Outcome

### Implemented

- Cadena local D1A completa: seis referencias publicadas originales intactas; migraciones CAT-02 `0000`–`0007` preservadas; numeración local `0008`–`0012` (permisos, idempotencia, auditoría, email insensible al caso, `tenant.manage`) sin migración nueva desde Messaging.
- Reaplicación de los seis cortes reconciliados y composición posterior (Catalog, runtime, `/me`, roles, membresías, perfiles/horarios HTTP) sobre `develop` `86bf10d`, con transporte canónico ACC-01 y consumidores del carril adaptados a esa implementación única.
- Rama estable de código `8bea494` y worktree final `feat/84-live-business-profile-crm-ready` (`bd12f4d`), 18 cortes `*-ready` encadenados; presupuesto por base respetado (máximo 1.942 líneas).

### Deviations from Design

Ninguna material respecto a D1A y al alcance de reconciliación local acordado. La secuencia de coordinación con Messaging queda registrada como propuesta operativa (Identity primero; si Messaging integra primero, rerun/append solo contra el journal fusionado real en copias aún no publicadas), no como desvío de semántica de migraciones.

### Validation

| Fase | Entorno | Evidencia |
|---|---|---|
| Preflight API | Node 24.23.0, PG 18.7 | **PASS** — builds, `db:check`, **63** integraciones PostgreSQL (seis suites) |
| API reconciliado | Node 24.23.0, PG 18.7 | **PASS** — **66** integraciones (ocho suites), lint y typecheck |
| Upgrade poblado | PG 18.7 descartable | Historia y colisión email `0007`→`0011`; permisos `0011`→`0012` idempotente en dos bases pobladas (13 migraciones finales) |
| Transporte y personal ACC-01 | Node 24.23.0 | **PASS** — 5 + 15 pruebas Node; corrección del guard de rutas API revalidada |
| Composición web/navegador | Node 24.23.0, PG 18.7 aislado | **PASS** — rewrite dev, `/me` SSR, perfil, roles/membresía, viewer, outage recuperable; **33** pruebas focalizadas; web lint/type/build |

Sin merge, push, issue/Project ni activación productiva con este cierre de alcance D1.

### Follow-up

- Publicación de la cadena local y adopción por otros dueños HTTP; permanece en [identity-lane-integration.md](../active/identity-lane-integration.md) y planes IAM activos.
- CTA y lector real MSG-04 para perfil/horario público; ingress de producción OPS y mapeo de operador en entorno productivo (la validación local no los certifica).
- Confirmar con Messaging el orden del journal antes de publicar; si Messaging integra primero, reconciliar solo copias locales no publicadas contra el journal remoto fusionado.
- Cierre de tickets/issues solo cuando el alcance total de cada ticket esté entregado y aceptado en remoto; este plan cierra únicamente el alcance D1 de reconciliación local.

### Base final y referencias locales

Último fetch validado: `origin/develop` `b613260` (#204). Se copiaron los cortes otra vez sin alterar referencias previas. El runtime en `61a7f62` solo difiere de la punta validada de `86bf10d` por los contratos/fixtures de #204; Drizzle y los fuentes de API/web son idénticos. Comprobación sobre `b613260`: Node `24.23.0`, build shared, **24 pruebas de contrato** (free slots, staff y perfiles), typecheck web, `db:check` y diff limpio. Los resultados de navegador y PostgreSQL de `86bf10d` aplican a los fuentes y el esquema que no cambiaron.

| Corte de reemplazo | Rama local | Punta |
|---|---|---|
| IAM-02 | `feat/81-tenant-authorization-d1` | `3f6b102` |
| PLT-01 | `feat/85-http-idempotency-d1` | `d3d646a` |
| AUD-01 | `feat/87-administrative-audit-d1` | `2e799f2` |
| IAM-01 alta | `feat/30-operator-onboarding-d1` | `06c35cd` |
| IAM-01 membresías | `feat/30-protected-memberships-d1` | `fbc0a36` |
| IAM-01 CLI | `feat/30-operator-cli-d1` | `37c4b3f` |

Los cortes posteriores se conservan en ramas `*-d1`, hasta `feat/84-live-business-profile-crm-d1`. Los seis publicados #193–#198 conservan sus puntas originales. La numeración `0008`–`0012` describe esta copia, no una reserva en remoto ni autorización de publicación.

> Numeración D2 (2026-12-10): al integrar `develop` `488b539`, la cadena propia se regeneró con el mismo SQL como `0010_permission-catalog`, `0011_http-idempotency`, `0012_administrative-audit`, `0013_users-email-case-insensitive` y `0014_tenant-manage-permission`. Los números, SHA y ramas de arriba son la evidencia fechada de D1A.
