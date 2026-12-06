# Agendoxa

**Reservas inteligentes. Gestión más simple.** Agendoxa es una propuesta de plataforma multi-tenant para reservas y atención al cliente, desarrollada en equipo en el contexto del bootcamp Devlights.

> **Estado actual:** página web inicial, API de salud, contratos compartidos, primer incremento de persistencia PostgreSQL/Drizzle con 17 entidades, migraciones y pruebas, y un módulo de referencia de punta a punta: la consulta pública de servicios activos de un negocio. Todavía no implementa casos de uso de reservas, CRM, autenticación ni integraciones de WhatsApp, IA o pagos.

## Propuesta y alcance

La propuesta apunta a negocios de servicios, como barberías y clubes deportivos: sus clientes gestionarían reservas por WhatsApp y el personal operaría desde un CRM mobile-first. Una landing informativa dirigiría a WhatsApp, sin permitir reservas web. Ambos canales operativos usarían un único núcleo de reservas; las transferencias requerirían verificación humana.

El alcance y las decisiones están en revisión. La reconciliación del 4 de noviembre de 2026 incorpora acuerdos con el responsable de producto, no aprobación formal de todo el equipo. Consultá las [especificaciones de producto](docs/product-specs/index.md) para las reglas canónicas UC-03, actores, flujos y pendientes, sin asumir funcionalidad disponible.

## Arquitectura

La web y la API consumen `@agendoxa/shared`. NestJS también consume `@agendoxa/database`, con un pool administrado por su ciclo de vida. La web consulta la API por HTTP para listar los servicios activos de un negocio. Ver [arquitectura actual](ARCHITECTURE.md), [alcance de persistencia](docs/design-docs/rep-02-core-persistence.md) y la [guía del módulo de referencia](docs/references/backend-module-reference.md), que explica cómo construir módulos del backend.

**Dirección objetivo propuesta, no implementada:**

```mermaid
flowchart LR
    Cliente --> WhatsApp
    Landing[Landing informativa] --> WhatsApp
    WhatsApp --> Mensajeria[Mensajería e IA]
    Personal --> CRM
    Mensajeria --> Core[Núcleo de reservas en NestJS]
    CRM --> Core
    Core --> DB[(PostgreSQL)]
```

El diseño y sus límites están en la [propuesta de arquitectura](docs/design-docs/target-architecture.md); el diagrama no representa servicios existentes.

## Stack

| Actual | Previsto en la propuesta, no implementado |
|---|---|
| Node.js 24, pnpm workspaces, Turborepo, TypeScript | Trabajos con pg-boss |
| Next.js, React y Tailwind CSS | Evolution API/Baileys y LangGraph para WhatsApp e IA |
| NestJS, Zod, Vitest y Supertest; PostgreSQL 18, Drizzle y Compose local | Despliegue continuo (CD) |
| Prettier, ESLint (web), oxlint y workflow de CI en GitHub Actions para PRs a `staging` y `main` | |

## Arranque local

**Requisitos:** Git, Node.js 24 (ver [`.nvmrc`](.nvmrc)), pnpm 12.16.1 (`npm i -g pnpm@12.16.1`) y Docker con Compose.

```bash
git clone --branch develop https://github.com/nanonoir/Agendoxa.git
cd Agendoxa
pnpm install --frozen-lockfile
cp .env.example .env
pnpm db:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

En PowerShell, se puede usar `Copy-Item .env.example .env` en lugar de `cp`. Turbo compila las dependencias compartidas antes de iniciar las aplicaciones.

| Aplicación | Dirección |
|---|---|
| Web | http://localhost:3000; con el seed, http://localhost:3000/businesses/demo-barber y `/businesses/demo-club` muestran sus servicios |
| API | http://localhost:3001; `GET /health` devuelve `{"status":"ok"}` y `GET /api/v1/public/businesses/{slug}/services`, los servicios activos |

La API carga el `.env` de la raíz si existe, requiere DATABASE_URL y usa PORT o el puerto 3001. La web usa `apps/web/.env.local`; `API_BASE_URL` (solo del servidor) apunta a la API y vale `http://localhost:3001` por defecto. PostgreSQL se publica en loopback, puerto 5432 por defecto; cambiá POSTGRES_PORT y DATABASE_URL juntos si está ocupado. Las credenciales del ejemplo son solo para desarrollo local. El seed no crea contraseñas ni un login funcional. No subas credenciales reales al repositorio.

