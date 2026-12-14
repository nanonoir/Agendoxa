<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/agendoxa-logo-dark.svg">
    <img src="apps/web/public/brand/agendoxa-logo-light.svg" width="340" alt="Agendoxa">
  </picture>
</h1>

<p align="center"><strong>Tu cliente pide un turno por WhatsApp. Tu equipo lo ve en la agenda.</strong></p>
<p align="center">
  <a href="https://agendoxa.onflowlabs.com/#acceso-doxa">Probar con Doxa</a> ·
  <a href="https://agendoxa.onflowlabs.com/login">Entrar al CRM</a> ·
  <a href="#arranque-local">Correr en local</a> ·
  <a href="#arquitectura">Ver arquitectura</a>
</p>

<img align="right" src="apps/web/public/doxa-agent/doxa-hero.webp" width="175" alt="Doxa, asistente de Agendoxa">

## Propuesta y alcance

Cuando estás atendiendo, cada «¿tenés lugar mañana?» te obliga a cortar, revisar la agenda y volver al chat. Para cuando respondés, el horario puede estar ocupado.

Creamos **Agendoxa** en el bootcamp de **Devlights** para negocios que trabajan por turno, desde una barbería hasta un club. **Doxa**, nuestra asistente de IA, conversa por WhatsApp y consulta horarios. En el **CRM**, el equipo organiza turnos, profesionales y clientes desde el celu o la compu.

<br clear="right">

## MVP en producción

**Para evaluadores de Devlights** · Probá el MVP de Agendoxa con **Onflowlabs**. Pedí un turno por WhatsApp como cliente y seguí la reserva desde el CRM como parte del equipo.

