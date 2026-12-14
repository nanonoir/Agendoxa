# @agendoxa/database

Persistencia PostgreSQL/Drizzle para el servidor. El [primer incremento REP-02](../../docs/design-docs/rep-02-core-persistence.md) incluye 17 entidades del núcleo. [IAM-03](../../docs/design-docs/iam-03-authentication.md) agrega `user_sessions` para sesiones del usuario global. El frontend no debe importar este paquete.

## Arranque local

Desde la raíz, copiá `.env.example` a `.env` y mantené DATABASE_URL consistente con POSTGRES_*:

```bash
pnpm install --frozen-lockfile
pnpm db:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

PostgreSQL 18 monta su volumen en `/var/lib/postgresql`; el puerto se publica solo en 127.0.0.1 (POSTGRES_PORT, 5432 por defecto). Detener el contenedor conserva los datos. Cambiar las credenciales de inicialización después de crear el volumen no cambia sus usuarios existentes. Los valores del ejemplo son públicos y solo para desarrollo local.

El seed requiere NODE_ENV=development. Agrega demo-barber y demo-club, servicios/recursos, horarios, clientes ficticios, roles y una membresía del operador en cada negocio. Sus IDs son estables y no sobrescribe registros existentes. No crea contraseñas ni login funcional. El catálogo reducido de permisos es un ejemplo de desarrollo.

## Migraciones y conexión

| Comando desde la raíz | Propósito |
|---|---|
| `pnpm db:generate --name change-name` | Generar SQL y snapshot del esquema, sin conexión a PostgreSQL |
| `pnpm db:check` | Comprobar metadata de migraciones; no diferencias contra una base en ejecución |
| `pnpm db:migrate` | Aplicar migraciones pendientes a DATABASE_URL y cerrar el pool |
| `pnpm db:seed` | Cargar los datos de desarrollo de forma repetible |
| `pnpm db:demo-tenant` | Completar un negocio existente con el dataset de Onflowlabs (servicios, equipo, clientes, reservas y las cuentas Staff y Evaluador con contraseña de `DEMO_STAFF_PASSWORD` y `DEMO_EVALUATOR_PASSWORD`, hasheada con bcrypt); ver [tenant de demostración](../../docs/references/demo-tenant.md) |

Para mecanismos SQL: `pnpm --filter @agendoxa/database exec drizzle-kit generate --custom --name change-name`, y editar el SQL creado. Versionar SQL, snapshots y journal juntos. No usar `drizzle-kit push`: no sustituye las migraciones ni sus garantías SQL manuales. Aplicar migraciones desde un único proceso controlado; nunca al iniciar cada instancia de API. Una migración publicada/aplicada es inmutable: se agrega otra para modificarla.

`0001_occupancy-history.sql` contiene la exclusión GiST y los triggers de historial fuera de la DSL. Debe conservarse al generar cambios posteriores. El ciclo Tenant.resource_rotation_cursor → Resource → Tenant es deliberado: las FK se agregan después de crear las tablas y el cursor se carga una vez creado el recurso.

Las referencias operativas incluyen tenant_id; User y Permission son globales por instalación. Los importes se devuelven como strings. Los casos de uso deberán mantener updated_at y resolver permisos, estados y políticas.

`0003_review-invariants.sql` mantiene activos los roles ADMIN/STAFF, exige autor vacío para reservas de WhatsApp y valida attendee_phone opcional en E.164. `0004_review-transactional-guards.sql` protege la última membresía ADMIN activa y exige cerrar las ocupaciones de reservas canceladas o vencidas antes de confirmar la transacción. Si la base ya contiene una reserva en esos estados con un claim activo, la migración se revierte y señala el conflicto para corregirlo antes de reintentar. El alta de negocios, la compatibilidad servicio–recurso y las transiciones completas tienen sus propios [criterios de aplicación](../../docs/design-docs/rep-02-core-persistence.md#application-acceptance-criteria).

Antes de comandos filtrados de API: `pnpm --filter @agendoxa/database build`. DatabaseModule exporta DATABASE_CONNECTION, tipado como DatabaseConnection, con un pool por aplicación, conexión diferida y cierre con NestJS. DATABASE_URL es obligatorio. GET /health sigue siendo una comprobación de vida sin consultar PostgreSQL.

### Cambios de esquema en paralelo

Hay una sola cadena de migraciones. Cada migración nueva ocupa tres lugares:

- el siguiente `idx` en `drizzle/meta/_journal.json`;
- un snapshot cuyo `prevId` es el `id` del snapshot anterior;
- un `when` en el journal.

El migrador aplica una migración solo si su `when` es mayor que el de la última migración aplicada en esa base, y saltea las demás sin avisar. Por eso, dos ramas que generan desde el mismo `develop` compiten por el mismo punto del historial.

Cada tarea desarrolla y prueba su cambio en su rama y en su base local. El orden se acuerda al integrar, no al empezar. Las responsabilidades son por entrega, según los carriles de [BEF-01 #40](https://github.com/nanonoir/Agendoxa/issues/40). Si un cambio afecta tablas o invariantes del otro carril, se avisa y se revisa en conjunto ([gobernanza](../../docs/design-docs/governance.md)).

| Ruta (`packages/database/`) | Uso habitual | Cruce entre carriles |
|---|---|---|
| `src/schema/identity.ts` | Identidad, membresías y tenants (#30) | `tenants` es el padre de las FK por negocio de todas las tablas. `tenant_memberships` es referenciada desde `availability.ts` y `bookings.ts`. `tenants.resource_rotation_cursor` apunta a `resources` |
| `src/schema/catalog.ts`, `availability.ts`, `bookings.ts` | Catálogo y reservas (#31) | Importan `tenants` y `tenantMemberships` desde `identity.ts` |
| `src/schema/customers.ts` | Sin carril asignado | `bookings.ts` la referencia |
| `src/schema/index.ts` | Quien agrega un archivo de esquema | Una línea de export; conflicto trivial |
| `drizzle/*.sql`, `drizzle/meta/*_snapshot.json`, `drizzle/meta/_journal.json` | Cada migración | Punto único de la cadena: dos migraciones simultáneas siempre requieren acordar el orden |
| `drizzle/0001_occupancy-history.sql`, `0004_review-transactional-guards.sql` | Publicadas e inmutables | Triggers de ambos carriles (historial y claims liberados; último Admin). Para cambiar su efecto se agrega una migración nueva; si cambia una invariante, se aplica el nivel que fija la gobernanza |
| `scripts/seed.ts`, `test/persistence.integration-spec.ts` | Cada tarea agrega sus fixtures y casos | Archivos compartidos por ambos carriles |

**Cuando coinciden dos migraciones:**

1. Antes de publicar una migración, revisá si otra rama o PR abierto también cambia `drizzle/`. Si es así, acordá con quien la hizo cuál se integra primero.
2. La primera se integra con la revisión habitual.
3. La segunda incorpora `origin/develop` antes de pedir revisión. Después revisa la cadena actualizada y prepara o revalida sus artefactos junto con quien hizo la primera.
   - Solo regenerá tu propia migración, y únicamente si todavía no se publicó ni se aplicó fuera de bases locales descartables.
   - Para regenerar: quitá su SQL y su snapshot, devolvé el journal a la versión de develop (`git checkout origin/develop -- packages/database/drizzle/meta/_journal.json`), incorporá develop y volvé a correr `pnpm db:generate --name change-name`.
   - Si la migración es `--custom`, guardá su SQL antes para volver a pegarlo.
4. Nunca reescribas una migración publicada o aplicada, ni resuelvas a mano un conflicto en el journal. Si las dos migraciones ya se publicaron y chocaron, coordiná la reconciliación antes de integrar. Una corrección hacia adelante modifica el efecto de una migración aplicada, pero no arregla un journal en conflicto.

**Antes de subir el segundo PR:**

- El diff de `drizzle/` agrega solo un SQL, un snapshot y una entrada al final del journal, sin modificar archivos existentes.
- La migración nueva continúa la cadena de develop:
  - su `idx` es el último de develop más uno;
  - su `prevId` es el `id` del último snapshot de develop;
  - su `when` es mayor que el último `when` de develop.
- `pnpm db:check` pasa sin errores y sin el aviso `timestamp is not greater`.
- `pnpm db:generate` sin cambios en el esquema no genera ningún archivo.
- El SQL nuevo no deshace los triggers y funciones de 0001 y 0004, que la DSL de Drizzle no conoce.
- Se ejecutaron los controles existentes sobre el cambio real:
  - `pnpm db:migrate` sobre una base local que ya tenía aplicada la cadena de develop, incluida la primera migración, y después `pnpm db:seed`;
  - `pnpm db:test:up` y `pnpm test:db`;
  - si el cambio afecta a la API, `pnpm --filter @agendoxa/api test:integration`.

**Qué cubre cada control:**

- `pnpm db:check` no usa una base de datos. Falla si un snapshot está malformado o si dos snapshots tienen el mismo `prevId`. Si los `when` del journal no crecen estrictamente, solo muestra un aviso y termina bien. No compara el esquema TypeScript con los snapshots, no valida el SQL y no detecta conflictos entre triggers.
- Las pruebas con PostgreSQL ([Pruebas de integración](#pruebas-de-integración)) aplican la cadena completa sobre una base hija vacía y comprueban seed, restricciones, triggers y concurrencia. Como parten de una base vacía, no prueban la actualización de una base que ya tenía la cadena anterior: eso lo cubren el `when` del journal y `pnpm db:migrate` sobre la base local.

Evidencia previa: en #29 (REP-02), una base aislada con 0000–0003 aplicó 0004 sobre datos existentes, y una generación posterior no produjo cambios. #35 (DOC-02) incorporó `db:check` y las suites PostgreSQL al CI de los PRs hacia `main`, e INT-03 (#54) lo extendió a los PRs hacia `staging`. En PRs hacia `develop` se ejecutan localmente. El flujo con dos ramas simultáneas todavía no se ensayó: se verifica con los controles anteriores la primera vez que coincidan dos migraciones reales.

## Pruebas de integración

```bash
pnpm db:test:up
pnpm test:db
pnpm --filter @agendoxa/api test:integration
```

postgres-test usa tmpfs y POSTGRES_TEST_PORT (5433 por defecto). DATABASE_URL_TEST debe nombrar una base `_test`. Los tests crean una base hija única y eliminan solo esa base; el rol necesita CREATEDB, disponible en el servicio local. No reinician la base de desarrollo. Los tests unitarios/HTTP siguen independientes de PostgreSQL.

Se verifican migraciones y seed repetidos, FK por negocio, unicidad por alcance, importes y rangos, fragmentos privados, rollback, historial inmutable y conexión y cierre de NestJS. Las pruebas de concurrencia cubren solapamientos, la pérdida de membresías ADMIN y la carrera entre cancelar una reserva y adquirir una ocupación.

Las FK protegen referencias por negocio. [REP-03 #16](https://github.com/nanonoir/Agendoxa/issues/16) verificará el aislamiento de lecturas con contexto de tenant validado y dos negocios. La adopción de RLS sigue en revisión bajo TEN-Q5. Los workflows completos de pagos, permisos, reservas, espera y jobs corresponden a otros incrementos.