### Web sin API ni PostgreSQL

Después de `pnpm install --frozen-lockfile`, ejecutá estos comandos desde la raíz:

1. En una terminal, compilá los contratos y levantá el mock:

   ```bash
   pnpm --filter @agendoxa/shared build
   pnpm --filter @agendoxa/web mock:api
   ```

2. En `apps/web/.env.local`, configurá `API_BASE_URL=http://127.0.0.1:3101`. En otra terminal, levantá solo la web:

   ```bash
   pnpm --filter @agendoxa/web dev
   ```

3. Abrí [demo-barber](http://localhost:3000/businesses/demo-barber) para ver «Corte de prueba» y [unknown-business](http://localhost:3000/businesses/unknown-business) para ver el 404. Si detenés el mock y recargás el primer enlace, vas a ver un error de conexión, no un 404.

Para volver a la API real, quitá el valor de `API_BASE_URL` o apuntalo a la API y reiniciá la web. La web usa el mismo cliente en ambos casos.

Para sumar un endpoint cuando tenga un esquema en `@agendoxa/shared`, agregá un adaptador en [`apps/web/src/lib/api`](apps/web/src/lib/api) que llame a `requestJson`, valide la respuesta y decida qué hacer con los status del endpoint. En [`mock-api.mjs`](apps/web/scripts/mock-api.mjs), agregá el mismo método y ruta que en la API real y validá el ejemplo con ese mismo esquema. El mock actual solo simula el catálogo público; no incluye `/me` ni sesión.

El ejemplo exitoso del catálogo vive en [`packages/shared/fixtures/public-service-list.success.json`](packages/shared/fixtures/public-service-list.success.json), fuera de `src` y de los exports del paquete. Lo consumen el mock, que lo valida con `publicServiceListSchema` al arrancar, y la prueba de contrato [`catalog-contract.spec.ts`](apps/api/src/modules/catalog/catalog-contract.spec.ts) de `pnpm test`, que falla si deja de cumplir el esquema. Ambos lo leen con una ruta relativa a su propio archivo. Las pruebas de negocio conservan sus datos y no comparan la API con este ejemplo. Compartí otro ejemplo solo cuando la web y el backend necesiten la misma respuesta válida de un contrato de `@agendoxa/shared`; los casos de error del mock, como su 404, y los datos del seed o de cada test siguen siendo locales.

### Comandos

Desde la raíz del repositorio:

| Comando | Resultado |
|---|---|
| `pnpm dev` | Inicia web y API en desarrollo, después de compilar sus dependencias |
| `pnpm build` | Compila shared, database, API y web |
| `pnpm lint` | Ejecuta ESLint en web y oxlint con tipos en API, database y shared; las advertencias también fallan |
| `pnpm format:check` / `pnpm format` | Verifica el formato con Prettier sin modificar archivos / lo corrige localmente |
| `pnpm typecheck` | Comprueba tipos en shared, database, API y web |
| `pnpm test` | Ejecuta las pruebas unitarias de la API; no incluye E2E |
| `pnpm db:up` / `pnpm db:test:up` | Inicia PostgreSQL de desarrollo o el servicio separado de integración |
| `pnpm db:migrate` / `pnpm db:seed` | Aplica migraciones o carga los dos negocios de ejemplo |
| `pnpm db:generate` / `pnpm db:check` | Genera migraciones o verifica su metadata |
| `pnpm test:db` | Ejecuta las pruebas de integridad/concurrencia sobre PostgreSQL real |
| `pnpm test:integration` | Ejecuta las pruebas de PostgreSQL de database y de la API (conexión NestJS y servicios públicos) |

Para validaciones específicas y preparación al ejecutar comandos con `--filter`, consultá [AGENTS.md](AGENTS.md).

### Verificar que los carriles del CRM trabajan por separado (FEF-05)

Partí de una copia de trabajo limpia de `develop` con Node 24: ya incluye [las rutas del CRM (#65)](https://github.com/nanonoir/Agendoxa/pull/65) y [el cliente HTTP y el mock (#67)](https://github.com/nanonoir/Agendoxa/pull/67). Levantá solo la web y el mock, como indica el [instructivo del mock](#web-sin-api-ni-postgresql). No hace falta levantar Nest ni PostgreSQL.

1. Antes de editar, abrí `/crm/<tenantId>` y `/crm/<tenantId>/settings`. Anotá el título y el texto de cada página (respectivamente, «Operación» y «Configuración», con su texto de preparación en el esqueleto actual). Ambas deben devolver 200 sin «Corte de prueba».
2. En `apps/web/src/app/crm/[tenantId]/page.tsx`, agregá una sonda temporal: importá `listPublicServices` desde `@/lib/api/public-catalog`, hacé la página `async` y mostrá `catalog?.items[0]?.name` tras llamar a `listPublicServices("demo-barber")`. Volvé a abrir ambas rutas: Operación debe devolver 200 con «Corte de prueba»; Configuración debe devolver 200 con su título y texto originales, sin ese dato.
3. Retirá la sonda, comprobá con `git status --short` que no queden cambios y repetí solo en `apps/web/src/app/crm/[tenantId]/settings/page.tsx`. Ahora Configuración debe devolver 200 con el dato y Operación debe devolver 200 con su título y texto originales, sin ese dato.
4. Retirá la segunda sonda. Volvé a comprobar las dos rutas como en el paso 1 y verificá que el árbol esté limpio. No edites el layout compartido en ninguno de los ensayos.

`<tenantId>` puede ser un UUID de prueba: no selecciona el catálogo. El catálogo público solo sirve para comprobar el acceso al mock desde cada página; el ensayo no verifica autenticación, permisos ni endpoints privados.

**Resultado sobre `develop` (`9d0c613b45dfa0691098ca8f50d89ff3d6832ba6`, con #65, #66 y #67 integrados):** Node `24.23.0`, pnpm `12.16.1`, Next.js `16.4.6` (`next dev`) y el mock en `127.0.0.1:3101` con `API_BASE_URL=http://127.0.0.1:3101`, en un worktree descartable. No se levantaron la API ni PostgreSQL (el puerto 3001 no escuchaba).

| Momento | Operación (`/crm/<tenantId>`) | Configuración (`/crm/<tenantId>/settings`) | `git status --short` |
|---|---|---|---|
| Sin sondas | 200, «Operación» y su texto, sin el dato | 200, «Configuración» y su texto, sin el dato | limpio |
| Sonda solo en Operación | 200 con «Corte de prueba» | 200, título y texto originales, sin el dato | solo `crm/[tenantId]/page.tsx` |
| Sonda retirada | igual que sin sondas | igual que sin sondas | limpio |
| Sonda solo en Configuración | 200, título y texto originales, sin el dato | 200 con «Corte de prueba» | solo `crm/[tenantId]/settings/page.tsx` |
| Sonda retirada | igual que sin sondas | igual que sin sondas | limpio |

En todos los pasos, las dos páginas conservaron la navegación del layout compartido, que no se modificó. «Corte de prueba» solo puede venir del mock, porque la web no tenía otra fuente. Al terminar se detuvieron la web y el mock, y se eliminó el worktree con sus archivos generados.

### Verificación completa

Con el `.env` creado y Docker en ejecución, esta secuencia reproduce los controles del [workflow de CI](.github/workflows/ci.yml):

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm db:check
pnpm db:test:up
pnpm test:integration
```

`pnpm db:test:up` inicia un PostgreSQL 18 descartable en `127.0.0.1:5433`, sin volumen persistente. Las pruebas leen `DATABASE_URL_TEST` del `.env` o del entorno; debe apuntar a una base terminada en `_test`, como el valor de [`.env.example`](.env.example). La suite de database y la de servicios públicos de la API crean y eliminan cada una su base hija con nombre único y aplican las migraciones versionadas en ella.

El repositorio fija finales de línea LF mediante [`.gitattributes`](.gitattributes). Si un checkout de Windows anterior a esa regla muestra diferencias de formato en todos los archivos, ejecutá `pnpm format` o volvé a hacer checkout con el árbol de trabajo limpio.

En los PRs hacia `staging` y `main`, el workflow ejecuta los jobs `quality` y `database-integration`. Un CI en verde confirma estos controles; no significa que RLS, autorización, reglas de reservas o despliegue estén implementados. Las decisiones están en el [diseño DOC-02](docs/design-docs/doc-02-quality-ci.md).

## Estructura actual

```text
apps/
  web/               # Aplicación Next.js inicial y vista pública de servicios
  api/               # API NestJS: GET /health, módulos catalog y tenants, plataforma HTTP
packages/
  shared/            # Contratos HTTP compartidos (Zod)
  database/          # Esquema, cliente, migraciones y pruebas de persistencia
infra/               # Compose local de PostgreSQL y servicio de integración
docs/
  product-specs/     # Alcance, UC-01/02/03 y sus estados
  design-docs/       # Propuestas técnicas
  exec-plans/        # Planes y deuda técnica
  references/        # Material de apoyo
  generated/         # Reservado para contexto generado
```

## Arranque del desarrollo funcional

Roadmap corto del primer tramo, por persona ([INT-05 #56](https://github.com/nanonoir/Agendoxa/issues/56)). Los carriles y sus archivos compartidos están en los [carriles backend (§14)](docs/references/backend-module-reference.md#14-backend-work-lanes-bef-01) y el [mapa frontend (§7.1)](docs/design-docs/target-architecture.md#71-frontend-work-lanes-and-entry-points-fef-01); esta tabla solo ordena los primeros pasos. Lo marcado como **propuesto** o **por definir** todavía no tiene ticket o contrato acordado. Los endpoints que se citan están propuestos en el [contrato CON-02](docs/design-docs/api-contracts.md) y no están implementados, salvo el catálogo público.

| Persona y carril | Punto de entrada | Pasos en orden | Primer paso terminado cuando | Cómo probar | Depende de otro carril · avisar cuando |
|---|---|---|---|---|---|
| **Nahuel** · Backend de plataforma | [`platform/transactions/`](apps/api/src/platform/transactions), [`modules/tenants/`](apps/api/src/modules/tenants) y `modules/identity/` (por crear) | 1. Runner transaccional real con bloqueo de tenant ([#62](https://github.com/nanonoir/Agendoxa/issues/62), [PR #63](https://github.com/nanonoir/Agendoxa/pull/63) en revisión).<br>2. Alta del negocio con primer Admin y membresías ([#30](https://github.com/nanonoir/Agendoxa/issues/30)). La lógica del caso de uso se prueba con dobles; rollback del alta, guard del último Admin y concurrencia necesitan PostgreSQL.<br>3. Contexto de tenant y `PermissionChecker` reales en los adaptadores de entrada (#30). El módulo `agent` (LangGraph) queda para más adelante. | #63 cumple los criterios de #62 con sus pruebas contra PostgreSQL y está en `develop` | Dobles: [`lane-independence.spec.ts`](apps/api/test/doubles/lane-independence.spec.ts). Real: [pruebas de integración](packages/database/README.md#pruebas-de-integración) | No depende de otro carril para empezar. Avisá a Gonza cuando el runner entre en `develop` (lo usa en su paso 2), al cambiar `platform/`, `modules/tenants/` o un contrato que consume, y antes de [generar una migración](packages/database/README.md#cambios-de-esquema-en-paralelo) |
| **Gonza** · Backend operativo | [`modules/catalog/`](apps/api/src/modules/catalog) y `modules/bookings/` (por crear) | 1. Reglas de compatibilidad servicio–recurso y escrituras de reservas ([#31](https://github.com/nanonoir/Agendoxa/issues/31)) contra los dobles de contexto, permisos y runner.<br>2. Cuando el runner real esté en `develop`, conectarlo y probar rollback y concurrencia contra PostgreSQL (criterios de #31).<br>3. Pasar al contexto y los permisos reales cuando #30 los resuelva; hasta entonces sigue con dobles. | Los casos de uso pasan sus pruebas unitarias con dobles, incluido el rechazo de un recurso no asociado y la denegación sin abrir transacción | Dobles: [`lane-independence.spec.ts`](apps/api/test/doubles/lane-independence.spec.ts) como referencia. Real: [pruebas de integración](packages/database/README.md#pruebas-de-integración) | Paso 1: nada. Paso 2: runner de Nahuel (#62/#63). Paso 3: #30. Avisá a Nahuel al tocar `modules/tenants/`, `platform/` o referencias a tablas de identidad, y antes de generar una migración |
| **Agus** · Operación del CRM | Secciones de operación bajo `/crm/<tenantId>` (esqueleto de rutas en [#65](https://github.com/nanonoir/Agendoxa/pull/65), pendiente) | 1. Agenda y reservas en `/crm/<tenantId>` con datos de prueba locales de la pantalla, sin sesión ni API. El mock de [FEF-04 (#67)](https://github.com/nanonoir/Agendoxa/pull/67) solo simula el catálogo público: no simula agenda ni reservas.<br>2. **Por definir:** esquemas compartidos y mock para agenda y reservas (`GET /tenants/{tenantId}/agenda`, `/bookings`, propuestos en CON-02). No tienen ticket.<br>3. Conectar la API real cuando existan esos endpoints y la sesión. | La pantalla renderiza en `/crm/<tenantId>` con datos de prueba, sin API, sesión ni cambios en el layout o en Configuración | Ensayo de [FEF-05 (#68)](https://github.com/nanonoir/Agendoxa/pull/68) con el mock de #67 (ambos sin integrar) | Paso 1: nada. Paso 3: escrituras de Gonza (#31), endpoints de lectura y sesión **por definir**. Avisá a Gonza al acordar la forma de agenda y reservas, y a Nahuel y Nuria si tocás el layout, la navegación o los exports de `@agendoxa/shared` |
| **Nuria** · Configuración y acceso | `/crm/<tenantId>/settings`, `/login` y `/select-business` (propuestos); web pública en [`/businesses/[slug]`](docs/design-docs/target-architecture.md#71-frontend-work-lanes-and-entry-points-fef-01) | **Orden propuesto** (ningún ticket lo fija):<br>1. Configuración en `/crm/<tenantId>/settings` con datos de prueba. El mock de catálogo sirve para leer servicios, como en el ensayo de FEF-05, no para editarlos.<br>2. Login y selección de negocio con datos de prueba para una, varias o ninguna membresía ([CU-17](docs/product-specs/uc-02/use-cases.md#cu-17)). El flujo real necesita la sesión ([`/session` y `/me`](docs/design-docs/api-contracts.md#71-identity-session-and-tenant-context), sin ticket) y las membresías de #30.<br>3. Chequeo de sesión en el layout del CRM sin cambiar la URL `/crm/<tenantId>`. Necesita la sesión real. | La página de Configuración renderiza en `/crm/<tenantId>/settings` con datos de prueba, sin tocar Operación ni el layout | Ensayo de [FEF-05 (#68)](https://github.com/nanonoir/Agendoxa/pull/68) con el mock de #67 (ambos sin integrar) | Pasos 1 y 2 con datos de prueba: nada. Flujo real: membresías de Nahuel (#30) y sesión **por definir**. Avisá a Agus y Nahuel si cambia la URL de entrada al CRM, la lectura de `/me` o el layout. La web pública es solo de lectura ([API-DM-01](docs/design-docs/api-contracts.md#api-dm-01-no-public-booking-the-public-api-is-read-only-landing-information)) |

- **Estado de la verificación:** la independencia de los cuatro carriles ([INT-04 #55](https://github.com/nanonoir/Agendoxa/issues/55)) todavía no se verificó desde `develop`, porque #65 y #67 siguen abiertos. Los resultados preliminares están en el [PR #72](https://github.com/nanonoir/Agendoxa/pull/72).
- **Avisar no es pedir permiso:** seguí con lo que no está bloqueado y aplicá [Coordinación y conflictos](CONTRIBUTING.md#coordinación-y-conflictos). El protocolo para dos PRs que tocan lo mismo está en revisión en [INT-02 (#70)](https://github.com/nanonoir/Agendoxa/pull/70).

## Documentación y colaboración

- [Contribuir al proyecto](CONTRIBUTING.md): Issues, Projects, ramas, Pull Requests y Definition of Done.

- [Especificaciones de producto](docs/product-specs/index.md): alcance, actores y flujos, con sus estados.
- [Diseños técnicos](docs/design-docs/index.md): dirección propuesta y límites de lectura.
- [Arquitectura actual](ARCHITECTURE.md): implementación y dependencias observables.
- [Guía de agentes](AGENTS.md) y [convenciones de planes](docs/PLANS.md): orientación para cambios y validación.
- [Plantilla de casos de uso](docs/references/use-case-template.md): material de apoyo.
