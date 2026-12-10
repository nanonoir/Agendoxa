# IAM-01 · Alta del primer Admin, membresías y operador (#30)

## Objetivo y contexto

Alta y administración del piloto conforme a G-5 y [diseño IAM-03](../../design-docs/iam-03-authentication.md): operador local acreditado, recuperación por operador, desactivación global solo por operador, sin invitaciones, sin HTTP público de instancia y sin trabajo de IAM-04/05. Consume [IAM-02](iam-02-tenant-authorization.md) y [AUD-01](aud-01-administrative-audit.md).

## Ejecución y aceptación

1. Crear negocio, rol de sistema ADMIN y primera membresía activa con su auditoría en una transacción de bootstrap; no intentar adquirir el guard de un tenant que aún no existe. No enlazar o resetear implícitamente una cuenta preexistente por coincidencia de email. Aplicar una política de canonicalización compartida (D3); revisar seed, unicidad y datos representativos sin exponer PII o hashes. Reusar bcrypt acotado y el límite de 72 bytes, escribir el formato admitido en `credential_ref`; no convertir valores desconocidos ni truncar la contraseña.
2. Implementar comandos de membresía: atribución histórica intacta, recursos del mismo tenant, permisos reales y check dentro del guard. Bloquear primero tenant(es) en orden estable, luego usuarios en orden estable, después filas de membresía/rol o sesión según el comando. Contar como Admin elegible solo membresía activa, rol de sistema ADMIN y usuario activo; `0004` no sustituye este último filtro. Mantener los triggers existentes; clasificar conflictos/rollback y volver a evaluar la operación completa si corresponde reintentar.
3. Adaptar reset y desactivación reusando sus operaciones; para revocación total sin cambio de contraseña reutilizar el predicado de sesiones vivas y la primitiva interna de revocación, sin reutilizar `revoke-others` ni falsear un reset. Extender la frontera transaccional solo lo necesario para que el audit append sea atómico. Documentar en DOM-02 la TEN-Q1 ya decidida por G-5. Desactivación global conserva lectura de tenants, locks ordenados y revalidación del conjunto tras bloquear usuario; sesión global nunca toma lock de tenant después del usuario. Revisar el caso de reset/revocación para no introducir ese orden inverso mediante FKs de auditoría.
4. Comando local interactivo con identidad nominada verificable, allowlist/configuración de instancia, confirmaciones y captura oculta que falla cerrada sin TTY. No aceptar principal o contraseña por argumentos, ni guardarlos en historial o logs. Adaptador delgado sobre los mismos casos de uso; sin un servicio persistente nuevo.

## Progreso, validación y resultado