| Acceso para evaluación | |
|---|---|
| Presentación y WhatsApp | [Abrir Agendoxa](https://agendoxa.onflowlabs.com/) → **Probar en WhatsApp** |
| Servicios y horarios | [Perfil público de Onflowlabs](https://agendoxa.onflowlabs.com/businesses/onflowlabs) |
| Ingreso al CRM | https://agendoxa.onflowlabs.com/login |
| Email | `evaluador@devlights.com` |
| Contraseña | `Devlights123!` |

> [!IMPORTANT]
> La bandeja del MVP es compartida. Si escribís por WhatsApp, otros evaluadores podrían ver tu número y tus mensajes. Usá un alias y un número de prueba o recorré el CRM con las reservas de ejemplo.

### De la consulta al turno

| | Qué probar | Qué mirar |
|---|---|---|
| <img src="apps/web/public/doxa-agent/avatar/doxa-waving.webp" width="64" alt="Doxa saluda"> | **1 · Consultá.** Desde [la sección de Doxa](https://agendoxa.onflowlabs.com/#acceso-doxa), tocá **Probar en WhatsApp** y preguntá «¿Qué servicios ofrecen?». | Elegí un servicio de la respuesta y comparalo con el perfil público. |
| <img src="apps/web/public/doxa-agent/avatar/doxa-searching.webp" width="64" alt="Doxa busca horarios"> | **2 · Elegí.** Pedile un turno para el próximo día hábil a la tarde. Si no hay lugar, pedile otra fecha. | Antes de confirmar, revisá servicio, día, hora y profesional. Si solo querés consultar, frená acá. |
| <img src="apps/web/public/doxa-agent/avatar/doxa-booking-confirmed.webp" width="64" alt="Doxa confirma un turno"> | **3 · Verificá.** Si confirmaste y recibiste la confirmación de Doxa, entrá al [CRM](https://agendoxa.onflowlabs.com/login) y abrí **Agenda** en esa fecha. | Buscá tu horario y abrí el detalle. Compará los datos con la confirmación. Al terminar, cancelá solo tu turno de prueba para liberar el horario. |

También podés empezar por el CRM: recorré **Agenda**, filtrá por profesional y abrí una reserva de ejemplo. El rol **Evaluador** permite explorar la operación y deja la administración de roles y conexiones en manos del Admin.

<details>
<summary>Datos del MVP y vigencia del acceso</summary>

El equipo prepara Onflowlabs con el [procedimiento de carga](docs/references/demo-tenant.md). Consultá el [runbook de despliegue](docs/references/deployment-runbook.md) y el [registro de deuda](docs/exec-plans/tech-debt-tracker.md) para el contexto operativo.

> **Credencial pública y temporal.** Este repositorio es público: antes de abrir el negocio a clientes reales o vincular un número real de WhatsApp para ellos, la contraseña se rota o la cuenta se deshabilita desde la consola de operador (decisión D-B de la evaluación MVP, 2026-12-14). Las contraseñas del dueño y del staff no se publican.

</details>

### Del chat automático a la atención personal

<img align="right" src="apps/web/public/doxa-agent/avatar/doxa-support.webp" width="80" alt="Doxa en modo asistencia">

En la bandeja del CRM, abrí **solo tu conversación de prueba**. Elegí **Tomar control** para atenderla personalmente y después **Devolver a Doxa**. Mandá un mensaje nuevo desde WhatsApp para ver cómo retoma la charla.

<br clear="right">

## Arquitectura

La web y la API consumen `@agendoxa/shared`. NestJS también consume `@agendoxa/database`, con un pool administrado por su ciclo de vida. La web consulta la API por HTTP para listar los servicios activos de un negocio. Ver [arquitectura actual](ARCHITECTURE.md), [alcance de persistencia](docs/design-docs/rep-02-core-persistence.md) y la [guía del módulo de referencia](docs/references/backend-module-reference.md), que explica cómo construir módulos del backend.

**Cómo se conectan los canales en el piloto**

```mermaid
flowchart LR
    Cliente --> Perfil[Perfil público] --> WhatsApp
    WhatsApp <--> WAHA <--> Doxa[Doxa · LangGraph]
    Personal[Equipo] --> CRM[CRM · Next.js]
    Doxa --> Core[Reservas · NestJS]
    CRM --> Core
    Core --> DB[(PostgreSQL)]
```

La página pública orienta al cliente a WhatsApp. Doxa y el CRM consultan el mismo núcleo de reservas: las reglas de disponibilidad se resuelven en el backend, por negocio. El diagrama resume el [piloto funcional](docs/design-docs/functional-pilot-specifications.md). Para distinguir las reglas de UC-03 y los acuerdos de producto del alcance del piloto, consultá las [especificaciones de producto](docs/product-specs/index.md) y la [propuesta de arquitectura](docs/design-docs/target-architecture.md).

## Stack

| Capa | Tecnologías |
|---|---|
| Monorepo | Node.js 24, pnpm workspaces, Turborepo y TypeScript |
| Web | Next.js, React y Tailwind CSS |
| API y datos | NestJS, Zod, PostgreSQL 18, Drizzle, pg-boss y Docker Compose |
| Conversación | WAHA en red privada y LangGraph |
| Calidad | Vitest, Supertest, Playwright, Prettier, ESLint (web), oxlint y GitHub Actions para PRs a `staging` y `main` |

**WhatsApp:** WAHA opera en red privada, sin proveedor alternativo automático. Decisiones: [roadmap, G-2](docs/references/roadmap.md#22-ajustes-aprobados-tras-la-auditoría-grill-me-del-6-de-diciembre-de-2026), [ADR-0002](docs/design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md) y [ADR-0003](docs/design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md).

## Arranque local

Para ver el catálogo con datos persistidos, seguí estos pasos. Si querés entrar al CRM con cuentas ficticias y sin Docker, saltá a [Web sin API ni PostgreSQL](#web-sin-api-ni-postgresql) después de instalar las dependencias.

**Requisitos:** Git, Node.js 24 (ver [`.nvmrc`](.nvmrc)), pnpm 12.16.1 (`npm i -g pnpm@12.16.1`) y Docker con Compose.

```bash
git clone --branch develop https://github.com/nanonoir/Agendoxa.git
cd Agendoxa
pnpm install --frozen-lockfile
```

Con Docker iniciado, ejecutá desde la raíz del clon nuevo:

```bash
cp .env.example .env
```

En PowerShell también podés usar `Copy-Item .env.example .env`. Para arrancar sin claves de IA, abrí `.env` y **reemplazá** las líneas activas de `AGENT_PROVIDER` y `AGENT_MODEL` del bloque `AI PROVIDERS` por estas dos. Dejá `NODE_ENV=development` para cargar los datos de ejemplo.

```dotenv
AGENT_PROVIDER=fake
AGENT_MODEL=scripted-v1
```

Ahora levantá PostgreSQL, aplicá las migraciones y cargá los dos negocios de prueba:

```bash
pnpm db:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

Turbo compila las dependencias compartidas antes de iniciar las aplicaciones. Dejá esa terminal abierta.

| Aplicación | Dirección |
|---|---|
| Web | http://localhost:3000; con el seed, http://localhost:3000/businesses/demo-barber y `/businesses/demo-club` muestran sus servicios |
| API | http://localhost:3001; `GET /health` devuelve `{"status":"ok"}`, `GET /api/v1/public/businesses/{slug}`, el perfil público, y `…/{slug}/services`, los servicios activos |

La API carga el `.env` de la raíz si existe, requiere DATABASE_URL y usa PORT o el puerto 3001. La web usa `apps/web/.env.local`; `API_BASE_URL` (solo del servidor) apunta a la API y vale `http://localhost:3001` por defecto. PostgreSQL se publica en loopback, puerto 5432 por defecto; cambiá POSTGRES_PORT y DATABASE_URL juntos si está ocupado. Las credenciales del ejemplo son solo para desarrollo local. El seed no crea contraseñas ni un login funcional. No subas credenciales reales al repositorio.

**Comprobación rápida:** abrí [salud de la API](http://localhost:3001/health) y después [los servicios de la barbería](http://localhost:3001/api/v1/public/businesses/demo-barber/services). La primera respuesta confirma que la API está levantada; la segunda comprueba la lectura de datos. Para probar Doxa por WhatsApp, usá el [MVP en producción](#mvp-en-producción).

<details>
<summary><strong>Guía técnica · Web sin base de datos, cuentas locales y escenarios de prueba</strong></summary>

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

Para sumar un endpoint cuando tenga un esquema en `@agendoxa/shared`, agregá un adaptador en [`apps/web/src/lib/api`](apps/web/src/lib/api) que llame a `requestJson`, valide la respuesta y decida qué hacer con los status del endpoint. En [`mock-api.mjs`](apps/web/scripts/mock-api.mjs), agregá el mismo método y ruta que en la API real y validá el ejemplo con ese mismo esquema.

El ejemplo exitoso del catálogo vive en [`packages/shared/fixtures/public-service-list.success.json`](packages/shared/fixtures/public-service-list.success.json), fuera de `src` y de los exports del paquete. Lo consumen el mock, que lo valida con `publicServiceListSchema` al arrancar, y la prueba de contrato [`catalog-contract.spec.ts`](apps/api/src/modules/catalog/catalog-contract.spec.ts) de `pnpm test`, que falla si deja de cumplir el esquema. Ambos lo leen con una ruta relativa a su propio archivo. Las pruebas de negocio conservan sus datos y no comparan la API con este ejemplo. Compartí otro ejemplo solo cuando la web y el backend necesiten la misma respuesta válida de un contrato de `@agendoxa/shared`; los casos de error del mock, como su 404, y los datos del seed o de cada test siguen siendo locales.

#### Acceso, sesión y protección del CRM con datos de prueba (ACC-01)

Con el mock levantado y `API_BASE_URL=http://127.0.0.1:3101` en `apps/web/.env.local`, Next reescribe `/api/*` hacia el mock en desarrollo (decisión G-6) para operar bajo el mismo origen (`http://localhost:3000`). Si usás además alguna bandera de demo previa (`CFG_*` / `OPE_*`), agregá `ACC_01_MOCK_SESSION=1` para mantener activa la protección del layout.

Abrí [Iniciar sesión](http://localhost:3000/login) con la contraseña `correct horse battery` y cualquiera de las cuentas de prueba basadas en los fixtures compartidos:

- `ana@example.com` (**2 negocios**): abre `/select-business` con **Barbería Centro** (`Admin`, muestra Operación y Configuración) y **Club Norte** (`Staff`, oculta Configuración en la navegación). Permite abrir cada negocio en una pestaña distinta y verificar el cierre de sesión o de otras sesiones (`POST /api/v1/session/revoke-others`).
- `uno@example.com` (**1 negocio**): entra directo a `/crm/2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01` sin pasar por el selector.
- `sin-negocio@example.com` (**0 negocios**): abre `/select-business` con el mensaje de cuenta sin negocios activos y sin datos de ningún tenant.
- `throttled@example.com` y `unavailable@example.com`: simulan `429` con `Retry-After` y `503` temporal sin borrar la sesión.
- Con sesión iniciada, navegar a `/crm/00000000-0000-4000-8000-000000000103` (negocio ajeno o inexistente) muestra acceso denegado sin revelar existencia y conservando la sesión; `/crm/00000000-0000-4000-8000-000000000503` simula `503` temporal en `/me` sin cerrar la sesión.

Los Server Components reenvían únicamente la cookie configurada por `SESSION_COOKIE_PROFILE` (`agendoxa_session` en desarrollo HTTP por defecto; `__Host-agendoxa_session` fuera de desarrollo, sin fallback). Debe coincidir con `IDENTITY_COOKIE_PROFILE` de la API (nombres distintos para la misma elección `http`/`https`), y el origen del navegador debe ser idéntico a `IDENTITY_PUBLIC_ORIGIN` (ver [`.env.example`](.env.example)). El navegador usa un único cliente same-origin (`apps/web/src/lib/api/session-client.ts`: `sameOriginRequest`, sin redirecciones ni caché, CSRF e `Idempotency-Key` explícitos) y el servidor una única selección de cookie (`readSingleSessionCookie` en `lib/api/session.ts`). La integración con la sesión real y permisos persistidos depende de [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81), [IAM-03 #82](https://github.com/nanonoir/Agendoxa/issues/82) e [IAM-04 #83](https://github.com/nanonoir/Agendoxa/issues/83).

#### Landing pública con datos de prueba (WEB-01)

Con el mock levantado como arriba, poné `API_BASE_URL=http://127.0.0.1:3101` en `apps/web/.env.local` y reiniciá `pnpm --filter @agendoxa/web dev`.

- [demo-barber](http://localhost:3000/businesses/demo-barber): un WhatsApp general y otro restringido a dos profesionales, ubicación con mapa, servicios y horarios cortados.
- [demo-club](http://localhost:3000/businesses/demo-club): solo WhatsApp restringidos a canchas, sin número general ni ubicación, y sin servicios publicados.
- [demo-studio](http://localhost:3000/businesses/demo-studio): sin WhatsApp disponible, sin horarios y con ubicación sin mapa.
- [unknown-business](http://localhost:3000/businesses/unknown-business): negocio inexistente, responde 404.

Ningún enlace de WhatsApp se elige como predeterminado: la página muestra cada uno con su alcance, en el orden de la API. La landing no tiene disponibilidad, formulario ni reserva.

Contra la API real no hace falta ninguna bandera: la landing lee `GET /api/v1/public/businesses/{slug}` (identidad, horario semanal y los WhatsApp activos, públicos y conectados) y los servicios del catálogo. La ubicación todavía es siempre `null`. Si el perfil no se puede leer, la página conserva los servicios y avisa que faltan el contacto y los horarios.

#### Roles, permisos y membresías con datos de prueba (CFG-05)

Con el mock levantado, agregá `CFG_05_MOCK_STAFF=1` a `apps/web/.env.local` junto con `API_BASE_URL=http://127.0.0.1:3101` y reiniciá `pnpm --filter @agendoxa/web dev`.

- En el [escenario Admin](http://localhost:3000/crm/00000000-0000-4000-8000-000000001070/settings/staff) podés crear un rol, editar sus permisos, asignarlo a una membresía existente y desactivarla. El rol Admin de sistema aparece protegido.
- Para comprobar la protección del último Admin, desactivá la membresía de **Leo Demo**. **Ana Demo** queda como última Admin activa y su fila muestra la protección.
- El [escenario Staff](http://localhost:3000/crm/00000000-0000-4000-8000-000000001071/settings/staff) muestra el error de permiso al entrar.

Los cambios se guardan en memoria hasta reiniciar el mock. El contexto de acceso viene de un `/me` sintético. Los contratos definitivos y la integración con la API real dependen de [IAM-04 #83](https://github.com/nanonoir/Agendoxa/issues/83).

#### Políticas de reserva y asignación con datos de prueba (CFG-04)

Con el mock levantado, agregá `CFG_04_MOCK_POLICIES=1` a `apps/web/.env.local` junto con `API_BASE_URL=http://127.0.0.1:3101` y reiniciá `pnpm --filter @agendoxa/web dev`.

- En el [escenario editable](http://localhost:3000/crm/00000000-0000-4000-8000-000000001060/settings/policies), elegí Negocio, Servicio o Recurso y seleccioná **Ver políticas**. Para editar un recurso o ver la política efectiva, elegí un recurso compatible. Al cambiar de servicio, solo se actualiza la lista de recursos y se limpia una selección incompatible. Pulsá **Ver políticas** para confirmar los filtros.
- Para probar la herencia con **Corte clásico** y **Sillón Norte**, vaciá el aviso previo del recurso. El valor efectivo pasa al servicio. Si también vaciás el aviso del servicio, se toma el valor del negocio o el predeterminado.
- En **Negocio** podés editar la anticipación mínima, el tope futuro y cambiar entre orden de preferencia y rotación.
- La seña de Corte clásico se conserva al guardar cambios. La pantalla la muestra en solo lectura e indica que una reserva sin seña queda bloqueada.
- En el [escenario de solo lectura](http://localhost:3000/crm/00000000-0000-4000-8000-000000001061/settings/policies) podés consultar la política y su origen.

Los cambios se guardan en memoria hasta reiniciar el mock. Los permisos de los dos escenarios vienen de un `/me` sintético. La conexión con la API real y la confirmación del contrato de asignación dependen de [CAT-03 #90](https://github.com/nanonoir/Agendoxa/issues/90).

#### Agenda con datos de prueba (OPE-01)

Con la API real y una sesión del CRM, la agenda está disponible para miembros con `schedule.view`. Para usar el demo local, levantá el mock, agregá `OPE_01_MOCK_AGENDA=1` a `apps/web/.env.local` junto con `API_BASE_URL=http://127.0.0.1:3101` y reiniciá `pnpm --filter @agendoxa/web dev`.

- El mock sirve `GET /agenda` y `GET /me` para `2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01`, con el fixture compartido [`agenda.json`](packages/shared/fixtures/agenda.json) movido al día de hoy en la zona del negocio: tres profesionales, turnos en todos los estados que muestra la agenda, un bloqueo y una apertura. Mañana no tiene turnos.
- `/me` concede solo `schedule.view`, sin permisos de acciones. `resourceId` filtra profesionales. Un rango de más de 14 días responde `400 range_too_large`, el tenant `00000000-0000-4000-8000-000000000097` responde `403` y cualquier otro, `404`.

Referencia del contrato de agenda: [RES-03 #92](https://github.com/nanonoir/Agendoxa/issues/92).

##### Pruebas de navegador de la agenda (Playwright)

Las pruebas de [`apps/web/e2e`](apps/web/e2e) inician sesión como Admin con la cuenta demo del mock y recorren la agenda en Chromium con dos tamaños: mobile (390×844) y desktop (1280×800). Playwright levanta `mock:api` (3101) y `next dev` (3210) con los flags que necesitan y los cierra al terminar; no usan `apps/web/.env.local`.

```bash
pnpm --filter @agendoxa/web exec playwright install chromium   # una vez por máquina y por versión de Playwright
pnpm --filter @agendoxa/shared build                           # si falta packages/shared/dist
pnpm --filter @agendoxa/web test:e2e
```

Antes de correrlas cerrá `mock:api` y `next dev` de `apps/web`: el web solo usa los mocks con `API_BASE_URL=http://127.0.0.1:3101`, y Next.js no permite dos `next dev` sobre el mismo proyecto. Si alguno sigue abierto, la corrida falla de inmediato en lugar de reutilizarlo. [`bookings.spec.ts`](apps/web/e2e/bookings.spec.ts) recorre además las reservas de OPE-02 con los mocks de reservas y clientes (lista, detalle, turnos con cliente existente y nuevo, errores del contrato y Club Norte sin `bookings.create`); cada prueba usa nombres y teléfonos propios de su proyecto y repetición. `pnpm test:e2e` desde la raíz corre por Turbo estas pruebas y las E2E de la API. Ante un fallo, la traza queda en `apps/web/test-results/` (`pnpm --filter @agendoxa/web exec playwright show-trace <ruta>`).

#### Reservas con datos de prueba (OPE-02)

Con el mock levantado, agregá `OPE_02_MOCK_BOOKINGS=1` a `apps/web/.env.local` junto con `API_BASE_URL=http://127.0.0.1:3101` y reiniciá `pnpm --filter @agendoxa/web dev`. Sin el flag, el adaptador de reservas responde `not_found` sin llamar a la API.

- El mock sirve `GET /bookings`, `GET /bookings/{bookingId}` y `GET /bookings/{bookingId}/events` para `2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01` con el fixture compartido [`bookings.examples.json`](packages/shared/fixtures/bookings.examples.json), en su día fijo (14/12/2026): las consultas del fixture devuelven sus páginas tal cual. Las reservas que el fixture lista sin detalle reciben uno derivado, con un historial que empieza en `CREATED`.
- El listado filtra por `customerId`, `status` (repetible), `from` (inclusivo) y `to` (exclusivo), ordena por `startAt` o `-startAt` y pagina con `cursor` y `limit`. Una consulta inválida responde `400 validation`, y el tenant `00000000-0000-4000-8000-000000000098` o una reserva desconocida, `404`.
- Sin sesión, `/me` es el de la agenda (solo `schedule.view`). Con `ACC_01_MOCK_SESSION=1` y una sesión iniciada, los permisos vienen del rol en mock-session, como en la agenda.
- `POST /bookings` exige `Idempotency-Key` y responde `201` con el `BookingDetail` y `Location`. La misma clave con el mismo cuerpo repite la respuesta guardada; con otro cuerpo, `409 idempotency_key_reused`. Con `resourceId: null` asigna el recurso que nombra el fixture. Para ofrecer el alta hace falta `bookings.create`: iniciá sesión como Admin (`uno@example.com` o `ana@example.com` en Barbería Centro). El mock no revisa permisos en el `POST`.
- Problemas de la demo: la clienta `ff2bd4f9-a327-4d92-92b2-6f50d4d850a4` está bloqueada y responde `422 customer_blocked_requires_acknowledgement` hasta reenviar con `acknowledgeBlockedCustomer: true` y una clave nueva. Escribir `deposit_required`, `booking_lead_not_met`, `outside_open_hours` o `slot_unavailable` como nombre del asistente devuelve ese problema; `resource_busy` falla solo el primer intento, y reintentar con la misma clave crea la reserva. Un cliente, servicio o recurso desconocido responde `404`.
- `customer` lleva `customerId` o `newCustomer` (`fullName` obligatorio y `phone` E.164 opcional), nunca los dos: juntos responden `400 validation`. `newCustomer` crea una ficha mínima con solo `bookings.create`. Un teléfono de los clientes del fixture de OPE-04 ([`customers.json`](packages/shared/fixtures/customers.json), por ejemplo `+5493794111222`) o de un cliente nuevo creado antes en el mock responde `409 phone_already_registered`, que se guarda para su clave, y no modifica esa ficha. En `mock:api` la ficha nueva (con el id de la reserva, el nombre y el teléfono si vino) entra al directorio del mock de clientes de OPE-04: el enlace del detalle del turno la abre, la búsqueda por nombre o teléfono la encuentra, y un teléfono creado por una vía responde `409` en la otra.
- Para el formulario de turno manual, el mock también sirve `GET /free-slots`, `GET /services` y `GET /services/{serviceId}/resources` de ese tenant con el fixture de RES-02 [`free-slots.examples.json`](packages/shared/fixtures/free-slots.examples.json): solo hay horarios libres de «Corte» el 14/12/2026 (Martín y Lucas). Los horarios son fijos: una reserva creada en el mock no los ocupa.
- `/crm/{tenantId}/bookings/new` da un turno manual a un cliente existente con esos datos (arranca en el 14/12/2026). Escribir los motivos de la demo como «Quién asiste» muestra cada error con su acción. «Cliente nuevo» da el turno con un cliente nuevo; con un teléfono ya registrado ofrece «Usar el cliente existente», que vuelve a la búsqueda con ese teléfono (con `OPE_04_MOCK_CUSTOMERS=1` la búsqueda lo encuentra, también si se creó desde un turno).

El contrato es una propuesta para [RES-03 #92](https://github.com/nanonoir/Agendoxa/issues/92).

#### Servicios y recursos con datos de prueba (CFG-02)

Con el mock levantado, agregá `CFG_02_MOCK_CATALOG=1` a `apps/web/.env.local` junto con `API_BASE_URL=http://127.0.0.1:3101` y reiniciá `pnpm --filter @agendoxa/web dev`.

- En el [escenario editable](http://localhost:3000/crm/00000000-0000-4000-8000-000000001040/settings/catalog) podés crear, editar y desactivar/reactivar servicios y recursos sin borrado destructivo, alternar **Mostrar inactivos** para ver históricos y vincular o desvincular recursos compatibles en cada servicio (incluso sobre servicios o recursos inactivos para dejarlos preparados antes de reactivarlos).
- En el [escenario de solo lectura](http://localhost:3000/crm/00000000-0000-4000-8000-000000001041/settings/catalog) podés consultar servicios, recursos y compatibilidades sin controles de edición; las mutaciones directas al mock responden `403 missing_permission`.

Los cambios se guardan en memoria hasta reiniciar el mock. Usa los contratos compartidos de `@agendoxa/shared` (`CON-02 §7.3`) y sus fixtures. La integración con la API real depende de conectar `CatalogAdminController` ([CAT-01 #88](https://github.com/nanonoir/Agendoxa/issues/88)) junto con [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81) y [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85).

#### Horarios y calendarios con datos de prueba (CFG-03)

Con el mock levantado, agregá `CFG_03_MOCK_CALENDAR=1` a `apps/web/.env.local` junto con `API_BASE_URL=http://127.0.0.1:3101` y reiniciá `pnpm --filter @agendoxa/web dev`.

- Abrí el [calendario editable](http://localhost:3000/crm/00000000-0000-4000-8000-000000000105/settings/calendars) para editar las franjas del negocio. Probá guardar dos franjas superpuestas del mismo día para ver el error.
- Elegí **Sillón Norte** para ver la herencia del horario base, crear su calendario propio o volver al horario base. En **Sillón Sur**, la apertura con reserva de prueba permite ver los conflictos al quitar la apertura o intentar volver al horario base.
- Agregá y quitá bloqueos o aperturas desde la sección de excepciones. Las fechas y horas corresponden a la zona del negocio. El filtro inicial cubre los próximos 30 días.
- Abrí el [calendario de solo lectura](http://localhost:3000/crm/00000000-0000-4000-8000-000000000106/settings/calendars) para verificar el escenario sin permiso de edición.

Los cambios se guardan en memoria hasta reiniciar el mock. La integración con el backend depende de [CAT-02 #89](https://github.com/nanonoir/Agendoxa/issues/89).

#### Perfil del negocio con datos de prueba (CFG-01)

Con el mock levantado como arriba, agregá `CFG_01_MOCK_PROFILE=1` a `apps/web/.env.local` junto con `API_BASE_URL=http://127.0.0.1:3101` y reiniciá `pnpm --filter @agendoxa/web dev`.

- [Perfil editable](http://localhost:3000/crm/00000000-0000-4000-8000-000000000103/settings) para cambiar el nombre y la marca. Dejá la marca vacía para borrarla. Los cambios se guardan en memoria hasta reiniciar el mock.
- [Perfil de solo lectura](http://localhost:3000/crm/00000000-0000-4000-8000-000000000104/settings) para comprobar el escenario sin permiso de edición.
- [Perfil inexistente](http://localhost:3000/crm/00000000-0000-4000-8000-000000000199/settings) para comprobar el error de carga. Si detenés el mock y recargás, aparece el error de conexión con la opción de reintentar.

La demo requiere `next dev` y el origen local indicado. Su endpoint `/me` devuelve permisos sintéticos para esos dos perfiles. La sesión y la integración con datos reales dependen de [IAM-05 #84](https://github.com/nanonoir/Agendoxa/issues/84).

#### Conexiones WhatsApp e IA con datos de prueba (CFG-06)

Con el mock levantado, agregá `CFG_06_MOCK_WHATSAPP=1` a `apps/web/.env.local` junto con `API_BASE_URL=http://127.0.0.1:3101` y reiniciá `pnpm --filter @agendoxa/web dev`.

- Abrí el [escenario Admin](http://localhost:3000/crm/00000000-0000-4000-8000-000000001080/settings/whatsapp). **Recepción** empieza operativa y **Tratamientos** muestra un error técnico y un alcance restringido.
- Creá una conexión general o elegí uno o más recursos para restringirla. Usá un número de prueba como `+12025550103`. Pulsá **Obtener QR de prueba** y luego **Simular vinculación**. El código contiene texto de demostración y vence en un minuto.
- Pausá o retirá una conexión y probá el control de **IA global**. La administración de cada conexión y la IA global se pueden cambiar por separado.
- El [escenario Staff](http://localhost:3000/crm/00000000-0000-4000-8000-000000001081/settings/whatsapp) muestra el error de permiso.

Los cambios se guardan en memoria hasta reiniciar el mock. El contrato HTTP de la demo es provisional. La vinculación y los estados reales de WAHA quedan para [MSG-04 #113](https://github.com/nanonoir/Agendoxa/issues/113) y el control real de IA para [MSG-07 #116](https://github.com/nanonoir/Agendoxa/issues/116).

</details>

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

<details>
<summary>Validación histórica de los carriles del CRM</summary>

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

</details>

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
  web/               # Next.js: landing, perfiles públicos y CRM
  api/               # NestJS: identidad, catálogo, reservas y mensajería
packages/
  shared/            # Contratos HTTP compartidos (Zod)
  database/          # Esquema, cliente, migraciones y pruebas de persistencia
infra/               # Compose local, integración y despliegue en producción
docs/
  product-specs/     # Alcance, UC-01/02/03 y sus estados
  design-docs/       # Propuestas técnicas
  exec-plans/        # Planes y deuda técnica
  references/        # Material de apoyo
  generated/         # Reservado para contexto generado
```

<details>
<summary>Organización del equipo y dependencias del primer incremento</summary>

## Arranque del desarrollo funcional

El [roadmap del incremento funcional 01](docs/references/roadmap.md) ordena el trabajo de los cuatro carriles: decisiones aprobadas, épicas y tickets con sus issues, gates, orden sugerido por persona y cómo trabajar con dobles. El seguimiento está en el [Project del equipo](https://github.com/users/nanonoir/projects/3), con estado y prioridad P0/P1/P2 y sin fechas. Las especificaciones, los contratos y los ADRs siguen siendo la fuente de verdad.

| Persona y épicas | Empieza ya | Cómo probar sin la dependencia real | Integra con |
|---|---|---|---|
| **Nahuel** · [EPIC-09](https://github.com/nanonoir/Agendoxa/issues/75) identidad y plataforma, [EPIC-13](https://github.com/nanonoir/Agendoxa/issues/79) WhatsApp y LangGraph, [EPIC-14](https://github.com/nanonoir/Agendoxa/issues/80) infraestructura y piloto | ADRs y votación de [MSG-01](https://github.com/nanonoir/Agendoxa/issues/110), contrato de sesión de [IAM-03](https://github.com/nanonoir/Agendoxa/issues/82), [AGT-01](https://github.com/nanonoir/Agendoxa/issues/118) y la prueba técnica de WAHA ([MSG-03](https://github.com/nanonoir/Agendoxa/issues/112)) | Dobles de contexto, permisos y runner en [`lane-independence.spec.ts`](apps/api/test/doubles/lane-independence.spec.ts); modelo simulado y doble del puerto de mensajería | Publica primero los contratos de sesión, `/me` y conexiones para Agus, Nuria y Gonza |
| **Gonza** · [EPIC-10](https://github.com/nanonoir/Agendoxa/issues/76) backend operativo | [CAT-01](https://github.com/nanonoir/Agendoxa/issues/88), [#31](https://github.com/nanonoir/Agendoxa/issues/31) y [CLI-01](https://github.com/nanonoir/Agendoxa/issues/96) con dobles | Los mismos dobles y las [pruebas de integración](packages/database/README.md#pruebas-de-integración) con PostgreSQL | [#74](https://github.com/nanonoir/Agendoxa/issues/74) antes de escrituras reales; [IAM-02](https://github.com/nanonoir/Agendoxa/issues/81) para el HTTP autorizado |
| **Agus** · [EPIC-11](https://github.com/nanonoir/Agendoxa/issues/77) CRM operativo y [#74](https://github.com/nanonoir/Agendoxa/issues/74) | #74 y [OPE-01](https://github.com/nanonoir/Agendoxa/issues/97) con mocks | `pnpm --filter @agendoxa/web mock:api` y los fixtures de `packages/shared/fixtures/` que publica cada dueño de API | Lecturas de agenda y disponibilidad de Gonza; sesión de IAM-03 |
| **Nuria** · [EPIC-12](https://github.com/nanonoir/Agendoxa/issues/78) CRM administrativo y acceso | [ACC-01](https://github.com/nanonoir/Agendoxa/issues/102), [CFG-01](https://github.com/nanonoir/Agendoxa/issues/103) y [CFG-02](https://github.com/nanonoir/Agendoxa/issues/104) con mocks | `mock:api` y el contrato de sesión de IAM-03 con `rewrites` de Next hacia `/api` | Sesión, `/me` y catálogo reales a medida que se publican |

- **Gates:** consultá el [roadmap §5](docs/references/roadmap.md#5-gates-y-dependencias-que-bloquean) para #74 (escrituras reales), el contrato de sesión de IAM-03 y las demás dependencias. La ratificación de MSG-01 ya no bloquea mensajería; las dependencias reales siguen aplicando. NOT-01 no espera WAHA ni pg-boss, salvo que la proyección recuperable necesite la cola.
- **Ownership:** las asignaciones actuales se mantienen, incluidas [IAM-02](https://github.com/nanonoir/Agendoxa/issues/81) y [PLT-01](https://github.com/nanonoir/Agendoxa/issues/85). Una reasignación solo se coordina y se registra en el issue correspondiente cuando existe un bloqueo concreto.
- **Avisar no es pedir permiso:** seguí con lo que no está bloqueado y aplicá [Coordinación y conflictos](CONTRIBUTING.md#coordinación-y-conflictos).
- La validación de los cuatro carriles ([INT-04 #55](https://github.com/nanonoir/Agendoxa/issues/55)) quedó integrada en `develop` con el [PR #72](https://github.com/nanonoir/Agendoxa/pull/72); la matriz y la evidencia están en el [plan completado](docs/exec-plans/completed/int-04-four-lane-validation.md).

</details>

## Documentación y colaboración

- [Contribuir al proyecto](CONTRIBUTING.md): Issues, Projects, ramas, Pull Requests y Definition of Done.

- [Especificaciones de producto](docs/product-specs/index.md): alcance, actores y flujos, con sus estados.
- [Diseños técnicos](docs/design-docs/index.md): dirección propuesta y límites de lectura.
- [Arquitectura actual](ARCHITECTURE.md): implementación y dependencias observables.
- [Guía de agentes](AGENTS.md) y [convenciones de planes](docs/PLANS.md): orientación para cambios y validación.
- [Plantilla de casos de uso](docs/references/use-case-template.md): material de apoyo.

---

<p align="center">
  <img src="apps/web/public/brand/agendoxa-icon-color.svg" width="50" alt="Agendoxa">
</p>

**¿Cuánto tiempo pierde tu equipo pasando turnos del chat a la agenda?** Ese es el paso que resolvemos con este MVP. El cliente sigue usando WhatsApp y quien está atendiendo puede terminar su trabajo sin dejar una consulta esperando.

<p align="center"><a href="https://agendoxa.onflowlabs.com/#acceso-doxa"><strong>Probá Doxa</strong></a> · <a href="https://agendoxa.onflowlabs.com/login"><strong>Abrí la agenda en el CRM</strong></a></p>
