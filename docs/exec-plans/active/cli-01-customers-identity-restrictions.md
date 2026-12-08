# CLI-01 · Clientes, identidad y restricciones

**Estado** En revisión del plan · **Issue** [#96](https://github.com/nanonoir/Agendoxa/issues/96) · **Prioridad** P0 · **Épica** [EPIC-10 #76](https://github.com/nanonoir/Agendoxa/issues/76)

## Objetivo

Gestionar clientes del CRM por negocio y resolver la identidad operativa de WhatsApp según T-2. El backend aplica las restricciones al reservar y el CRM muestra el historial de restricciones y los indicadores derivados. OPE-04 y AGT-02 reciben contratos y dobles antes de la implementación.

| Criterio de aceptación de #96 | Cambio y evidencia esperada |
|---|---|
| Mismo número en dos tenants = dos clientes independientes (BR-CLI-02). | Reusar la unicidad de teléfono por tenant, filtrar cada consulta y mutación por tenant y validar las referencias del mismo negocio. Reproducir EJ-03 en PostgreSQL con el mismo E.164 en A y B, historial y bloqueo solo en A. Probar también IDs ajenos por HTTP. |
| `BLOCKED` impide reservas por WhatsApp y el CRM muestra la advertencia de BR-CLI-09. | Consultar la restricción en la transacción que admite o confirma la reserva con RES-01/05. Probar rechazo de WhatsApp sin nueva reserva ni ocupación y respuesta sin etiquetas internas. OPE-04 muestra la restricción y OPE-02 confirma la advertencia en el alta CRM. Con `bookings.create` y `acknowledgeBlockedCustomer: true`, registrar `blockedException` y actor si las demás reglas se cumplen. Sin aceptación, `422 customer_blocked_requires_acknowledgement`. |
| Sin duplicados por identidad verificable ni fusiones por nombre. | Repetir una identidad externa en su ámbito devuelve el mismo cliente cuando ya está vinculada. Compartir cliente entre conexiones del mismo tenant exige teléfono verificado según T-2. Probar convergencia de remitentes con el mismo teléfono verificado en dos conexiones del mismo negocio, reintentos concurrentes, homónimos independientes, identificadores iguales en ámbitos distintos y colisiones con un teléfono cargado en el CRM. |
| Contratos y mocks para OPE-04 (#100) y AGT-02 (#119). | Publicar Zod, OpenAPI y fixtures CRM por T-6, más el contrato interno de CLI-01 con dobles traducibles a CON-03. Validar los ejemplos con ambos esquemas y ejecutar un escenario de cada consumidor con mocks. |

## Contexto

- El plan se apoya en el [issue #96 y su comentario](https://github.com/nanonoir/Agendoxa/issues/96#issuecomment-7490379257), [roadmap · CLI-01, T-2, T-5 y T-6](../../references/roadmap.md), [UC-03 · BR-CLI-01–12](../../product-specs/uc-03/business-rules.md) e [invariantes](../../product-specs/uc-03/invariants.md), [CON-02 §7.6](../../design-docs/api-contracts.md#76-customers-customers-restrictions-and-incidents), [esquema customers](../../../packages/database/src/schema/customers.ts) y [módulo backend de referencia](../../references/backend-module-reference.md).
- Base `origin/develop` en `b230997`. `customers` ya tiene nombre y teléfono anulables, unicidad parcial `(tenant_id, phone)`, formato E.164, preferencias y estado de borrado. [El esquema de reservas](../../../packages/database/src/schema/bookings.ts) ya tiene vínculo compuesto al solicitante, estado `NO_SHOW`, `blockedException`, actor de creación y `BookingEvent.lateChangeKind`.
- [CON-01](../../design-docs/modules.md) da a `customers` la titularidad del cliente y sus restricciones y a `bookings` la de las reservas y eventos. CON-02 ya describe las rutas en [OpenAPI](../../design-docs/api-contracts.openapi.yaml). Faltan los esquemas compartidos de clientes, fixtures, casos de uso y adaptadores de CLI-01.

## Alcance

- El CRM permite listar, buscar, dar de alta y editar clientes, y consultar su detalle. Nombre requerido en el alta CRM y teléfono opcional. En edición se puede agregar un teléfono si está vacío. Mostrar restricciones vigentes e historial, permitir aplicar y quitar con permiso, actor y motivo. Exponer los indicadores de no-show y cambios tardíos. El historial de reservas se consume por `GET /bookings?customerId=…` de [RES-03 #92](https://github.com/nanonoir/Agendoxa/issues/92).
- En WhatsApp, resolver al solicitante desde un remitente autenticado. Mantener separados solicitante y asistente (BR-CLI-03), reutilizar el nombre capturado (BR-CLI-11) y respetar las restricciones en Reservas. `FULL_PREPAYMENT` exige 100 % verificado y asignado. El incremento sin pagos bloquea la confirmación y usa `deposit_required` en el CRM según CON-02. La excepción Admin con saldo y auditoría forma parte del flujo de pagos diferido.
- G-4 difiere la captura de preferencias y #96 difiere la vinculación manual. Conservar la forma de lectura de preferencias y borrado ya documentada. El procedimiento de borrado pertenece a DAT-01. El límite BR-CLI-10 se aplica atómicamente en Reservas según su política. Se propone dejar los otros incidentes operativos para su propia entrega, sujeto a la pregunta de alcance de abajo.

### Dependencias y dobles

| Dependencia | Trabajo disponible con dobles | Integración real |
|---|---|---|
| [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74) | Contratos, dominio, HTTP de pruebas y repositorios simulados con `RecordingTransactionRunner`. | Gate antes de escrituras reales, incluso las de pruebas contra PostgreSQL. `develop` contiene los PRs #136–#138 de mapeo de errores, grafo y operadores. El issue sigue abierto. Confirmar con Agus que su evidencia cubre el gate antes del corte de persistencia. Reusar `TRANSACTION_RUNNER` de `TenantsModule`, su guard y `transactionOf(scope)`. |
| [IAM-02 #81](https://github.com/nanonoir/Agendoxa/issues/81) | BEF-04 `memberContext` y `FakePermissionChecker` en tests. HTTP con dos tenants, rutas y permisos ejercitados con overrides. | Resolver sesión, membresía activa, actor y permisos efectivos por request. Mantener el controller fuera del arranque normal hasta poder exigir estos controles. Retomar [IAM-03 #82](https://github.com/nanonoir/Agendoxa/issues/82) vía IAM-02 para sesión real. |
| [MSG-01 #110](https://github.com/nanonoir/Agendoxa/issues/110) | Usar el tipo `ExternalSenderIdentity` de [MSG-02](../../../apps/api/src/modules/messaging/application/ports/messaging-transport.port.ts) con fixtures de remitentes en distintos ámbitos y `verifiedPhoneE164` opcional. Ejercitar la resolución y la proyección de rechazo con dobles. | [ADR-0002](../../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md) y [ADR-0003](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md) siguen `Proposed` aunque [#135](https://github.com/nanonoir/Agendoxa/pull/135) se integró. Esperar voto y contrato definitivo para la vinculación persistida con conexiones y la evidencia real del proveedor vía MSG-03/05. |
| [PLT-01 #85](https://github.com/nanonoir/Agendoxa/issues/85) y Reservas | Fijar `Idempotency-Key` y sus respuestas en el contrato. Simular el puerto de indicadores y la consulta de restricciones en reservas. | Antes de habilitar los POST CRM, integrar el replay de plataforma. Para evidencia de reservas, integrar RES-01/05 en la escritura y RES-04a/04b en la lectura de cambios tardíos y correcciones. |

## Plan de ejecución

### PR 1 · Contratos y mocks (T-6)

Publicar `packages/shared/src/contracts/customers.ts` y sus exports en `packages/shared/src/index.ts` junto con los ejemplos de `packages/shared/fixtures/`. Alinear el OpenAPI existente a los esquemas y ejemplos del primer corte. Todos los paths de la tabla empiezan en `/api/v1/tenants/{tenantId}`.

| Operación | Zod y OpenAPI | Permiso y casos para OPE-04 |
|---|---|---|
| `GET /customers` | `listCustomers`, parámetros `query`, `cursor`, `limit` y `CustomerPage` con `CustomerSummary`, `items` y `nextCursor`. `query` acepta fragmento de nombre sin distinguir mayúsculas o prefijo de teléfono con `+`. | `schedule.view`. Vista poblada, vacía, búsqueda y segunda página. `limit` de 1 a 100, predeterminado 25, cursor opaco ligado a los filtros. |
| `POST /customers` | `createCustomer`, `CreateCustomerRequest` y `201 CustomerDetail`. Nombre requerido (1–120), `phone` opcional/anulable y E.164. | `customers.manage`. Alta sin teléfono, E.164 inválido (`400 validation`) y teléfono ocupado dentro del tenant (`409 phone_already_registered`). |
| `GET` y `PATCH /customers/{customerId}` | `getCustomer` y `updateCustomer`, `200 CustomerDetail` y `UpdateCustomerRequest` no vacío. `CustomerDetail` incluye `CustomerIndicators`, restricción actual, preferencias de lectura y borrado. | `schedule.view` para leer, `customers.manage` para editar. Agregar teléfono faltante, `409 phone_already_registered`, `422 phone_change_not_supported`, detalle con dos no-shows y conteos de cancelaciones y reprogramaciones tardías por separado, y detalle con teléfono o nombre nulos. |
| `GET` y `POST /customers/{customerId}/restrictions` | `listCustomerRestrictions` devuelve `200 RestrictionList` en orden cronológico inverso. `applyCustomerRestriction` toma `ApplyRestrictionRequest` y devuelve `201 Restriction`. `RestrictionKind` admite `BLOCKED` y `FULL_PREPAYMENT`. | `schedule.view` para leer, `customers.restrict` para aplicar. Historial activo y cerrado con fechas, motivos y membresías. Usar `null` para ausencia de restricción actual. |
| `POST /customers/{customerId}/restrictions/current/removal` | `removeCustomerRestriction` toma `RemoveRestrictionRequest` y devuelve `200 Restriction` cerrada. Motivo requerido en altas y bajas según `Reason`. | `customers.restrict`. Quitar una restricción y `409 no_active_restriction`. |

- Documentar el encabezado `Idempotency-Key` en los tres POST que mutan estado. Los mocks incluyen los problemas RFC 9457 (`code`, `reason`, `requestId`), `401 session_required`, `403 missing_permission`, `404 not_found` por tenant/membresía o cliente ajeno y los conflictos de replay. Las mutaciones con cookie siguen Origin exacto y CSRF. Usar datos ficticios y validar paridad de ejemplos con Zod y OpenAPI. Mantener descripciones y ejemplos de errores específicos por operación.
- Coordinar con Agus (#100 y #98) el uso de fixtures en `pnpm --filter @agendoxa/web mock:api` y del contrato de `POST /bookings` para `acknowledgeBlockedCustomer`, `blockedException` y `deposit_required`. El mock debe permitir recorrer listado, edición, bloqueo y remoción sin PostgreSQL. Dejar el historial de reservas y el detalle de cambios ejecutados en la integración con RES-03/04a y avisar qué datos quedan simulados.
- Entregar a Nano (#119) el doble en proceso del contrato de clientes para resolver al solicitante por contexto confiable y verificar su restricción dentro del comando de reservas. Usar el contexto y `Result` de [CON-03](../../design-docs/integration-contracts.md), con casos de mismo remitente repetido, teléfono verificado compartido, identidad sin teléfono, tenant ajeno y cliente restringido. La herramienta recibe solo la proyección segura del rechazo. Los IDs y el ámbito de recursos salen del contexto del backend. Validar que el resultado cliente no contenga `currentRestriction`, `indicators`, motivos, actor ni `blockedException`.

### PR 2 · CRUD y lecturas compuestas

Crear los casos de uso y el adaptador HTTP de `customers` siguiendo el módulo de referencia. Aplicar tenant explícito, permisos por operación, orden estable por nombre e ID y `phone_already_registered` ante la restricción de unicidad específica. Probar CRUD y errores con dobles. Para respetar el grafo de módulos, la composición de lecturas vive por encima de `customers` y `bookings` (ubicación pendiente en API-Q-10). En alta y edición, construir `CustomerDetail` con la misma composición de detalle después del commit. Inicialmente usar un doble de indicadores; integrar la persistencia de clientes tras INF-01.

### PR 3 · Persistencia e historial de restricciones

Integrar `CustomerRestriction` y sus operaciones con guard y una transacción. El reemplazo cierra la anterior y abre la nueva en la misma unidad, y la baja cierra la activa. Derivar el actor de la membresía validada. Probar tenant ajeno, motivos, rollback y dos altas concurrentes que conservan el historial y una única activa. Dar a RES-01/05 una consulta de la restricción dentro del mismo `TransactionScope` del comando de reserva y probar con el dueño de la escritura que `BLOCKED` impide crear la reserva por WhatsApp y que `FULL_PREPAYMENT` impide confirmarla en el incremento sin pagos.

### PR 4 · Integraciones reales, por dependencia

- **4a · CRM.** Vincular IAM-02/PLT-01 y habilitar las rutas CRM con pruebas HTTP de dos usuarios y dos negocios. Verificar rechazo sin permiso, la advertencia de alta y la excepción CRM real con #98 y RES-01.
- **4b · Indicadores.** Conectar el lector de `bookings` a la composición y comprobar cambios tardíos, corrección de no-show y consulta del historial. Una cancelación o reprogramación iniciada por el negocio, una consulta o un reintento técnico dejan el contador igual.
- **4c · WhatsApp.** Con MSG-01 y el intake real, persistir la asociación acordada al remitente autenticado. Usar su clave única y resolver el alta o reuso y el vínculo en una unidad atómica por tenant, respetando los owners. Probar que dos entregas concurrentes sin teléfono reutilizan el vínculo de su mismo ámbito. Verificar el bloqueo real al admitir o confirmar con RES-01/05.

Usar `Refs #96` en los cortes parciales. El corte final reúne la evidencia de los cuatro criterios y actualiza este plan antes de solicitar revisión.

### Migración y orden

| Cambio | Tratamiento |
|---|---|
| `CustomerRestriction` | Migración nueva. Tabla con referencias compuestas por tenant a cliente y membresías de aplicación y remoción, `kind`, motivo, fechas y motivo de remoción. Índice único parcial por `(tenant_id, customer_id)` con `effective_to IS NULL` y consistencia de datos al cerrar. Los clientes existentes arrancan sin fila activa. |
| Búsqueda, alta y edición, no-shows, cambios tardíos y excepción `BLOCKED` | Reusar `customers` y sus constraints, `bookings.customer_id`/estado, `booking_events.late_change_kind`, `blocked_exception` y actor de creación. Query de no-shows sobre el estado actual por solicitante (una vez por reserva, incluso con asistente), `problematic` desde dos. Los cambios tardíos cuentan eventos ejecutados de solicitud del cliente, por tipo y una vez por operación. `bookings` publica también la historia. Los indicadores se calculan en lectura y no requieren columnas ni backfill. Evaluar índices adicionales solo con evidencia de la consulta. |
| Vínculo duradero de remitente externo y cliente | Condicionado al contrato de MSG-01 y a la decisión de identidad. Si alcanza la asociación de `Conversation.customer_id` prevista en el ERD, su esquema va con Mensajería. Si hace falta persistir evidencia o un enlace propio de clientes, acordar el diseño y generar una migración posterior. El ERD difiere `CustomerIdentity`. Ningún backfill convierte teléfonos previos en verificados. |

- El journal de la base termina en `0004_review-transactional-guards`. [PR #165](https://github.com/nanonoir/Agendoxa/pull/165) lleva `0005_catalog-query-indexes`. Coordinar con su autor y con Plataforma el orden real, en especial si sesiones o idempotencia incorporan esquema según T-5. Generar CLI-01 desde `origin/develop` actualizado después de integrar #165. El `0006` es candidato si sigue libre.
- Seguir la [guía de cambios de esquema en paralelo](../../../packages/database/README.md#cambios-de-esquema-en-paralelo). Verificar que el nuevo SQL, snapshot y entrada del journal continúen el último `idx`, `prevId` y `when`. Regenerar únicamente artefactos propios aún locales y descartables ante un cruce. Probar `pnpm db:check`, generación sin cambios residuales y aplicación sobre PostgreSQL tanto vacío como con datos previos.

## Progreso

- [x] Revisar #96 y fuentes, crear la rama desde `origin/develop` actualizado y redactar el ExecPlan para revisión.
- [ ] Publicar contratos y validar el handoff con OPE-04 y AGT-02.
- [ ] Implementar CRUD, restricciones y proyecciones con los gates correspondientes.
- [ ] Integrar IAM, Mensajería y Reservas y comprobar los criterios con las dependencias reales.

## Decisiones

- T-2 fija el cliente por tenant y la unión entre conexiones solo por teléfono verificado. El remitente se compara en el ámbito autenticado del proveedor, instalación y conexión. Un identificador opaco sin teléfono es válido. La conversación es de una conexión y un remitente; varias conversaciones pueden apuntar al mismo cliente cuando hay evidencia. La verificación proviene del adaptador; nombre visible, texto libre, IDs del modelo y un teléfono ingresado en la UI carecen de esa prueba.
- BR-CLI-08/09 y el ERD fijan una sola restricción vigente y conservan los cambios con actor y motivo. `NONE` se representa mediante ausencia de fila activa. BR-CLI-06/07/12 derivan señales de Reservas; las señales por sí solas no aplican restricciones.

### Preguntas abiertas para revisar

1. Cuando un remitente aporta un E.164 verificado que ya figura como teléfono de contacto en el CRM sin evidencia de verificación, ¿qué prueba habilita el enlace, qué resultado damos ante la colisión y dónde queda registrada esa evidencia? Confirmar con MSG-01 si `Conversation.customer_id` alcanza para conservar continuidad sin teléfono y qué hacer si un remitente ya vinculado aporta evidencia que apunta a otro cliente. Para el primer corte, conservar la asociación previa y dejar separados los casos ambiguos hasta acordar el procedimiento.
2. ¿Dónde queda la composición de lectura de clientes (API-Q-10)? Acordar con Reservas los contratos del resumen y del historial de cambios tardíos, y con PLT-01 cómo recuperar la respuesta de alta si la escritura ya se confirmó y falla la lectura de `CustomerDetail`, evitando repetir la escritura o cambiar el resultado de un replay ya completado.
3. ¿Confirmás que `CustomerIncident` se difiere? §7.6 describe sus rutas, pero #96 enumera CRUD, restricciones e indicadores. Si debe entrar, resolver API-Q-19 con RES-01 antes de fijar el contrato de alta o su migración.

## Validación

- **Plan.** Verificados 16 enlaces locales, las ocho secciones de PLANS, los siete IDs de operación de OpenAPI, UTF-8 y `git diff --cached --check`. Para esta etapa documental, lint, typecheck, pruebas de aplicación y build se reservan para los cortes que cambien código, según [AGENTS.md](../../../AGENTS.md#focused-validation).
- **Contratos.** Ejecutar `pnpm --filter @agendoxa/shared lint`, `typecheck` y `build` con el mismo filtro, validar ejemplos contra Zod/OpenAPI y probar los escenarios del mock en Web y del doble en Agente.
- **API y base.** Ejecutar `lint`, `typecheck` y `build` con los filtros `@agendoxa/api` y `@agendoxa/database`. Compilar shared y database antes de las pruebas directas. Ejecutar unitarias de `customers` y `module-graph.spec.ts` con `pnpm --filter @agendoxa/api test`, E2E de clientes con `pnpm --filter @agendoxa/api test:e2e` y `pnpm db:test:up`, `pnpm test:db` y `pnpm --filter @agendoxa/api test:integration` con `DATABASE_URL_TEST`. Verificar reintentos, rollback, carreras, aislamiento A/B/A y atribución al solicitante en PostgreSQL.
- **Cierre.** Verificar cada criterio de #96 con los servicios reales y la [DoD](../../../CONTRIBUTING.md#definition-of-done). Actualizar resultados y registrar los pendientes que impidan el cierre. Mover este mismo archivo a `completed/` en el PR que completa la entrega.

## Resultado final de implementación

Pendiente. Esta etapa entrega el plan para revisión.
