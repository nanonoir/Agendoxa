# AGT-02 — Herramientas y contexto autorizado

**Estado:** **I1–I7 integrados con dobles** (#182–#185). F0 aprobado por Nahuel sobre `origin/develop` `97c0d0b`. I8 ya usa cuatro lecturas reales y está validado localmente; artefactos y la primera admisión de Mensajería están implementados en cortes locales. I9–I10 aún requieren integración real de los dueños. [#119](https://github.com/nanonoir/Agendoxa/issues/119) sigue abierto; no hay nuevos comandos de reserva habilitados para el agente.

## Objetivo

Entregar [AGT-02 (#119)](https://github.com/nanonoir/Agendoxa/issues/119): herramientas tipadas que llaman en proceso a los mismos casos de uso que el CRM. La autoridad proviene de la conexión validada, no del modelo. Terminado significa demostrar con las dependencias reales del alcance acordado que el agente no opera fuera de tenant, solicitante o recursos habilitados; no ejecuta comandos prohibidos; no revela etiquetas internas; y no duplica una mutación admisible ante replay o un resultado incierto. Los dobles habilitan ejecución y revisión temprana de I1–I7, no el cierre de #119.

## Contexto y alcance

- Referencias: [roadmap, §§4–8](../../references/roadmap.md), [CON-01 §§5–6 y 8.2](../../design-docs/modules.md), [CON-02 §§3 y 10, API-DM-15/23/27](../../design-docs/api-contracts.md), [CON-03 §§2–3, 5–6](../../design-docs/integration-contracts.md), [DOC-03](../../design-docs/governance.md) y [UC-03 BR-AGT/BR-HND, BR-IAM-07 e INV-MSG](../../product-specs/uc-03/). Las propuestas de esos documentos no quedan ratificadas por este plan.
- **Base histórica de I1–I7 (`e83b248`, tras PR #181; no usar esta lista para decidir bloqueos actuales):**
  - **Dependencias mergeadas (tener PR mergeado no declara satisfecha la dependencia real):**
    - **AGT-01 (#118):** cerrado e integrado (PRs #148–#156; [plan completado](../completed/agt-01-langgraph-runtime.md)); base del runtime `GraphConversationRuntime` / `DurableConversationRuntime` evolucionada a `ConversationState` v2 en PR 2.
    - **INF-01 (#74):** cerrado e integrado (PRs #136–#138: mapeo HTTP, `TRANSACTION_RUNNER`, `module-graph.spec.ts`, `ADR-0004`).
    - **JOB-01 (#86):** PRs #157–#163 mergeados (`ADR-0005` `Accepted`); sigue pendiente su validación final sobre `develop` ([plan activo](job-01-durable-jobs-pg-boss.md)). No bloquea I1–I8.
    - **MSG-01 (#110):** PR #135 mergeado y [PR #181](https://github.com/nanonoir/Agendoxa/pull/181) (`e83b248`) registró `Accepted` para [ADR-0002](../../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md), [ADR-0003](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md) y [DOC-03](../../design-docs/governance.md); el cierre formal del ticket corre en paralelo por otro carril y no sustituye las dependencias técnicas de mensajería.
    - **MSG-02 (#111):** PR #147 mergeado (solo puerto neutral de transporte y dobles).
    - **CAT-01 (#88, PR #165) y CLI-01 (#96, PR #166):** integrados solo parcialmente respecto de sus criterios de aceptación (servicio/índices administrativos de catálogo sin cableado final ni contrato interno en `catalog/contracts/`; esquemas compartidos, fixtures y doble `CustomerIdentityDouble` de clientes sin módulo ni persistencia de restricciones).
  - **Dependencias implementadas únicamente con dobles:** transporte neutral de `MSG-02` (sin `MessagingModule`) y `CustomerIdentityDouble` de `CLI-01` (sin DB ni restricciones). Las unidades de AGT-02 usan dobles bajo `apps/api/test/doubles/`, fuera del build.
  - **Dependencias pendientes de persistencia o integración real:** `MSG-04/05/07` (#113/114/116: conexión/alcance real, control de conversación/handoff y fachada de `escalateToHuman`), `IAM-05` (#84), contratos internos/cableado de `CAT-01..03` (#88–90), persistencia real y restricciones de `CLI-01` (#96), `RES-01` (#31, PR #164 abierto sin mergear), `RES-02/03/04a/05` (#91–95), `workflows/` con persistencia transaccional de `operationId` (`API-Q-06`) y vínculo real de `confirmationId`/`lateAcceptanceId`, serialización real admisión vs. toma humana (`INT-Q-03`) y cierre de validación de `JOB-01`.
  - **Dependencias pendientes de ratificación documental:** reconciliación documental formal de `MSG-02` (#147) con `MSG-01` tras PR #181; propuestas `CON-01/02/03` y `UC-03` (en revisión); `ADR-0001` y `ADR-0004` (`Proposed`); voto de equipo `G-3` sobre `BR-DAT-05`/`P-32`; y cierre escrito de `INT-Q-03`, `API-Q-06` y propietario de confirmación real antes de I9–I10.

**Incluye:** ejecutor interno centralizado, puerto de resolución de autoridad inyectado, lista explícita de herramientas, validación estricta de argumentos, proyección para cliente y rechazo tipado, conexión acotada con AGT-01 mediante dobles (I3), dobles y pruebas (I1–I7), y verificación posterior con fachadas reales (I8–I11).

| Corte | Herramientas candidatas y límites |
|---|---|
| Lecturas primero | `getBusinessInformation`, `listServices`, `findFreeSlots`, `listOwnBookings`. Solo perfil público, servicios y opciones del alcance actual, y reservas gestionables por ese solicitante desde esa conexión. `ANY` no amplía el alcance. |
| Mutaciones con dobles | `prepareCustomerAction` para las acciones admitidas (`CONFIRM_HOLD`, `CANCEL`, `RESCHEDULE`), `createHold`, `confirmHoldWithoutDeposit`, `cancelOwnBooking`, `rescheduleOwnBooking`. Preparar una confirmación no reserva ni cambia estado de negocio. `escalateToHuman` sujeto a D6 y fachada de Mensajería (`MSG-07`). |

**Excluye:** activar tráfico productivo, nuevos endpoints o exportaciones de herramientas a `@agendoxa/shared`, SQL directo desde `agent`, Redis/caché de permisos/buses de invalidación e infraestructura adicional. D1–D3 requieren persistencia y migraciones coordinadas en los módulos dueños; no crear almacenamiento de negocio en checkpoints. No activar lista de espera, invitaciones, pagos/comprobantes, preferencias ni borrado automático por figurar en CON-03. Verificación de transferencias, caja, no-show, excepciones administrativas, configuración y permisos nunca son herramientas del cliente. El turno que necesita seña no se confirma por la vía sin seña. NOT-01 consume el resultado confirmado, no el HOLD ni el texto del agente.

## Decisiones aprobadas y contrato de contexto (DOC-03)

### Decisiones arquitectónicas aprobadas (no reabrir salvo incompatibilidad demostrable)

1. **D1A — Lecturas primero; mutaciones con dobles.** Validar valor y aislamiento sin exigir a EPIC-10 cambiar su orden de entrega. Cada conexión posterior a fachadas reales conserva su propio gate; AGT-03a/b mantiene la orquestación conversacional.
2. **D2A — Ejecutor centralizado con contexto confiable y revalidación de permisos.** El modelo entrega solo nombre y selección de negocio; el ejecutor valida con allowlist, rechaza campos extra/identidad/roles/precios y separa contexto confiable de argumentos del modelo. Los casos de uso/workflows del dominio revalidan tenant, solicitante, alcance (incluidos origen y destino al reprogramar) y estado vigente. Proyección por allowlist para modelo y borradores; mapeo `code`/`reason` según CON-02/03 (`not_found`, `conflict`, `rule_violation: requester_not_eligible`, etc.) sin exponer etiquetas internas ni confundir fallo técnico con rechazo de negocio.
3. **D3A — Identificador estable de operación y recuperación por el dominio.** El backend asigna y conserva `operationId` al admitir una intención; replay/restart no lo cambia y un call ID del modelo no lo sustituye. Mismo `operationId` con otra huella falla sin ejecutar; resultado incierto se consulta antes de reintentar. El dueño transaccional persiste efecto y resultado juntos; sin evidencia o con retención vencida se concilia, sin repetir a ciegas. No inferir commit por checkpoint. Coordinado con Mensajería y Reservas; garantías transaccionales y recuperación real corresponden a I9–I10.

### Contrato de contexto aprobado para los carriles B y C (`C1A–C4A`)

- **Clasificación y registro según [DOC-03](../../design-docs/governance.md) (aceptada en #181):** decisión **Nivel 2 (Compartido)** entre el carril B (`messaging`) y el carril C (`agent`). No altera invariantes globales (Nivel 3) ni decisiones aceptadas (`ADR-0002`, `ADR-0003`, `ADR-0005`), por lo que no abre un ADR nuevo. Consta aquí como **acuerdo aprobado por el responsable de los carriles B y C (`@nanonoir`)**; **no** constituye aprobación colectiva del equipo ni ratifica propuestas pendientes (`CON-01/02/03`, `UC-03`, `ADR-0001`, `ADR-0004`). Al publicar PRs se informa en #119 y en la sección *Impacto compartido* de la plantilla de PR conforme a DOC-03 §4.
- **C1A:** Mensajería construye `CustomerContext` desde la conexión y la identidad verificadas (conservando los 6 campos exactos de CON-03 §2 ya implementados en `apps/api/src/modules/agent/contracts/conversation-runtime.ts`, sin modificar `ConversationBatch`).
- **C2A:** Resolver la autoridad y el alcance de recursos vigente en cada invocación de herramienta.
- **C3A:** Revalidar y rechazar nuevas operaciones no autorizadas mediante una implementación simple y cerrada por defecto. Sin Redis, caché de permisos, eventos de invalidación ni infraestructura adicional.
- **C4A:** Reutilizar la frontera pública interna ya integrada de `agent` (`conversation-runtime.ts` / `index.ts`) con un puerto de resolución de autoridad inyectado, preservando el DAG acíclico de CON-01 (`MOD-DM-07` y `module-graph.spec.ts`, sin callbacks de `agent` en `messaging` ni `forwardRef`).
- **Preservación de dominio y recuperación:** las responsabilidades del dominio, CON-03 y la recuperación de comandos previamente admitidos se mantienen intactas (una toma humana bloquea nuevas admisiones pero permite terminar o recuperar un `operationId` ya admitido; la suspensión por ambigüedad sola es control de comunicación y no equivale a toma humana). Las garantías transaccionales de admisión y recuperación real corresponden a I9–I10.

**Confirmación y persistencia:** solo el backend vincula la respuesta real del cliente a solicitante, intención, condiciones vigentes y caducidad. Una modificación material exige confirmación vigente; la aceptación de una consecuencia tardía no es excepción de personal. No persistir autoridad/alcance resueltos en checkpoints ni almacenar resultados crudos.

### Decisiones aprobadas de diseño y alcance (`D4A–D6A`)

- **D4A — Evolución del grafo AGT-01 y checkpoints en I3 (aprobada):** sustituir `demo_sum` en `GraphConversationRuntime` por `CustomerToolExecutor` inyectado (cerrado por defecto en `AgentModule` hasta I8), pasar `ConversationState` a `version: 2` con resultado proyectado mínimo y salida segura/rechazo explícito para checkpoints `version: 1` previos sin generar comandos nuevos, manteniendo 1 invocación acotada por recorrido (el bucle multi-herramienta ≤8 queda en AGT-03a/b).
- **D5A — Ubicación de puertos salientes de herramientas/autoridad en I1–I7 (aprobada):** definir puertos salientes estrechos propios dentro de `apps/api/src/modules/agent/` (autoridad + lecturas + mutaciones/recuperación, alineados a CON-03 §6), implementados por dobles en `apps/api/test/doubles/` (reutilizando `CustomerIdentityDouble` donde aporte), sin crear contratos en `modules/messaging/`, `modules/bookings/`, `modules/customers/` ni `workflows/`. En I8–I10, adaptadores finos en la composición de `agent` los conectan a las fachadas reales. Fallo técnico del puerto de autoridad cierra (`external_dependency`/`unavailable`) y la suspensión por ambigüedad sola no bloquea admisión.
- **D6A — Alcance de `escalateToHuman` (I11) respecto de #119 (aprobada):** mantener `escalateToHuman` fuera de I1–I7 (bloqueado en allowlist; el runtime cubre salida segura `handed_off` sin simular toma humana real) y resolver I11 solo tras acordar la fachada de `MSG-07` (#116).

## Dependencias y coordinaciones pendientes

| Base integrada en `1a1906f` | Brecha real y responsables |
|---|---|
| IAM-02/03/04/05 y operación local: #193, #196–198, #229, #230–238. Perfil del negocio y composición pública real. | Tenants/IAM-05: reusar proyección autorizada de perfil y zona mediante fachada, no sesión de personal, endpoint público ni datos internos indiscriminados. |
| MSG-02 reconciliado; MSG-03–07 código #214–225 y puente de sesión #229. `MessagingAgentWorkflowModule` conecta `MessagingAuthorityAdapter` con `HandoffControlsService`, pero construye el ejecutor con `ports: {}`; el control durable usa `() => true`. `MessagingArtifactStore` usa `Map` y fallbacks; texto/IDs del batch no garantizan recuperación previa al cierre del batch. | Mensajería/Agente: contratos internos de historial, artefactos, controles por frontera e I11. Reusar la escalada existente y distinguir autorización de lectura, admisión nueva, recuperación y despacho. Revisar la denegación de autoridad actual durante takeover contra la semántica de lectura I1: no lanzar nuevos runs, pero no confundir lectura autorizada de un run efectivo con una nueva mutación. |
| CAT-01/02/03: catálogo, ventanas y política efectiva integrados (#165, #199, #202, #203, #205). RES-02 disponibilidad/selección (#228/#240) y RES-03 reservas propias (#213/#226). | I8: conectar por fachadas y verificar scope `ANY`, zona, identidad y proyección; no usar agenda de personal. Reservas/Clientes: acordar perfil agregado de #120; las lecturas existentes no acreditan por sí solas todas sus estadísticas. |
| CLI-01 #166 publicó contratos y un doble; Mensajería resuelve identidad persistida, no sustituye al dueño de Clientes ni certifica restricciones. | Gonza: identidad/restricciones de CLI-01 y garantías de revalidación; para el perfil distinguir solicitante, asistente y fechas verificables. |
| RES-01 #164 y creación CRM #209/#247; RES-05 #239 contrato; RES-04a #241 contrato y #242 cancelación con frontera conversacional provisional, sin workflow de reprogramación; RES-04b #243 contrato de outcomes. NOT-01 #208 integra proyector con store en memoria, no consumo durable ni cableado por defecto; INF-01 y núcleo JOB-01/PLT-01 disponibles. | Gonza + Plataforma: comandos conversacionales RES-05 y RES-04a, recuperación y resultado comercial transaccional; el replay HTTP de PLT-01 no satisface `operationId`. Con NOT-01/OPE-05 acordar persistencia y proyección recuperable desde I9/I10, sin revertir el negocio por falla del aviso; no asumir otro worker. Con JOB-01 probar workers en la composición afectada, no exigir cierre administrativo. |

Entradas verificadas: [composición Messaging-Agent](../../../apps/api/src/workflows/messaging/messaging-agent-workflow.module.ts), [orquestador/artefactos](../../../apps/api/src/workflows/messaging/conversation-orchestration.service.ts), [plan MSG-03–07](msg-03-to-07-messaging-lane.md), [RES-05](res-05-conversational-hold.md), [RES-04a](res-04a-cancel-reschedule.md) y [CLI-01](cli-01-customers-identity-restrictions.md). Para I8 revisar `AVAILABILITY_READER`, `OWN_BOOKINGS_READER`, `PUBLIC_TENANT_PROFILE_READER`, `TENANT_TIMEZONE_READER`, servicios activos y `SERVICE_RESOURCE_COMPATIBILITY`. La lista de servicios sin filtrar no es una fachada autorizada: intersectar compatibles con alcance y activar solo tras probar el filtro.

### D1–D3: acuerdos Q3/Q4 y protocolo de implementación

- **Q3/Q4 de RES-05, [#249](https://github.com/nanonoir/Agendoxa/pull/249):** ya entraron adquisición de HOLD y `booking_operation_results` (`0015`) con claim, cursor, evento, resultado y job en la misma transacción. No rehacerlos. Solo adquisición consume el almacén en este corte; sigue fuera de composición hasta el lifecycle de expiry. #246 agrega reprogramación atómica y #245, outcomes; ninguno autentica respuestas de WhatsApp. La [decisión RES-05](res-05-conversational-hold.md) es fuente del acuerdo de persistencia.
- **Fachada `admitInScope`:** Mensajería, no Reservas ni el modelo, admite en el scope transaccional del workflow. Orden: guard del tenant → control de conversación y admisión/prueba de Mensajería → clave de resultado de Reservas → locks de negocio en el orden de su dueño (booking antes del claim al confirmar/vencer). El takeover comparte el lock de conversación. Mantener la verificación/recovery de una admisión previa separada de admitir otra: no resetear identidad, volver a consumir prueba ni exigir control AI para terminar lo ya admitido. No abrir una transacción anidada ni invertir el orden al despachar, recuperar o expirar. Probar los dos órdenes y que se conservan los efectos ya confirmados.
- **Resultados y migraciones:** usar el store de Bookings, nunca el ledger HTTP de PLT-01. La compactación Q4 conserva clave/`EXPIRED` y elimina fingerprint, payload y timestamp; el vencimiento devuelve conciliación, no ejecución. Preservar la recuperación de avisos antes de compactar. Esta decisión acotada no habilita purga de conversaciones ni cambia DAT-01. Partir del journal/snapshot `0015` o el último integrado al ejecutar cada corte; coordinar numeración y dueños bajo BEF-03, regenerar contra el journal vigente si hay cruce, validar upgrade y base nueva, nunca editar una migración integrada.
- **NOT-01:** [CON-03 §4.4](../../design-docs/integration-contracts.md#44-internal-crm-operation-notices): proyectar desde el resultado durable confirmado con deduplicación tenant/operación. Suprimir o perder el reply no suprime el aviso. Recuperar un aviso pendiente desde el resultado o su intención durable sin otro job pg-boss inicialmente. La adquisición de HOLD y los comandos CRM no producen este aviso.

- **INT-Q-03 (Mensajería + Reservas + Agente):** el agente interpreta, Mensajería acredita y admite, Reservas revalida y ejecuta. Mensajería debe vincular mensaje persistido, solicitante/tenant/conexión/conversación, desafío efectivamente mostrado, términos vigentes y vencimiento; no aceptar IDs del modelo como prueba. Cerrar forma y vida de `confirmationId`/`lateAcceptanceId`, tratamiento de respuestas ambiguas/repetidas y de cambio de términos. Persistir admisión e identidad bajo la misma serialización que cambia el control humano (propuesta: guard de tenant y bloqueo de conversación ya existentes, antes de tocar Reservas); sin mantener locks durante inferencia o red. Punto de orden observable: takeover anterior a admisión bloquea; admisión anterior continúa o se recupera. Ambigüedad sola no es takeover, y la revisión de despacho se mantiene separada.
- **API-Q-06 (Reservas + Plataforma + Mensajería):** distinguir registro de admisión durable de resultado del dueño. Efecto y resultado por `operationId` en **la misma transacción de Reservas**; mismo ID/huella recupera, huella distinta rechaza, incertidumbre concilia antes de repetir. Aplicar Q4 con **30 días configurables para el resultado completo**, sin convertir el plazo en un TTL de historial ni reutilizar IDs. No conservar PII para impedir que un cliente borrado empiece de nuevo (BR-DAT-07).
- **Artefactos e I11 (Mensajería):** usar PG independiente del saver; clave estable propuesta tenant/conversación/lote/tipo y versión o revisión aplicable. Mismo intento devuelve contenido exacto sin sobrescribir; discrepancia se concilia/rechaza. No guardar éxito en el checkpoint antes de confirmar escritura del artefacto. Escritura o recuperación faltante deriva a estado seguro, no texto genérico ni escalada fingida. Persistir resumen y toma/solicitud idempotente por comando público; un `handed_off` del runtime solo no acredita control humano. Revisión de despacho, supresión definitiva y conciliación de envíos inciertos siguen en Mensajería.

DOC-03 nivel 2 para fachadas, migraciones y protocolo acotado; coordinar con los afectados y actualizar CON-03 (`INT-Q-03`/artefactos) y CON-02 (`API-Q-06`) junto con los cortes reales. Si cambia una invariante o política transversal, nivel 3 y registro del equipo, no una ratificación implícita. No esperar votaciones no pertinentes para avanzar con dobles o lecturas.

## Ejecución por unidades revisables

Concentrar contratos locales, puerto de autoridad y ejecutor en un subdirectorio propio bajo `apps/api/src/modules/agent/` (reutilizando `conversation-runtime.ts` según C4A) y dobles fuera del build productivo (`apps/api/test/doubles/`). Desde I3, reutilizar `ScriptedModel` y sondas de AGT-01; el doble de MSG-02 solo prueba transporte. Componer por inyección explícita, sin callbacks de `agent` en `messaging` ni `forwardRef`. Cada unidad incluye pruebas y documentación afectadas, compila y queda cerrada por defecto sin activar tráfico real.

| Unidad | Entrega | Estado | Entrega y evidencia de aceptación | Dependencias |
|---|---|---|---|---|
| **I1 — Ejecutor, puerto de autoridad y lecturas de perfil/catálogo** | PR 1 | **Implementado (dobles)** | Contratos locales sobre `CustomerContext` existente (C4A), puerto de autoridad por invocación sin caché (C2A/C3A), allowlist y despacho; `getBusinessInformation`, `listServices` y dobles. Probar contexto ausente/inválido, autoridad rechazada o fallo técnico cerrado, nombre desconocido, operaciones de personal y diferidas, argumentos extra (tenant, requester, roles, precio), cero llamadas a fachadas ante rechazo de entrada y proyección sin campos internos. | D5A aprobada. |
| **I2 — Disponibilidad y reservas propias** | PR 2 | **Implementado (dobles)** | `findFreeSlots` y `listOwnBookings` con dobles; validar tenant, solicitante, alcance y revisión vigente. | I1. |
| **I3 — Conexión acotada con AGT-01** | PR 2 | **Implementado** | Runtime v2 cerrado por defecto; validar proyección, rechazo de v1 en memoria y PG18, recuperación v2 y grafo de módulos. | I2 y D4A. |
| **I4 — Preparación y HOLD simulados** | PR 3 | **Implementado (dobles)** | Preparación sin ocupación y HOLD sin confirmación; validar alcance, restricciones y admisión con takeover o ambigüedad. | PR 2. Sin persistencia en `agent`. |
| **I5 — Confirmación y replay simulados** | PR 3 | **Implementado (dobles)** | Validar vigencia, condiciones y seña; probar replay, conflicto de huella, conciliación y recuperación durante takeover (D3A). | I4. |
| **I6 — Cancelación simulada** | PR 4 | **Implementado (dobles)** | Confirmación fresca, alcance, aceptación tardía, replay y `PERSONNEL_REQUIRED` ante seña positiva, sin afirmar un pago. Sin `operationRecovery` no llama a la fachada. | PR 3. |
| **I7 — Reprogramación simulada** | PR 4 | **Implementado (dobles)** | Alcance de ambos extremos, huella de destino de I4, aceptación tardía, límite y preservación de la reserva ante rechazo. Sin `operationRecovery` no llama a la fachada. | I6. |
| **I8 — Lecturas reales por fachada** | F1 `feat/119-authorized-live-reads` | **Validado localmente** | Cuatro lecturas en el workflow superior; PostgreSQL cubre perfil/catálogo, disponibilidad, reservas propias, filtrado/`ANY`, sin etiquetas internas, acceso de personal ni cambios de estado. | Perfil ampliado de #120 es un contrato distinto y no queda acreditado por I8. |
| **I11 — Artefactos y derivación/control** | F2 `feat/119-durable-messaging-artifacts` → `feat/119-runtime-control-handoff` → `feat/120-messaging-context-runtime` | **Implementación local parcial** | Artefactos PostgreSQL, control real, reclamo por intento, supresión y retiro seguro del checkpoint. Pruebas focalizadas del resolver y del runtime por separado; falta reproducir toda la caída y el siguiente lote en una misma corrida con saver PostgreSQL. | MSG-05/07 y contrato B/C; no declara resuelta la admisión comercial I9/I10 ni acredita el piloto. |
| **I9 — Preparación, HOLD y confirmación** | F5 `feat/119-conversational-admission` → `feat/119-conversational-hold-integration` | **Bloqueado para integración real** | Preparar prueba/admisión en Mensajería con dobles antes de RES si el protocolo acordado lo permite. En PG probar ambas carreras, pérdida post-commit, expiración/conflicto de huella, recuperación sin segundo efecto/aviso, HOLD no confirmado y seña no eludida. | D1/D2 con MSG + RES-05 + CLI-01 + Plataforma; reutilizar NOT-01 y #120. |
| **I10 — Cancelación y reprogramación** | F5 `feat/119-conversational-change-integration` | **Bloqueado para integración real** | Aceptación tardía, alcance en ambos extremos, preservación de reserva y conciliación. | I9 protocolo compartido, fachada/workflow real RES-04a y [#121](agt-03b-conversational-booking-changes.md). |

**Presupuesto y agrupación de entregas.** Máximo **2.000 líneas manuales añadidas + eliminadas** por PR, incluidos tests, fixtures, configuración y documentación (medir con `git diff --numstat <base-real>...HEAD`; lockfile y generados aparte). **Excepción autorizada (`size-exception`):** el usuario autorizó explícitamente `size-exception` para todas las ramas actuales del carril C (incluyendo `feat/119-confirmation-evidence` con 3.049 líneas, `feat/122-model-adapters` con 2.741 líneas y `feat/120-bounded-booking-graph` con 2.210 líneas); preservar las entregas existentes sin dividirlas ni reconstruirlas por tamaño. Ramas independientes desde `develop` actualizado cuando no comparten antecedente; encadenar solo cortes dependientes contra su predecesor. Cuando un corte necesita dos antecedentes, partir de una base que ya contenga ambos y comprobar que su diff no los vuelve a entregar. Cada unidad debe compilar y dejar las rutas no verificadas cerradas. Solo ramas y commits locales en esta etapa, sin publicación. La cadena ya integrada de I1–I7 fue:

- **PR 1 (`feat/119-agent-tools-core` → `develop`):** ExecPlan + **I1** (ejecutor centralizado, puerto de autoridad C2A–C4A, lecturas de perfil/catálogo y dobles).
- **PR 2 (`feat/119-agent-tools-reads-and-runtime` → `feat/119-agent-tools-core`):** **I2 + I3** (`findFreeSlots`, `listOwnBookings`, alineación con `CustomerIdentityDouble`, integración acotada con AGT-01 `ConversationState` v2 y validación PostgreSQL 18 incluyendo rechazo seguro de checkpoints v1). Base autosuficiente para I8 e I11.
- **PR 3 (`feat/119-agent-tools-hold-confirm-doubles` → `feat/119-agent-tools-reads-and-runtime`):** **I4 + I5** (`prepareCustomerAction`, `createHold`, `confirmHoldWithoutDeposit`, protocolo D3A de `operationId`/huella/reconciliación y dobles). Gate de I9.
- **PR 4 (`feat/119-agent-tools-cancel-reschedule-doubles` → `feat/119-agent-tools-hold-confirm-doubles`):** **I6 + I7** (`cancelOwnBooking`, `rescheduleOwnBooking`, dobles y consolidación de evidencia de validación del ExecPlan). Gate de I10.

No usar ramas publicadas de #118 como base ni abrir PR separado para `docs/119-agent-tools-execplan` (contenido incluido en PR 1). Para unidades que unen dos caminos reales (I9, I10), partir de una base integrada que ya contenga ambos antecedentes.

## Validación

- **Unidades con dobles (I1–I7):** pruebas focalizadas con `pnpm --filter @agendoxa/api test <archivo-o-filtro>` para la unidad y la regresión afectada del runtime. Cubrir fallos cerrados sin modelo/WAHA/cola reales. Incluir `src/module-graph.spec.ts` al cambiar composición o imports de módulos.
- **Unidades reales (I8–I11):** seguir [la guía de validación del repo](../../../AGENTS.md#focused-validation). PostgreSQL de prueba con base hija descartable y `DATABASE_URL_TEST`; `pnpm db:test:up` y `pnpm --filter @agendoxa/api test:integration <archivo-o-filtro>`. Forzar carreras con barreras controladas y verificar persistencia; no inferir éxito del texto del modelo ni usar datos personales reales.
- **Controles por cambio:** lint y typecheck de API; build si cambia composición o emisión (con `shared` y `database` preparados). Verificar formato de archivos afectados, `git diff --check` y conteo de líneas contra la base real. Revisión independiente de la frontera y de la aceptación real; sin suite completa en ramas de tarea.
- **Evidencia para cierre:** con fachadas reales, una herramienta prohibida o ID ajeno no producen efectos; la persistencia demuestra aislamiento por tenant, solicitante y alcance, sin etiquetas internas hacia el modelo o borrador; y se registra la recuperación real de I9–I10. Mientras falte integración o garantía compartida, registrar lo no verificado y conservar #119 abierto.

## Correcciones posteriores a la revisión de #182–#185

Corregir primero I1 (lecturas durante takeover); propagar por merge al corte I2–I3 (versión de checkpoint independiente del retiro), luego a I4–I5 (recuperación obligatoria, condiciones del HOLD y huella de destino), y finalmente a I6–I7 (reusar la huella, tratamiento financiero conservador y aceptación tardía). Validar cada corte y la pila acumulada antes de publicar, sin reescribir historia ni habilitar la composición por defecto.

## Progreso

- [x] Exploración inicial de #119, roadmap y contratos; redacción inicial del ExecPlan (`7a6afd3`).
- [x] D1A–D3A y contrato de contexto B/C (`C1A–C4A`) aprobados por el responsable de los carriles B y C.
- [x] Reconciliación del ExecPlan con `origin/develop` (`e83b248`: PR #181 ratificó `DOC-03`, `ADR-0002` y `ADR-0003`; clasificación explícita de dependencias mergeadas, con dobles, pendientes de persistencia/integración y pendientes de ratificación documental).
- [x] Aprobación final del ExecPlan reconciliado, decisiones D4A/D5A/D6A y política de entregas (≤2.000 líneas manuales por PR).
- [x] #182 (I1): corregir y validar lecturas autorizadas durante takeover.
- [x] #183 (I2–I3): lecturas restantes y runtime v2; compuertas de versión independientes del retiro.
- [x] #184 (I4–I5): recuperación obligatoria para mutar, condiciones de HOLD y huella completa al preparar el destino.
- [x] #185 (I6–I7): cancelación, reprogramación, validación acumulada y revisión independiente sin bloqueantes.
- [x] F0: sincronizar con `origin/develop` `1a1906f`, revisar código/contratos/issues y reconciliar D1–D7. Planes: [#120](agt-03a-conversational-booking.md), [#121](agt-03b-conversational-booking-changes.md) y [#122](agt-04-agent-qualification.md).
- [x] Aprobación de los cuatro planes por Nahuel y reconciliación de Q3/Q4 sobre `97c0d0b`.
- [x] I8: las cuatro lecturas cableadas (`b577564`); 6/6 casos PostgreSQL focalizados. El filtro de catálogo usa una consulta en el módulo dueño. Revisión independiente aprobada.
- [x] D3: store de artefactos y wiring (`997dbd5`, migración `0016`); sin fallback de recuperación. No equivale a haber conectado el control de cada paso del runtime.
- [x] Recuperación protegida por claim durable y revisión original (`37258d1`, `0d86ecb`, migración `0021`), incluyendo caída después de preparar un artefacto con el lote ya reclamado. Una escalada obsoleta no pisa la toma humana.
- [x] Base I9/Q3: fachada `admitInScope` de Mensajería para `createHold` (`06b3cfd`, migración `0019`), con lock efectivo comprobado en ambos órdenes; no se conecta al comando comercial. Confirmación/cambios quedan cerrados sin prueba persistida.
- [x] Atribución estricta de respuesta citada (`99856de`): 49 casos offline y revisión independiente. El resultado no acredita afirmación ni consumo; falta persistir el desafío e integrar conectores, interpretación y transacción comercial.
- [x] Base NOT-01 (`7d16989`, migración `0017`): store idempotente y proyector validado en PostgreSQL con resultados fixture. Ningún job nuevo. Pendiente recuperación desde el resultado comercial real y consumo autorizado final.
- [x] Validar actualización PostgreSQL local desde el journal integrado hasta `0021`: 16 → 22 migraciones, reejecución sin nuevas entradas y tenant ficticio preservado. No se tocó una base de desarrollo.
- [x] Persistencia y consumo atómico de evidencia de confirmación y aceptación tardía en Mensajería (`636992e`, `fd03743`, migración `0023`); 16/16 pruebas PostgreSQL 18 incluyendo backfill desde `0022`. Conector `OperationNoticeConnector` (`2b4a258`) y composición de diálogo (`85d7937`, `93c2d1f`).
- [ ] I9/I10: conectar las fachadas comerciales reales pendientes de Reservas (`confirmHoldWithoutDeposit`, `prepareCustomerAction`, origen de avisos pendientes) y restricciones reales de Clientes (`CLI-01`). En el harness de evaluación se usaron dobles explícitos solo para esas piezas pendientes; no acreditan la integración comercial. I11: completar la prueba integrada de recuperación y siguiente lote con saver PostgreSQL.
- [ ] Reconciliar documentación y registrar resultado antes de archivar el plan en `completed/`.

**#182 — evidencia:** `test/agent-tools-reads.spec.ts`, RED por denegación de lectura durante takeover y GREEN 40/40; typecheck y lint del API en verde. PostgreSQL y runtime v2 corresponden a cortes posteriores.

**#183 — evidencia:** RED en grafo directo en memoria (admitía un lote nuevo) y durable PG18 (trataba v1 retirado como superseded). GREEN: 103 pruebas focalizadas, incluido el grafo de módulos; 11 de integración PG18.7, incluido provisionamiento; typecheck, lint, Prettier de archivos tocados y `git diff --check` en verde.

**#184 — evidencia:** RED: sin recuperación `createHold` escribió. Los cuatro casos materiales del HOLD pasaban sin cambios productivos y detectaron alteraciones temporales de la comparación y la compuerta de seña. GREEN: 114 pruebas focalizadas, typecheck, lint, formato focalizado y `git diff --check`.

**#185 — evidencia:** RED observado para el incremento de seña no representable y la proyección de cancelación con seña. Las regresiones detectaron alteraciones temporales de la huella de duración/seña y de la proyección o validación tardía, ya retiradas. GREEN acumulado: 127 pruebas focalizadas en 7 suites, incluido `src/module-graph.spec.ts`; 11 de integración PG18.7 en 2 suites (runtime 10, provisionamiento 1); typecheck, lint, Prettier focalizado, `git diff --check` y builds de `shared`, `database` y API; `dist` sin dobles, specs ni fixtures.

La revisión independiente técnica no encontró bloqueantes y verificó 113 pruebas focalizadas en memoria (4 suites). No sustituye la revisión en GitHub de las nuevas cabezas ni la integración real.

## Resultado final de implementación

Pendiente para el cierre global de AGT-02 y #119. La evidencia posterior está en [Handoff local](#handoff-local--11-de-diciembre-de-2026); esta sección conserva el **registro histórico de I1–I7 con dobles** (#182–#185).

### Implementado (I1–I7, dobles)

- Ejecutor centralizado, puerto de autoridad por invocación, allowlist y lecturas (`getBusinessInformation`, `listServices`, `findFreeSlots`, `listOwnBookings`) con aislamiento y proyección sin campos internos.
- Runtime `ConversationState` v2 acotado a AGT-01, rechazo seguro de checkpoints v1 (memoria y PG18) y grafo de módulos sin violar C4A.
- Mutaciones simuladas: `prepareCustomerAction`, `createHold`, `confirmHoldWithoutDeposit` (recuperación obligatoria, condiciones de HOLD, huella completa incl. destino en reprogramación), `cancelOwnBooking`, `rescheduleOwnBooking` (huella con precio/duración/seña, aceptación tardía, proyección financiera conservadora sin pagos reales).
- Dobles bajo `apps/api/test/doubles/`, fuera del build productivo.

### Límites de la simulación

- La reprogramación a un destino con mayor seña requerida, aun con confirmación fresca, devuelve `external_dependency` / `tool_unavailable`: el doble no representa el suplemento ni las asignaciones de pago. No modifica la regla de dominio ni sustituye la validación de I10.
- Proyección financiera en cancelación: **solo conservadora y positiva** en simulación; sin comprobantes, pagos ni caja reales.

### Validación (corte I1–I7)

- Evidencia heredada #182–#184 más #185 arriba; pila acumulada **127** pruebas unitarias focalizadas y **11** PG18.7 en integración.
- Controles de API: lint, typecheck, formato y builds según impacto.
- **No verificado aún:** integración real (I8–I11), recuperación transaccional durable (I9–I10), `escalateToHuman` (I11), criterios de cierre de #119 con PostgreSQL de dueños de dominio.

### Seguimiento

- **#119:** abierto hasta demostrar herramientas con fachadas reales y evidencia de aislamiento/recuperación acordada.

## Handoff local · 11 de diciembre de 2026

**Retoma D7 en `test/122-live-50-scenarios`:** la corrección offline `6cb1b20` superó la segunda revisión y las pruebas focalizadas de ese corte en Node 24. `986038f` resolvió el fallo live de `C04` sin cambiar la autorización ni emitir una mutación. La [matriz incremental AGT-04](agt-04-d7-live-evidence.md) registra los 50 escenarios sin repetir el lote completo; F7 sigue abierto. Se conservan las `size-exceptions` autorizadas y los límites de los dobles.

**Retomar en `feat/120-messaging-context-runtime`.** La rama reúne la pila local sobre `97c0d0b`, con `b442cce` como último commit de pruebas de la implementación y `8b9e10e` como preservación de notas de `.env.example` ya existentes. El ejemplo no acredita que las variables nuevas se lean en runtime ni habilita proveedores. F0/Q3/Q4 están registrados en `docs/AGT-lane-c-reconciled` (`b79d229`). No repetir I1–I7 ni tratar los dobles como integraciones reales.

| Corte | Ramas locales y commits relevantes |
|---|---|
| I8 | `feat/119-authorized-live-reads` · `b577564` |
| D3/I11 | `feat/119-durable-messaging-artifacts` · `997dbd5`; `feat/119-runtime-control-handoff` · `37258d1`; regresión post-reclamo `0d86ecb`; composición `6d73949` y negativos `b442cce` en la rama de retoma |
| Q3/I9 | `feat/119-conversational-admission` · `06b3cfd`; `feat/119-confirmation-reply-attribution` · `99856de` |
| NOT-01 | `feat/117-durable-operation-notices` · `7d16989`; PostgreSQL con resultados fixture, sin otro job; no conectado a resultados reales |

**Evidencia reutilizable:** 155 pruebas focalizadas, 56 de integración de API contra PostgreSQL y 124 de base de datos. Después de ampliar los negativos, pasaron 50 pruebas focalizadas de runtime/presentador y 11 de artefactos PostgreSQL; son subconjuntos, no totales para sumar. Pasaron typecheck, lint, build de API y `db:check`. El upgrade `0015 → 0021` y su reejecución conservaron un tenant fixture. Validación local con Node `26.13.1` y pnpm `12.16.1`; Node 24 no se verificó. Este handoff reutiliza la evidencia anterior; no la reejecuta.

**Próximo corte:** completar en Mensajería la persistencia y el consumo atómico del desafío. Leer primero [los acuerdos Q3/Q4 de RES-05](res-05-conversational-hold.md), [CON-03](../../design-docs/integration-contracts.md) y los planes [AGT-03a](agt-03a-conversational-booking.md), [AGT-03b](agt-03b-conversational-booking-changes.md) y [AGT-04](agt-04-agent-qualification.md). La atribución de una cita no demuestra aceptación ni consumo; el lifecycle de HOLD, las restricciones reales de CLI-01 y las fachadas conversacionales de RES-04a siguen siendo dependencias. NOT-01 debe consumir el resultado durable sin agregar inicialmente otro job. Mantener los cuatro tickets abiertos, las mutaciones cerradas y todo local. No usar la pila como un solo PR.

Mantener el plan en `active/` según [las convenciones de ExecPlans](../../PLANS.md).
