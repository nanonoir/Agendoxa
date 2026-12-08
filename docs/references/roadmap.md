# Agendoxa — Roadmap del incremento funcional 01

**Fecha:** 6 de diciembre de 2026 · **Estado:** planificación aprobada por el responsable de producto; épicas y tickets materializados en GitHub y en el [Project del equipo](https://github.com/users/nanonoir/projects/3). Este documento organiza la ejecución: no reemplaza las especificaciones, los contratos ni los ADRs, y no convierte sus propuestas en reglas de negocio. Los cambios de arquitectura que contradicen decisiones vigentes siguen el procedimiento de la [gobernanza](../design-docs/governance.md) mediante sus propios tickets.

> **Qué aprueba este roadmap y qué no.** Aprobar el roadmap aprueba la planificación (épicas, tickets, gates y orden). No ratifica el cambio de producto de BR-DAT-05 y P-32 (G-3): su votación del equipo está **pendiente** y no bloquea la integración de este documento. Tampoco acepta los ADR de [MSG-01 (#110)](https://github.com/nanonoir/Agendoxa/issues/110). **WAHA es el proveedor objetivo de la planificación** (G-2). La reconciliación de red privada, GOWS condicionado, ausencia de fallback, conexiones múltiples, handoff y avisos solo de CRM está escrita en [ADR-0002](../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md) y [ADR-0003](../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md), ambos `Proposed` (§2.4). Hasta el voto no autorizan implementación. Evolution API/Baileys queda como dirección histórica descartada por G-2, no como proveedor vigente.

## 1. Objetivo

Entregar un circuito de reservas **sin seña** de punta a punta, con CRM, WhatsApp (WAHA) y LangGraph, y validarlo con al menos un negocio real. La etapa no reemplaza el alcance completo del MVP: pagos, señas, comprobantes, caja, lista de espera y recordatorios siguen en el MVP y quedan fuera de este incremento.

## 2. Decisiones

### 2.1 Decisiones de planificación originales

Resultado del primer Grill Me. La columna *Estado* indica si un ajuste posterior (§2.2) las modifica.

| N.º | Decisión | Estado |
|---|---|---|
| 1 | Circuito completo sin seña: CRM, WhatsApp y LangGraph. | Vigente |
| 2 | Desarrollo paralelo con integración incremental. | Vigente |
| 3 | Tickets por capacidad funcional, divisibles en PRs. | Vigente |
| 4 | Adaptadores WAHA y Meta Cloud API desde este incremento; Tech Provider en paralelo. | **Reemplazada por G-2** |
| 5 | Múltiples conexiones por tenant, generales o restringidas a recursos, con proveedor por conexión. | Vigente: varias conexiones por tenant, generales o restringidas. El «proveedor por conexión» no forma parte de la propuesta MSG-01: un solo proveedor en el MVP, sin cambio automático (§2.4, pendiente de voto). |
| 6 | Responsables por área: Nahuel (identidad, plataforma, mensajería, IA e infraestructura), Gonza (backend operativo), Agus (CRM operativo), Nuria (CRM administrativo y acceso). | **Ajustada por G-1 y T-7** |
| 7 | Pruebas según la naturaleza del cambio, sin cobertura arbitraria ni TDD obligatorio. | Vigente |
| 8 | Cualquier integrante puede revisar cualquier PR; se conservan gobernanza y protecciones. | Vigente |
| 9 | Kanban continuo, prioridades P0/P1/P2, sin sprints ni fechas. | Vigente |
| 10 | Piloto controlado con uno o dos negocios y onboarding manual. | Vigente; precisada por G-3 y G-5 |
| 11 | VPS dedicado, Docker Compose, CI/CD, backups externos y monitoreo. | Vigente; borde de red según G-6 |
| 12 | Configuración centralizada multiproveedor de modelos IA, comenzando con uno. | Vigente |
| 13 | Cliente único por tenant, conversaciones por conexión y operación restringida a los recursos autorizados de la conexión. | Vigente; identidad precisada por T-2 |
| 14 | El agente cumple las reglas y políticas configuradas por cada negocio y las especificaciones; el backend es autoritativo. | Vigente |
| 15 | Evolución progresiva del ERD y la arquitectura, con migraciones coordinadas. | Vigente |
| 16 | Seis épicas por área de entrega. | Vigente (EPIC-09 a EPIC-14) |
| 17 | Responsabilidades iniciales flexibles. | Vigente; precisada por G-1 |
| 18 | Cierre técnico con CRM funcional, proveedores probados, un negocio real, monitoreo y recuperación. | **Ajustada por G-2 y G-3** (§7) |

### 2.2 Ajustes aprobados tras la auditoría (Grill Me del 6 de diciembre de 2026)

| N.º | Decisión |
|---|---|
| G-1 | Se mantienen las asignaciones iniciales. Agus o Nuria pueden tomar tickets de backend de Nahuel cuando bloqueen su progreso, coordinándolo antes en el issue para evitar trabajo duplicado. No hay traspasos acordados de antemano: IAM-02 ([#81](https://github.com/nanonoir/Agendoxa/issues/81)) y PLT-01 ([#85](https://github.com/nanonoir/Agendoxa/issues/85)) conservan su asignación actual, y cualquier reasignación se coordina y se registra en el issue correspondiente cuando exista un bloqueo concreto. La cantidad de tickets no mide la carga. |
| G-2 | Proveedores de WhatsApp: **WAHA P0**, único obligatorio del MVP, preferentemente con el motor GOWS previa validación; **YCloud P1** opcional; **Meta Cloud API directa P2**, posterior y sin bloquear (el trámite de Tech Provider puede demorarse o no concretarse); **Evolution API descartada**. Contrato común y adaptadores independientes; el agente y el dominio son agnósticos al proveedor, sin anticipar capacidades exclusivas de YCloud o Meta. Es la dirección objetivo de la planificación del 6 de diciembre de 2026. [MSG-01](https://github.com/nanonoir/Agendoxa/issues/110) la escribe en dos ADR `Proposed` (§2.4). Ese texto no es el voto del equipo ni autoriza implementación. Evolution API/Baileys queda como dirección histórica descartada por esta fila. |
| G-3 | Sin validación legal externa obligatoria antes del piloto (BR-DAT-05 y P-32 actualizadas como acuerdo del responsable de producto, para revisión del equipo). **Votación del equipo sobre BR-DAT-05 y P-32: pendiente.** No bloquea la integración de este roadmap, y aprobar el roadmap no ratifica ese cambio de producto; hasta que se vote, la regla vale como acuerdo del responsable de producto y el resultado se registra en BR-DAT-05 y P-32. Se mantienen las obligaciones aplicables de privacidad. Los pedidos de eliminación de datos se reconocen, registran y derivan a un operador humano, que aplica un procedimiento documentado y auditable ([DAT-01](https://github.com/nanonoir/Agendoxa/issues/131)); el flujo automático queda diferido con trazabilidad. |
| G-4 | La pregunta de consentimiento de BR-NOT-09 se difiere hasta que existan recordatorios o lista de espera. No se persisten preferencias de avisos en este incremento. |
| G-5 | En el piloto, el operador técnico da de alta al personal y restablece contraseñas con un comando auditado; el Admin gestiona roles, permisos y desactivación de membresías desde el CRM. TEN-Q1: la desactivación global de un usuario es solo del operador, que protege al último Admin de cada negocio. TEN-Q6 queda diferida (invitación por enlace). |
| G-6 | Sesión de mismo origen: `rewrites` de Next en desarrollo; Cloudflare (preferentemente Tunnel) o Nginx en staging y producción, decidido en el ADR de [OPS-01](https://github.com/nanonoir/Agendoxa/issues/126). Cada instancia selecciona un solo perfil de cookie de CON-02, con `Path=/` para que el layout en `/crm` la reciba. Los Server Components reenvían solo el nombre configurado, sin fallback. Las mutaciones con cookie van a `/api` y requieren Origin exacto y CSRF. |

### 2.3 Decisiones técnicas tomadas en la auditoría

| N.º | Decisión |
|---|---|
| T-1 | [MSG-01](https://github.com/nanonoir/Agendoxa/issues/110) produce dos ADRs de nivel 3 (estrategia de proveedores; conexiones múltiples por tenant) y actualiza las especificaciones afectadas en el mismo PR. Su votación deja también constancia de que el equipo aplica DOC-03 ([#20](https://github.com/nanonoir/Agendoxa/issues/20)). |
| T-2 | El remitente se identifica por un identificador externo del proveedor más un teléfono opcional (WAHA puede entregar `@lid`; YCloud y Meta usan BSUID). Dentro del tenant se unifica solo por teléfono verificado; sin él quedan clientes separados. Nunca se fusiona por nombre (BR-CLI-05). |
| T-3 | La pausa de BR-NOT-05 se define por conexión; la IA global sigue siendo por tenant (BR-HND-04). |
| T-4 | [JOB-01](https://github.com/nanonoir/Agendoxa/issues/86) incorpora pg-boss con su propio ADR de nivel 3, porque reservas (vencimiento del HOLD), mensajería y notificaciones lo necesitan. **Anotación MSG-01, pendiente de voto (§2.4):** esta fila de auditoría no se reescribe. La propuesta saca a los avisos internos de CRM de ese gate, salvo que la proyección recuperable necesite pg-boss. |
| T-5 | Orden sugerido de migraciones, siguiendo la [guía de cambios de esquema en paralelo](../../packages/database/README.md#cambios-de-esquema-en-paralelo): sesiones → idempotencia → restricciones de cliente → conexiones → conversaciones y mensajes → notificaciones → auditoría. pg-boss administra su esquema fuera de Drizzle. |
| T-6 | Contrato primero: el dueño de cada API publica Zod, OpenAPI y fixtures al iniciar su ticket, con sus consumidores. |
| T-7 | [#74](https://github.com/nanonoir/Agendoxa/issues/74) pasa a EPIC-09 con su responsable; Gonza figura como responsable de EPIC-10; el login de Nuria es @Nuriaa05. |

### 2.4 Propuesta MSG-01, pendiente de voto del equipo

El responsable técnico aprobó el plan local el 7 de diciembre de 2026. **No es un acuerdo del equipo.** [ADR-0002](../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md) y [ADR-0003](../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md) siguen `Proposed`. Hasta el voto no autorizan migraciones ni adaptadores de MSG-04/MSG-05. No certifican WAHA.

Límites que la propuesta agrega sobre G-2 y sobre las decisiones 5 y T-2–T-4, sin borrar esas filas:

- WAHA es el único proveedor del MVP, en red privada. GOWS es el motor inicial solo si MSG-03 lo califica. No hay fallback ni cambio automático de proveedor, motor o número. YCloud, Meta oficial y Coexistence no son entregables de este incremento; MSG-08/09/10 conservan su trazabilidad.
- Varias conexiones por tenant, generales o limitadas a recursos. El alcance cubre consulta, alta, cancelación y reprogramación por WhatsApp, con origen y destino en la reprogramación. El RBAC del CRM no se recorta. Se responde por la conexión original. La pausa no bloquea avisos internos. La caída técnica no es pausa ni retiro.
- Handoff con controles independientes (IA global, habilitación por conexión, intervención por conversación y disponibilidad del canal). Vencimiento persistido: default 30 minutos, preset 15/30/60 por conexión; cada respuesta humana confirmada lo extiende. Un preset nuevo no altera un vencimiento en curso. La toma indefinida no pasa a temporal por una respuesta. Un comando ya admitido puede terminar y recuperarse con la misma identidad; un grafo vivo no autoriza una mutación nueva durante la toma. No se reenvían respuestas suprimidas.
- Ambigüedad: suspensión inicial, distinguible del handoff humano, liberada por revisión o devolución autorizada, no por un vencimiento calculado desde el evento ambiguo. Si MSG-03 muestra que perjudica la operación, se desactiva solo ese bloqueo. La intervención confirmada siempre activa el handoff. Sin detección nativa confiable no hay piloto comercial.
- Avisos del MVP solo en el CRM. La acción manual confirma en pantalla. Cada alta, cancelación o reprogramación automática exitosa genera un aviso interno deduplicado, aunque se suprima la respuesta de WhatsApp o caiga WAHA. No revierte la reserva. Recordatorios y lista de espera siguen diferidos (G-4).

**Dependencias que la propuesta cambia, todavía sin voto:** [NOT-01](https://github.com/nanonoir/Agendoxa/issues/117) avanza con resultados simulados de reservas y no espera WAHA ni el ADR de JOB-01, salvo que la proyección recuperable necesite pg-boss. Cierra con los tres resultados reales y la consulta autorizada del CRM. MSG-02 no espera IAM ni pg-boss. MSG-03 puede probar GOWS antes de cerrar el puerto. MSG-05 sigue esperando el voto de MSG-01 y el ADR de JOB-01 para sus partes de intake durable.

## 3. Cómo leer los tickets

- **P0:** fundamento o dependencia compartida. **P1:** necesario para el cierre. **P2:** posterior, no bloquea el cierre.
- **Implementación:** debe resolverse antes del cambio afectado, no antes de empezar trabajo independiente. **Integración:** no impide desarrollar ni probar con mocks o dobles.
- El alcance completo, los criterios y las referencias de cada ticket están en su issue. Las épicas agrupan sus tickets como sub-issues.
- Estado inicial en el Project: **Ready** para lo que puede empezar ya; **Backlog** para lo que espera una dependencia de implementación o es posterior.

## 4. Épicas y tickets

### EPIC-09 — Identidad y plataforma | [#75](https://github.com/nanonoir/Agendoxa/issues/75) | @nanonoir

| Ticket | Issue | P | Responsable | Implementación | Integración |
|---|---|---|---|---|---|
| IAM-01 — Alta del primer Admin, membresías y comando de operador | [#30](https://github.com/nanonoir/Agendoxa/issues/30) | P0 | @nanonoir | #74 antes de escrituras reales. | IAM-02, AUD-01. |
| IAM-02 — Contexto de tenant y autorización | [#81](https://github.com/nanonoir/Agendoxa/issues/81) | P0 | @nanonoir | coordinación del mapeo de errores con INF-01 [#74](https://github.com/nanonoir/Agendoxa/issues/74). | IAM-03 [#82](https://github.com/nanonoir/Agendoxa/issues/82) para la sesión real. |
| IAM-03 — Autenticación, sesiones y transporte web–API | [#82](https://github.com/nanonoir/Agendoxa/issues/82) | P0 | @nanonoir | ninguna; puede empezar ya. | IAM-01 [#30](https://github.com/nanonoir/Agendoxa/issues/30) (usuarios reales) y IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81). |
| IAM-04 — Contexto CRM, roles y membresías | [#83](https://github.com/nanonoir/Agendoxa/issues/83) | P1 | @nanonoir | ninguna; puede empezar ya. | IAM-01 [#30](https://github.com/nanonoir/Agendoxa/issues/30), IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81) y IAM-03 [#82](https://github.com/nanonoir/Agendoxa/issues/82). |
| IAM-05 — Perfil del negocio y lectura pública | [#84](https://github.com/nanonoir/Agendoxa/issues/84) | P1 | @nanonoir | ninguna; puede empezar ya. | CAT-02 [#89](https://github.com/nanonoir/Agendoxa/issues/89) y MSG-04 [#113](https://github.com/nanonoir/Agendoxa/issues/113) para el perfil completo; MSG-01 [#110](https://github.com/nanonoir/Agendoxa/issues/110) para el CTA multinúmero. |
| INF-01 — Robustez de la infraestructura transaccional | [#74](https://github.com/nanonoir/Agendoxa/issues/74) | P0 | @AgustindelosReyes | ninguna; arranca ya. | coordinar el mapeo de errores con IAM-02. |
| PLT-01 — Idempotency-Key en comandos HTTP | [#85](https://github.com/nanonoir/Agendoxa/issues/85) | P0 | @nanonoir | INF-01 [#74](https://github.com/nanonoir/Agendoxa/issues/74) (mapeo de errores en `platform/http`). | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81) para el actor real. |
| JOB-01 — Cola durable con pg-boss | [#86](https://github.com/nanonoir/Agendoxa/issues/86) | P0 | @nanonoir | votación del ADR antes de integrar. | — |
| AUD-01 — Auditoría administrativa | [#87](https://github.com/nanonoir/Agendoxa/issues/87) | P1 | @nanonoir | ninguna; puede empezar ya. | IAM-01 [#30](https://github.com/nanonoir/Agendoxa/issues/30), IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81) y el incidente de login de IAM-03 [#82](https://github.com/nanonoir/Agendoxa/issues/82). Ese incidente no es el rastro de auditoría ni un incidente de cliente. |

### EPIC-10 — Backend operativo | [#76](https://github.com/nanonoir/Agendoxa/issues/76) | @gonzaloogv

| Ticket | Issue | P | Responsable | Implementación | Integración |
|---|---|---|---|---|---|
| CAT-01 — Servicios, recursos y compatibilidad | [#88](https://github.com/nanonoir/Agendoxa/issues/88) | P0 | @gonzaloogv | INF-01 [#74](https://github.com/nanonoir/Agendoxa/issues/74) antes de escrituras reales. | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81); prueba conjunta con RES-01 [#31](https://github.com/nanonoir/Agendoxa/issues/31). |
| CAT-02 — Calendarios, horarios y excepciones | [#89](https://github.com/nanonoir/Agendoxa/issues/89) | P0 | @gonzaloogv | CAT-01 [#88](https://github.com/nanonoir/Agendoxa/issues/88); INF-01 [#74](https://github.com/nanonoir/Agendoxa/issues/74) antes de escrituras reales. | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81). |
| CAT-03 — Políticas de reserva y parámetros de asignación | [#90](https://github.com/nanonoir/Agendoxa/issues/90) | P0 | @gonzaloogv | CAT-01 [#88](https://github.com/nanonoir/Agendoxa/issues/88); INF-01 [#74](https://github.com/nanonoir/Agendoxa/issues/74) antes de escrituras reales. | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81). |
| RES-01 — Escritura atómica de reservas y compatibilidad | [#31](https://github.com/nanonoir/Agendoxa/issues/31) | P0 | @gonzaloogv | #74 antes de escrituras reales. | CAT-01/02/03, CLI-01, PLT-01, IAM-02. |
| RES-02 — Disponibilidad y asignación de recurso | [#91](https://github.com/nanonoir/Agendoxa/issues/91) | P0 | @gonzaloogv | CAT-01 [#88](https://github.com/nanonoir/Agendoxa/issues/88), CAT-02 [#89](https://github.com/nanonoir/Agendoxa/issues/89) y CAT-03 [#90](https://github.com/nanonoir/Agendoxa/issues/90). | RES-01 [#31](https://github.com/nanonoir/Agendoxa/issues/31); MSG-01 [#110](https://github.com/nanonoir/Agendoxa/issues/110) para el alcance por conexión. |
| RES-03 — Agenda y consultas de reservas | [#92](https://github.com/nanonoir/Agendoxa/issues/92) | P1 | @gonzaloogv | CAT-02 [#89](https://github.com/nanonoir/Agendoxa/issues/89) y RES-01 [#31](https://github.com/nanonoir/Agendoxa/issues/31). | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81). |
| RES-04a — Cancelación y reprogramación | [#93](https://github.com/nanonoir/Agendoxa/issues/93) | P1 | @gonzaloogv | RES-01 [#31](https://github.com/nanonoir/Agendoxa/issues/31) y RES-02 [#91](https://github.com/nanonoir/Agendoxa/issues/91); INF-01 [#74](https://github.com/nanonoir/Agendoxa/issues/74). | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81). |
| RES-04b — Resultado, no-show, corrección y remanente | [#94](https://github.com/nanonoir/Agendoxa/issues/94) | P1 | @gonzaloogv | RES-01 [#31](https://github.com/nanonoir/Agendoxa/issues/31); INF-01 [#74](https://github.com/nanonoir/Agendoxa/issues/74). | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81). |
| RES-05 — HOLD conversacional, confirmación y vencimiento | [#95](https://github.com/nanonoir/Agendoxa/issues/95) | P0 | @gonzaloogv | RES-01 [#31](https://github.com/nanonoir/Agendoxa/issues/31) y RES-02 [#91](https://github.com/nanonoir/Agendoxa/issues/91). | JOB-01 [#86](https://github.com/nanonoir/Agendoxa/issues/86) (se avanza con su doble). |
| CLI-01 — Clientes, identidad y restricciones | [#96](https://github.com/nanonoir/Agendoxa/issues/96) | P0 | @gonzaloogv | INF-01 [#74](https://github.com/nanonoir/Agendoxa/issues/74) antes de escrituras reales. | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81); MSG-01 [#110](https://github.com/nanonoir/Agendoxa/issues/110) para la identidad multiproveedor. |

### EPIC-11 — CRM operativo | [#77](https://github.com/nanonoir/Agendoxa/issues/77) | @AgustindelosReyes

| Ticket | Issue | P | Responsable | Implementación | Integración |
|---|---|---|---|---|---|
| OPE-01 — Agenda y disponibilidad | [#97](https://github.com/nanonoir/Agendoxa/issues/97) | P0 | @AgustindelosReyes | ninguna; puede empezar ya. | RES-02 [#91](https://github.com/nanonoir/Agendoxa/issues/91), RES-03 [#92](https://github.com/nanonoir/Agendoxa/issues/92) e IAM-03 [#82](https://github.com/nanonoir/Agendoxa/issues/82). |
| OPE-02 — Consulta y alta manual de reservas | [#98](https://github.com/nanonoir/Agendoxa/issues/98) | P1 | @AgustindelosReyes | OPE-01 [#97](https://github.com/nanonoir/Agendoxa/issues/97) (layout de operación). | RES-01 [#31](https://github.com/nanonoir/Agendoxa/issues/31), RES-03 [#92](https://github.com/nanonoir/Agendoxa/issues/92), CLI-01 [#96](https://github.com/nanonoir/Agendoxa/issues/96) y PLT-01 [#85](https://github.com/nanonoir/Agendoxa/issues/85). |
| OPE-03 — Ciclo de vida de reservas | [#99](https://github.com/nanonoir/Agendoxa/issues/99) | P1 | @AgustindelosReyes | OPE-02 [#98](https://github.com/nanonoir/Agendoxa/issues/98). | RES-04a [#93](https://github.com/nanonoir/Agendoxa/issues/93) y RES-04b [#94](https://github.com/nanonoir/Agendoxa/issues/94). |
| OPE-04 — Clientes | [#100](https://github.com/nanonoir/Agendoxa/issues/100) | P1 | @AgustindelosReyes | ninguna; puede empezar ya. | CLI-01 [#96](https://github.com/nanonoir/Agendoxa/issues/96) y RES-03 [#92](https://github.com/nanonoir/Agendoxa/issues/92). |
| OPE-05 — Bandeja de conversaciones y atención humana | [#101](https://github.com/nanonoir/Agendoxa/issues/101) | P1 | @AgustindelosReyes | ninguna; puede empezar ya. | MSG-04 [#113](https://github.com/nanonoir/Agendoxa/issues/113), MSG-06 [#115](https://github.com/nanonoir/Agendoxa/issues/115), MSG-07 [#116](https://github.com/nanonoir/Agendoxa/issues/116) y NOT-01 [#117](https://github.com/nanonoir/Agendoxa/issues/117). |

### EPIC-12 — CRM administrativo y acceso | [#78](https://github.com/nanonoir/Agendoxa/issues/78) | @Nuriaa05

| Ticket | Issue | P | Responsable | Implementación | Integración |
|---|---|---|---|---|---|
| ACC-01 — Login, selector de negocio y sesión del CRM | [#102](https://github.com/nanonoir/Agendoxa/issues/102) | P0 | @Nuriaa05 | ninguna; puede empezar ya. | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81), IAM-03 [#82](https://github.com/nanonoir/Agendoxa/issues/82) e IAM-04 [#83](https://github.com/nanonoir/Agendoxa/issues/83). Coordinar layout con @AgustindelosReyes. |
| CFG-01 — Perfil y configuración general | [#103](https://github.com/nanonoir/Agendoxa/issues/103) | P0 | @Nuriaa05 | ninguna; puede empezar ya. | IAM-05 [#84](https://github.com/nanonoir/Agendoxa/issues/84). |
| CFG-02 — Servicios y recursos | [#104](https://github.com/nanonoir/Agendoxa/issues/104) | P0 | @Nuriaa05 | ninguna; puede empezar ya. | CAT-01 [#88](https://github.com/nanonoir/Agendoxa/issues/88). |
| CFG-03 — Horarios y calendarios | [#105](https://github.com/nanonoir/Agendoxa/issues/105) | P1 | @Nuriaa05 | ninguna; puede empezar ya. | CAT-02 [#89](https://github.com/nanonoir/Agendoxa/issues/89). |
| CFG-04 — Políticas de reserva y asignación | [#106](https://github.com/nanonoir/Agendoxa/issues/106) | P1 | @Nuriaa05 | ninguna; puede empezar ya. | CAT-03 [#90](https://github.com/nanonoir/Agendoxa/issues/90). |
| CFG-05 — Roles, permisos y membresías | [#107](https://github.com/nanonoir/Agendoxa/issues/107) | P1 | @Nuriaa05 | ninguna; puede empezar ya. | IAM-04 [#83](https://github.com/nanonoir/Agendoxa/issues/83). |
| CFG-06 — Conexiones WhatsApp e IA global | [#108](https://github.com/nanonoir/Agendoxa/issues/108) | P1 | @Nuriaa05 | ninguna; puede empezar ya. | MSG-04 [#113](https://github.com/nanonoir/Agendoxa/issues/113) y MSG-07 [#116](https://github.com/nanonoir/Agendoxa/issues/116). |
| WEB-01 — Landing pública del negocio | [#109](https://github.com/nanonoir/Agendoxa/issues/109) | P1 | @Nuriaa05 | ninguna; puede empezar ya. | IAM-05 [#84](https://github.com/nanonoir/Agendoxa/issues/84), CAT-01 [#88](https://github.com/nanonoir/Agendoxa/issues/88) y MSG-01 [#110](https://github.com/nanonoir/Agendoxa/issues/110). Propuesta §2.4, pendiente de voto: el CTA usa solo números públicos, habilitados y operativos. |

### EPIC-13 — WhatsApp y LangGraph | [#79](https://github.com/nanonoir/Agendoxa/issues/79) | @nanonoir

| Ticket | Issue | P | Responsable | Implementación | Integración |
|---|---|---|---|---|---|
| MSG-01 — ADRs de proveedores de WhatsApp y conexiones múltiples | [#110](https://github.com/nanonoir/Agendoxa/issues/110) | P0 | @nanonoir | ninguna; puede empezar ya. | — |
| MSG-02 — Puerto de mensajería neutral y dobles | [#111](https://github.com/nanonoir/Agendoxa/issues/111) | P0 | @nanonoir | cerrar cambios con MSG-01 [#110](https://github.com/nanonoir/Agendoxa/issues/110); CON-03 vigente para empezar. | — |
| MSG-03 — Adaptador WAHA (GOWS) | [#112](https://github.com/nanonoir/Agendoxa/issues/112) | P0 | @nanonoir | MSG-02 [#111](https://github.com/nanonoir/Agendoxa/issues/111) para cerrar el contrato; la prueba técnica puede empezar ya. | — |
| MSG-04 — Conexiones e identidad del canal | [#113](https://github.com/nanonoir/Agendoxa/issues/113) | P0 | @nanonoir | votación de MSG-01 [#110](https://github.com/nanonoir/Agendoxa/issues/110); MSG-02 [#111](https://github.com/nanonoir/Agendoxa/issues/111). | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81) para la API privada. |
| MSG-05 — Intake y mensajería durable | [#114](https://github.com/nanonoir/Agendoxa/issues/114) | P0 | @nanonoir | votación de MSG-01 [#110](https://github.com/nanonoir/Agendoxa/issues/110); ADR de JOB-01 [#86](https://github.com/nanonoir/Agendoxa/issues/86); MSG-02 [#111](https://github.com/nanonoir/Agendoxa/issues/111) y MSG-04 [#113](https://github.com/nanonoir/Agendoxa/issues/113). | — |
| MSG-06 — Conversaciones, historial y envío manual | [#115](https://github.com/nanonoir/Agendoxa/issues/115) | P1 | @nanonoir | MSG-03 [#112](https://github.com/nanonoir/Agendoxa/issues/112), MSG-04 [#113](https://github.com/nanonoir/Agendoxa/issues/113) y MSG-05 [#114](https://github.com/nanonoir/Agendoxa/issues/114). | IAM-02 [#81](https://github.com/nanonoir/Agendoxa/issues/81). |
| MSG-07 — Intervención humana y controles de IA | [#116](https://github.com/nanonoir/Agendoxa/issues/116) | P1 | @nanonoir | MSG-05 [#114](https://github.com/nanonoir/Agendoxa/issues/114) y MSG-06 [#115](https://github.com/nanonoir/Agendoxa/issues/115). | AGT-01 [#118](https://github.com/nanonoir/Agendoxa/issues/118). |
| NOT-01 — Avisos internos de operaciones automáticas (propuesta) | [#117](https://github.com/nanonoir/Agendoxa/issues/117) | P1 | @nanonoir | Resultados simulados de reservas. Sin gate de WAHA. pg-boss solo si la proyección recuperable lo necesita (§2.4, pendiente de voto; el issue de GitHub conserva su título y alcance anteriores). | Resultados confirmados de alta conversacional ([RES-05](https://github.com/nanonoir/Agendoxa/issues/95)), cancelación y reprogramación ([RES-04a](https://github.com/nanonoir/Agendoxa/issues/93)) sobre el núcleo RES-01, y consulta autorizada ([OPE-05](https://github.com/nanonoir/Agendoxa/issues/101)). El contrato y la proyección no dependen de MSG-03/05/07. |
| AGT-01 — Runtime LangGraph | [#118](https://github.com/nanonoir/Agendoxa/issues/118) | P0 | @nanonoir | ninguna; puede empezar ya. | — |
| AGT-02 — Herramientas y contexto autorizado | [#119](https://github.com/nanonoir/Agendoxa/issues/119) | P0 | @nanonoir | AGT-01 [#118](https://github.com/nanonoir/Agendoxa/issues/118); MSG-01 [#110](https://github.com/nanonoir/Agendoxa/issues/110) y MSG-02 [#111](https://github.com/nanonoir/Agendoxa/issues/111). | Facades reales de EPIC-10. |
| AGT-03a — Flujo conversacional: consultar y reservar | [#120](https://github.com/nanonoir/Agendoxa/issues/120) | P1 | @nanonoir | AGT-02 [#119](https://github.com/nanonoir/Agendoxa/issues/119). | RES-02 [#91](https://github.com/nanonoir/Agendoxa/issues/91), RES-05 [#95](https://github.com/nanonoir/Agendoxa/issues/95), CLI-01 [#96](https://github.com/nanonoir/Agendoxa/issues/96), MSG-05 [#114](https://github.com/nanonoir/Agendoxa/issues/114) y MSG-07 [#116](https://github.com/nanonoir/Agendoxa/issues/116). |
| AGT-03b — Flujo conversacional: cancelar y reprogramar | [#121](https://github.com/nanonoir/Agendoxa/issues/121) | P1 | @nanonoir | AGT-03a [#120](https://github.com/nanonoir/Agendoxa/issues/120). | RES-04a [#93](https://github.com/nanonoir/Agendoxa/issues/93). |
| AGT-04 — Costos, seguridad y evaluación del agente | [#122](https://github.com/nanonoir/Agendoxa/issues/122) | P1 | @nanonoir | AGT-01 [#118](https://github.com/nanonoir/Agendoxa/issues/118), AGT-02 [#119](https://github.com/nanonoir/Agendoxa/issues/119) y AGT-03a [#120](https://github.com/nanonoir/Agendoxa/issues/120). | — |
| MSG-10 — Adaptador YCloud (opcional) | [#123](https://github.com/nanonoir/Agendoxa/issues/123) | P1 | @nanonoir | MSG-02 [#111](https://github.com/nanonoir/Agendoxa/issues/111); ADR A de MSG-01 [#110](https://github.com/nanonoir/Agendoxa/issues/110). | — |
| MSG-08 — Meta Cloud API directa: adaptador, onboarding y Tech Provider | [#124](https://github.com/nanonoir/Agendoxa/issues/124) | P2 | @nanonoir | MSG-02 [#111](https://github.com/nanonoir/Agendoxa/issues/111). | — |
| MSG-09 — Embedded Signup y Coexistence | [#125](https://github.com/nanonoir/Agendoxa/issues/125) | P2 | @nanonoir | MSG-08 [#124](https://github.com/nanonoir/Agendoxa/issues/124) y aprobación o elegibilidad externa. | — |

### EPIC-14 — Infraestructura y piloto productivo | [#80](https://github.com/nanonoir/Agendoxa/issues/80) | @nanonoir

| Ticket | Issue | P | Responsable | Implementación | Integración |
|---|---|---|---|---|---|
| OPS-01 — Infraestructura, configuración y borde de red | [#126](https://github.com/nanonoir/Agendoxa/issues/126) | P0 | @nanonoir | ninguna; puede empezar ya. | MSG-03 [#112](https://github.com/nanonoir/Agendoxa/issues/112) para el stack final. |
| OPS-02 — CI/CD, staging y despliegue recuperable | [#127](https://github.com/nanonoir/Agendoxa/issues/127) | P0 | @nanonoir | OPS-01 [#126](https://github.com/nanonoir/Agendoxa/issues/126). | — |
| OPS-03 — Backups, monitoreo y seguridad operativa | [#128](https://github.com/nanonoir/Agendoxa/issues/128) | P1 | @nanonoir | OPS-01 [#126](https://github.com/nanonoir/Agendoxa/issues/126) y OPS-02 [#127](https://github.com/nanonoir/Agendoxa/issues/127). | MSG-05 [#114](https://github.com/nanonoir/Agendoxa/issues/114), JOB-01 [#86](https://github.com/nanonoir/Agendoxa/issues/86) y AGT-04 [#122](https://github.com/nanonoir/Agendoxa/issues/122) para métricas. |
| OPS-04 — E2E del incremento con WAHA | [#129](https://github.com/nanonoir/Agendoxa/issues/129) | P1 | @nanonoir | Capacidades P0/P1 integradas de todas las épicas; INF-01 [#74](https://github.com/nanonoir/Agendoxa/issues/74). | — |
| OPS-05 — Piloto real y cierre del incremento | [#130](https://github.com/nanonoir/Agendoxa/issues/130) | P1 | @nanonoir | OPS-03 [#128](https://github.com/nanonoir/Agendoxa/issues/128), OPS-04 [#129](https://github.com/nanonoir/Agendoxa/issues/129) y DAT-01 [#131](https://github.com/nanonoir/Agendoxa/issues/131); autorización del negocio y acceso legítimo. | — |
| DAT-01 — Procedimiento manual de eliminación de datos | [#131](https://github.com/nanonoir/Agendoxa/issues/131) | P1 | @nanonoir | AUD-01 [#87](https://github.com/nanonoir/Agendoxa/issues/87). | AGT-03a [#120](https://github.com/nanonoir/Agendoxa/issues/120) y CLI-01 [#96](https://github.com/nanonoir/Agendoxa/issues/96). |

## 5. Gates y dependencias que bloquean

Solo estos puntos bloquean implementación; todo lo demás bloquea únicamente la integración real.

| Gate | Bloquea | No bloquea |
|---|---|---|
| [#74](https://github.com/nanonoir/Agendoxa/issues/74) (INF-01) | Escrituras reales de #30, #31 y demás tickets que escriben | Prototipos, casos de uso con dobles, UI con mocks |
| Votación de los ADRs de [MSG-01](https://github.com/nanonoir/Agendoxa/issues/110) (nivel 3, gobernanza §6) | Migraciones y adaptadores de [MSG-04](https://github.com/nanonoir/Agendoxa/issues/113) y [MSG-05](https://github.com/nanonoir/Agendoxa/issues/114) | [AGT-01](https://github.com/nanonoir/Agendoxa/issues/118), [MSG-02](https://github.com/nanonoir/Agendoxa/issues/111), la prueba técnica de WAHA y los mocks |
| Votación del ADR de [JOB-01](https://github.com/nanonoir/Agendoxa/issues/86) | Uso real de pg-boss en [RES-05](https://github.com/nanonoir/Agendoxa/issues/95) y MSG-05. **Propuesta §2.4, pendiente de voto:** NOT-01 no queda detrás de este voto ni de WAHA, salvo que su proyección recuperable necesite pg-boss | Desarrollo con el doble de la cola, y NOT-01 con resultados simulados |
| Contrato de sesión de [IAM-03](https://github.com/nanonoir/Agendoxa/issues/82) (G-6) | Sesión real en [ACC-01](https://github.com/nanonoir/Agendoxa/issues/102) y en todas las pantallas privadas | Pantallas con mocks en `/crm/[tenantId]` |

La votación de MSG-01 conviene hacerla en las primeras 24–48 h, porque es el único gate de producto/arquitectura del camino de mensajería.

## 6. Orden de ejecución sugerido por integrante

| Integrante | Empieza ya | Después, en orden |
|---|---|---|
| Nahuel (@nanonoir) | MSG-01 (ADRs y votación), contrato de IAM-03, AGT-01, prueba técnica de GOWS (MSG-03) | IAM-02, IAM-01 (#30), JOB-01, PLT-01 → MSG-02/03/04/05, AGT-02 → IAM-04/05, AUD-01, OPS-01/02 → MSG-06/07, AGT-03a/b, AGT-04, DAT-01, OPS-03/04/05. En paralelo, NOT-01 con dobles según la propuesta §2.4. Sin traspasos acordados de antemano (G-1): IAM-02 y PLT-01 conservan su asignación actual; una reasignación se coordina y se registra en el issue correspondiente solo ante un bloqueo concreto. |
| Gonza (@gonzaloogv) | CAT-01 y #31 con dobles; CLI-01 | CAT-02/03 → RES-02 → RES-05 → RES-03 → RES-04a → RES-04b; integración real al cerrar #74 e IAM-02 |
| Agus (@AgustindelosReyes) | #74 (prioritario) y OPE-01 con mocks | OPE-02 → OPE-04 → OPE-03 → OPE-05 |
| Nuria (@Nuriaa05) | ACC-01 (con `rewrites`), CFG-01 y CFG-02 con mocks | CFG-03/04 → CFG-05 → CFG-06 → WEB-01 |

No se espera el cierre de otra épica. Cada capacidad termina integrada cuando su dependencia está disponible; no existe un ticket final de integración frontend.

## 7. Cómo trabajar con mocks y dobles

| Área | Punto de entrada | Cómo probar sin la dependencia real |
|---|---|---|
| Backend operativo y plataforma | `apps/api/src/modules/` y `apps/api/src/platform/` ([carriles backend §14](backend-module-reference.md#14-backend-work-lanes-bef-01)) | Dobles de contexto, permisos y runner: [`lane-independence.spec.ts`](../../apps/api/test/doubles/lane-independence.spec.ts). Persistencia real: [pruebas de integración](../../packages/database/README.md) con `pnpm db:test:up` |
| CRM operativo y administrativo | `apps/web/src/app/crm/[tenantId]/` y `settings/`, `/login`, `/select-business` ([mapa frontend §7.1](../design-docs/target-architecture.md#71-frontend-work-lanes-and-entry-points-fef-01)) | `pnpm --filter @agendoxa/web mock:api` y fixtures de `packages/shared/fixtures/`; cada dueño de API publica los fixtures de su capacidad (T-6) |
| Mensajería y agente | `modules/messaging/`, `modules/agent/` | Doble del puerto de mensajería ([MSG-02](https://github.com/nanonoir/Agendoxa/issues/111)), modelo simulado ([AGT-01](https://github.com/nanonoir/Agendoxa/issues/118)) y doble de la cola ([JOB-01](https://github.com/nanonoir/Agendoxa/issues/86)) |

**Coordinación:** los cambios en contratos compartidos, `platform/`, layout del CRM o migraciones se avisan según [Coordinación y conflictos](../../CONTRIBUTING.md#coordinación-y-conflictos). Avisar no es pedir permiso. Quien toma un ticket de otro integrante (G-1) lo reasigna y lo comenta en el issue antes de empezar.

## 8. Definición de terminado del incremento

- Cumplir specs UC, BR, invariantes y contratos vigentes; los cambios compartidos se coordinan según DOC-03. Actualizar docs, contratos, fixtures y migraciones cuando corresponda.
- **Backend:** pruebas unitarias y, para persistencia, seguridad o concurrencia, integración con PostgreSQL y E2E según riesgo. **Frontend:** comportamiento y navegador responsive, permisos, estados de carga, vacío y error; mocks verificables. **IA:** evaluaciones reproducibles, contexto y herramientas autorizadas, fallos, costos y modelo real cuando corresponda. Controles de [AGENTS.md](../../AGENTS.md#focused-validation) del workspace afectado.
- PR revisable con evidencia y riesgos, sin force-push ni cambios fuera de alcance. Un issue no se cierra solo por abrir el PR ni por terminar una UI simulada si requiere integración real.
- Si una regla requiere seña, el flujo no se permite sin ella; no se implementan estados artificiales ni se eliminan criterios previos. **Propuesta MSG-01, pendiente de voto (§2.4):** la acción manual confirma el éxito en pantalla; cada alta, cancelación o reprogramación automática exitosa genera un aviso interno de CRM ([NOT-01](https://github.com/nanonoir/Agendoxa/issues/117)), aunque se suprima la respuesta de WhatsApp. No se adelantan recordatorios ni avisos externos (G-4).
- Privacidad: minimización, acceso por tenant y permiso, logs sin secretos ni datos personales innecesarios, y pedidos de eliminación atendidos con el procedimiento de [DAT-01](https://github.com/nanonoir/Agendoxa/issues/131) (BR-DAT-05).

## 9. Cierre del incremento

El incremento cierra técnicamente con: CRM funcionando con datos reales; **WAHA** probado con un número autorizado; al menos un negocio real operando sin seña ([OPS-05](https://github.com/nanonoir/Agendoxa/issues/130)); monitoreo funcionando y restore verificado. No requiere YCloud, Meta, aprobación de Tech Provider, suscripción paga ni validación legal externa. MSG-08/09/10 conservan su trazabilidad en EPIC-13 sin fingirse completos. **Propuesta §2.4, pendiente de voto:** el piloto comercial además espera detección nativa confiable, solo con OnflowLabs y números autorizados. Un doble o esta documentación no certifican WAHA.

## 10. Seguimientos diferidos y riesgos

**Diferidos** (Backlog, sin prioridad, fuera del cierre):

- Diferido · Flujo automático de eliminación de datos (BR-DAT-01–09) [#132](https://github.com/nanonoir/Agendoxa/issues/132)
- Diferido · Alta de personal por invitación con enlace (TEN-Q6) [#133](https://github.com/nanonoir/Agendoxa/issues/133)
- Diferido · Criterios de #31 que dependen de pagos [#134](https://github.com/nanonoir/Agendoxa/issues/134)

**Riesgos abiertos:**

- WAHA es un proveedor no oficial: el riesgo de baneo se acepta, se informa al negocio del piloto y no se declara ausente. No hay cambio automático de proveedor. YCloud (P1) sigue siendo un adaptador posterior opcional (G-2), no un fallback del canal MVP.
- **Propuesta MSG-01, pendiente de voto:** sin detección confiable de la intervención nativa no hay piloto comercial. La toma desde el CRM no la reemplaza. La prueba real usa solo OnflowLabs y números autorizados.
- La votación de nivel 3 de MSG-01 condiciona migraciones y adaptadores de mensajería. La de JOB-01 condiciona el uso real de pg-boss en reservas y en el intake de mensajería. NOT-01 no hereda ese gate salvo que su proyección lo necesite (§2.4).
- AGT-03a/b están al final de la cadena de dependencias y concentran el riesgo de llegar al cierre.
- BR-DAT-05 acepta que la ventana de 30 días puede no cumplir el plazo de la Ley 25.326 art. 16; la validación legal externa queda recomendada, no obligatoria (G-3). La votación del equipo que ratifica ese cambio está pendiente.
- Varias migraciones en paralelo (T-5): cada autor coordina antes de generar la suya.
- DOC-03 (#20) sigue sin ratificación formal; la votación de MSG-01 deja constancia de su aplicación (T-1).

## 11. Trazabilidad de la preparación

Reconciliación del 6 de diciembre de 2026, con evidencia comentada en cada issue:

- **Cerrados** por estar cumplidos en `develop` (que no es la rama predeterminada, por lo que los merges no los cerraron): FEF-02 a FEF-05 (#47–#50, PRs #65–#68), INT-01 a INT-03 (#52–#54, PRs #69–#71), runner transaccional (#62, PR #63), REP-03 (#16, PR #37) y EPIC-07 (#45). INT-04 (#55) se cerró al integrarse el [PR #72](https://github.com/nanonoir/Agendoxa/pull/72), con la matriz en su [plan completado](../exec-plans/completed/int-04-four-lane-validation.md).
- **Abiertos:** INT-05 (#56) y EPIC-08 (#51) hasta integrar el PR #73; DOC-03 (#20) y EPIC-05 (#17) hasta la ratificación de la gobernanza; EPIC-04 (#13) hasta que el equipo confirme sus criterios propios (aprobación y `packages/ui`).
- **Reutilizados sin perder criterios:** #30 (IAM-01), #31 (RES-01, con criterios trasladados explícitamente a RES-04a, RES-04b, RES-05 y al diferido de pagos) y #74 (INF-01).