D3A aprobado: [normalización completa del email](../../design-docs/iam-03-authentication.md#ownership-and-persistence) sin fusionar colisiones ni transformar contraseñas. Cortes estimados: bootstrap/altas; membresía protegida; composición de operador y credenciales/global. Cada corte incluye sus pruebas y auditoría cuando escribe. Verificar rollback del alta, dos últimos Admin con conexiones independientes, carreras de desactivación con afiliaciones y login/reset/revocar, operación sobre dos negocios y preservación del historial. Usar [matriz común](identity-lane-coordination.md#validación). La prueba operativa local y el despliegue con identidad nominada son evidencias distintas.

**Incremento 4 — alta y cuentas:** `feat/30-operator-onboarding` parte de `837d69a`. Implementer entregó alta atómica con auditoría, cuenta global con política compartida de email y `0010_users-email-case-insensitive`. Reportó 160 unitarias, 88 pruebas PostgreSQL de API y 92 de base de datos, más lint, tipos, formato y `db:check`. Queda la aceptación independiente (incluidos datos legados y carreras de usuario/membresía); todavía no se expone un ingreso operativo ni se inicia IAM-04/05.

Primera revisión: upgrade poblado y colisiones comprobados independientemente, y build API correcto. El banco de esa revisión plegaba ASCII correctamente, pero solo cubría `en_US.utf8` y Vitest usó Node 26. Antes de aceptar el incremento se fijó el plegado ASCII en aplicación y SQL (índice, migración, login e incidentes). Fix comprobó `I`/`i` bajo ICU turco y Reviewer dio **PASS** con 26 pruebas de alta/sesión en Node `24.23.0` y PostgreSQL `18.7` con esa configuración. La migración acepta filas legadas no conflictivas y aborta con SQLSTATE `23505` sin mostrar direcciones si hay una colisión. Corte 4 aceptado localmente; entrega de referencia `8457a18`.

**Incremento 5 — membresías:** `feat/30-protected-memberships` parte de `8457a18`. Implementer entregó altas por operador y reasignación/desactivación por Admin como comandos de aplicación, sin migración ni HTTP. Reportó 50 pruebas de integración de API con PostgreSQL, tipos, lint y formato focalizado. La revisión independiente comprueba que un usuario desactivado no cuenta como Admin elegible, que las carreras usan conexiones separadas y que el historial y el registro atómico sobreviven a los cambios autorizados.

Reviewer dio **PASS** en Node `24.23.0` y PostgreSQL `18.7`: 12 pruebas de membresía, 5 de composición, build, lint, tipos y formato focalizado. Sondas adicionales comprobaron el error diferido del trigger y las carreras de reasignación/alta contra desactivación global; no se inyectó `40001` (no hay reintento ciego en el runner). Corte 5 aceptado localmente; entrega de referencia `e61d611`; no hay endpoints privados de membresía ni cambios de esquema.

**Incremento 6 — consola y operaciones globales:** `feat/30-operator-cli` parte de `e61d611`. Implementer entregó consola de instancia, reset, revocación total y desactivación con auditoría; informó 21 pruebas unitarias nuevas de consola, 10 pruebas PostgreSQL nuevas y 64 regresiones PostgreSQL, además de lint, tipos y formato. Ya comprobó rechazo sin terminal; la revisión independiente comprueba también la consola compilada, las garantías del TTY y los requisitos de despliegue. No se debe confundir un banco POSIX descartable con los operadores configurados en el piloto.

Primera revisión independiente: builds, 25 unitarias y 10 de integración en Node 24/PG 18.7, más el binario compilado en un pseudo-TTY POSIX con un usuario mapeado (sin eco de contraseña) y rechazos de root, uid inconsistente, cuenta no mapeada y pipes. La revisión reprodujo una carrera local al sustituir un directorio bajo un ancestro no confiable. Se corrige antes de aceptar, junto con la decodificación de entradas UTF-8 divididas en varios chunks.

Revalidación independiente **PASS** en Node `24.23.0`: builds y 23 pruebas focalizadas. En Linux, 2.028 sustituciones del directorio no lograron atribuciones falsas; rutas inseguras y enlaces fueron rechazados antes de conectar a la base. Un pseudo-TTY real conservó UTF-8 fragmentado sin eco. Corte 6 aceptado localmente; entrega de referencia `94c5890`.

**Cierre local del plan:** los tres cortes aceptados en el carril identity (`8457a18`, `e61d611`, `94c5890` en la línea `feat/30-operator-cli`). Sin escrituras Git, publicación ni cambio de estado del issue #30 con este archivo; el issue permanece abierto hasta integración/publicación coordinada.

## Implementation Outcome

### Implemented

- Alta transaccional de negocio, rol ADMIN de sistema y primera membresía activa con auditoría administrativa; política D3A de email compartida y migración `0013_users-email-case-insensitive` con unicidad case-insensitive (plegado ASCII en aplicación y SQL; generada como `0010` y regenerada tras integrar `develop`, por lo que la evidencia fechada la nombra `0010`).
- Cuentas globales y sesión sin enlazar cuentas preexistentes por coincidencia de email; `credential_ref` con bcrypt acotado sin truncar contraseñas.
- Comandos de membresía por operador (alta/attach) y por Admin de tenant (reasignación/desactivación) con locks ordenados, permisos reales dentro del guard, historial preservado y criterio de Admin elegible (membresía activa + rol ADMIN + usuario activo).
- Reset por operador, revocación global de sesiones sin cambio de contraseña y desactivación global con auditoría atómica, reutilizando primitivas de IAM-03 y respetando TEN-Q1/G-5.
- Consola local interactiva (`operator:console`): identidad nominada verificable, configuración de instancia fail-closed, confirmaciones tipadas, captura oculta sin TTY/argumentos; adaptador delgado sobre los mismos casos de uso.

### Deviations from Design

Ninguna en el alcance de los tres cortes aceptados localmente. La consola POSIX y el rechazo explícito de Windows siguen el diseño IAM-03; no hay registro por defecto en `AppModule` ni superficie HTTP de instancia en este plan.

### Validation

| Corte | Entrega | Entorno | Evidencia independiente |
|---|---|---|---|
| 4 — onboarding | `8457a18` | Node `24.23.0`, PG `18.7` (incl. locale turco) | **PASS** — 26 pruebas reales de alta/sesión; upgrade poblado `0009`→`0010`; colisión sanitizada (`23505` sin exponer direcciones); build API |
| 5 — memberships | `e61d611` | Node `24.23.0`, PG `18.7` | **PASS** — 12 pruebas de membresía + 5 de composición; sondas de carrera y trigger diferido; build, lint, tipos, formato |
| 6 — CLI / global | `94c5890` | Node `24.23.0`; Linux POSIX TTY | **PASS** — 23 pruebas unitarias revisadas (más 25 unitarias y 10 PG en primera pasada); pseudo-TTY compilado; 2.028 sustituciones de directorio sin bypass; implementer: 64 regresiones PostgreSQL adicionales |

No se certificó en este cierre el despliegue real con SSH, cuentas, ACL, mapeo y credenciales de base del piloto (evidencia operativa distinta de las pruebas locales).

### Follow-up

- Mantener el issue #30 **abierto** hasta integración, publicación y aceptación coordinada del carril (este plan no equivale a cierre de issue).
- Integración/publicación: registro en `AppModule`, endpoints HTTP IAM-04/05 y activación por defecto quedan fuera del alcance entregado aquí.
- Certificar operación en instancia real: operadores nominados, `AGENDOXA_OPERATORS_FILE`, límites de acceso a `DATABASE_URL` y sesión SSH interactiva.
- Los resultados transversales y la cadena de publicación pendiente están en el [plan coordinador](identity-lane-coordination.md).
