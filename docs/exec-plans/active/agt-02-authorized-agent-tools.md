# AGT-02 — Herramientas y contexto autorizado

**Estado:** ExecPlan aprobado sobre `origin/develop` (`e83b248`). Este corte (#185) cierra **I6–I7 con dobles** y consolida la validación acumulada **I1–I7** del trabajo correctivo (#182–#185). **I8–I11 siguen bloqueados**, el plan sigue activo y [#119](https://github.com/nanonoir/Agendoxa/issues/119) permanece abierto. Sin operaciones comerciales reales habilitadas.

## Objetivo

Entregar [AGT-02 (#119)](https://github.com/nanonoir/Agendoxa/issues/119): herramientas tipadas que llaman en proceso a los mismos casos de uso que el CRM. La autoridad proviene de la conexión validada, no del modelo. Terminado significa demostrar con las dependencias reales del alcance acordado que el agente no opera fuera de tenant, solicitante o recursos habilitados; no ejecuta comandos prohibidos; no revela etiquetas internas; y no duplica una mutación admisible ante replay o un resultado incierto. Los dobles habilitan ejecución y revisión temprana de I1–I7, no el cierre de #119.

## Contexto y alcance

- Referencias: [roadmap, §§4–8](../../references/roadmap.md), [CON-01 §§5–6 y 8.2](../../design-docs/modules.md), [CON-02 §§3 y 10, API-DM-15/23/27](../../design-docs/api-contracts.md), [CON-03 §§2–3, 5–6](../../design-docs/integration-contracts.md), [DOC-03](../../design-docs/governance.md) y [UC-03 BR-AGT/BR-HND, BR-IAM-07 e INV-MSG](../../product-specs/uc-03/). Las propuestas de esos documentos no quedan ratificadas por este plan.
- **Base verificada (`origin/develop` `e83b248`, tras PR #181):**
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

**Excluye:** habilitar tráfico productivo desde AGT-02, prompts y flujos completos de AGT-03a/b, evaluación de modelo real de AGT-04, WAHA, nuevos endpoints o exportaciones de herramientas a `@agendoxa/shared`, SQL directo desde `agent`, Redis/caché de permisos/buses de invalidación, infraestructura, migraciones o workers nuevos. No activar lista de espera, invitaciones, pagos/comprobantes, preferencias ni borrado por figurar en CON-03. Verificación de transferencias, caja, no-show, excepciones administrativas, configuración y permisos nunca son herramientas del cliente. El turno que necesita seña no se confirma por la vía sin seña. NOT-01 es consumidor del resultado confirmado, no del HOLD ni del texto del agente.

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

**Inicio inmediato:** tras aprobar este plan y D4–D6, **I1–I7 pueden ejecutarse en secuencia local sin esperar a otros carriles** (AGT-01 e INF-01 ya están en `develop`, y C1A–C4A desbloquea I3 con dobles). Siguen bloqueando únicamente las integraciones reales de **I8–I11** y el cierre de #119:

| Responsables a coordinar | Qué falta acordar / entregar | Gate que bloquea |
|---|---|---|
| Carril B — MSG-01/02 (#110/#111) | `ADR-0002`/`ADR-0003` ya constan `Accepted` en `develop` (#181); falta reconciliación documental formal de MSG-02 (#147) y cierre de #110 (en curso fuera de este carril). | Trazabilidad documental de `MSG-04/05/07`. No bloquea I1–I7. |
| Carril B — MSG-04/05/07 (#113/114/116) | Implementación persistente del adaptador real del puerto de autoridad (`C2A`/`C3A`), conexión/alcance real (`MSG-04`), control de conversación/handoff (`MSG-07`) y fachada de `escalateToHuman` (`D6A`). | **I8** (alcance real de conexión), **I9–I10** (admisión/handoff real), **I11**. No bloquea I1–I7. |
| Gonza — IAM-05 (#84), CAT-01/02/03 (#88–90), RES-02/03 (#91/92), CLI-01 (#96) | Contratos públicos internos (`contracts/`) de perfil público, catálogo filtrado por alcance, disponibilidad y reservas propias (no agenda de personal); persistencia real de clientes/restricciones (CLI-01 PRs 2–4). | **I8** (divisible por grupos de lectura cuando estén listos, sin esperar escrituras). No bloquea I1–I7. |
| Gonza — RES-01/05/04a (#31/95/93), CLI-01 y `workflows/` | Merge e integración de `RES-01` (PR #164 abierto) y coordinadores `workflows` para HOLD, confirmación sin seña, cancelación y reprogramación; revalidación de restricciones/seña/ambos extremos; preservación de reserva ante fallo; persistencia transaccional de resultado por `operationId` (`API-Q-06` / D3A). | **I9–I10** (comandos reales). No bloquea I1–I7. |
| Carril B + Reservas + AGT-03a/b (#120/121) | Qué componente de backend registra y valida la respuesta real del cliente contra `confirmationId` y `lateAcceptanceId` (origen, condiciones vigentes, vencimiento) sin depender de completar AGT-03a/b. | **I9–I10** antes de comandos reales. No bloquea I1–I7. |
| Carril B + Reservas + Agente + Plataforma (`INT-Q-03`, `API-Q-06`, JOB-01) | Protocolo concreto de serialización admisión vs. toma humana, emisión/reclamo de `operationId`, retención y conciliación ante incertidumbre; cierre de validación final de JOB-01 sobre `develop`. | **I9–I10** (pruebas durables en PostgreSQL). No bloquea I1–I8. |

No abrir un ADR nuevo salvo cambio de invariante global (Nivel 3). No introducir infraestructura para sortear un acuerdo pendiente.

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
| **I8 — Lecturas reales por fachada** | Post-deps | **Bloqueado** | Reemplazar dobles de lectura y autoridad de lectura en composición de integración sin habilitar tráfico productivo. Demostrar con PostgreSQL perfiles/servicios autorizados, disponibilidad acotada y reservas propias sin filtrar datos ajenos ni etiquetas internas. Divisible por grupos (I8a perfil/catálogo; I8b disponibilidad/reservas). | PR 1–PR 2 + `MSG-04` real + `IAM-05` + `CAT-01..03` contratos internos + `RES-02/03` + `CLI-01` real. Puede avanzar sin esperar PR 3–PR 4. |
| **I9 — Comandos reales: preparación, HOLD y confirmación** | Post-deps | **Bloqueado** | Integrar contratos reales de dueños y `workflows/`. En PostgreSQL, probar carrera admisión/toma humana, pérdida de resultado post-commit y recuperación con mismo `operationId` sin segundo efecto ni envío, HOLD ≠ confirmación y rechazo si exige seña. | PR 3, I8 + `MSG-04/05/07` (`INT-Q-03`) + `RES-01/05` + `CLI-01` restricciones + `API-Q-06` + vínculo real de `confirmationId`. |
| **I10 — Comandos reales: cancelación y reprogramación** | Post-deps | **Bloqueado** | Comprobar propiedad, alcance por ambos extremos, aceptación tardía, preservación de reserva ante fallo y recuperación por `operationId`. | PR 4, I9 + fachada/workflow real de `RES-04a`. |
| **I11 — Derivación (`escalateToHuman`)** | Post-deps | **Bloqueado** | Según D6A: acordar `escalateToHuman` con Mensajería, probar doble e integración real sin enviar directamente ni otorgar permisos, sin declarar toma humana efectiva ante una salida segura. | PR 1–PR 2 y fachada real de `MSG-07` (tras `MSG-05/06`). |

**Presupuesto y agrupación de entregas.** Se elimina el objetivo de 400 líneas y el límite de 600. El límite máximo es **≤2.000 líneas manuales por PR**, incluyendo código, pruebas, fixtures escritos a mano, configuración y documentación (medido con `git diff --numstat <base-real>...HEAD`; lockfile y archivos generados se contabilizan por separado). Cadena de 4 PRs enfocados según dependencias técnicas reales:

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
- [ ] I8–I11: resolver gates/coordinaciones pendientes, integrar y validar con dependencias reales.
- [ ] Reconciliar documentación y registrar resultado antes de archivar el plan en `completed/`.

**#182 — evidencia:** `test/agent-tools-reads.spec.ts`, RED por denegación de lectura durante takeover y GREEN 40/40; typecheck y lint del API en verde. PostgreSQL y runtime v2 corresponden a cortes posteriores.

**#183 — evidencia:** RED en grafo directo en memoria (admitía un lote nuevo) y durable PG18 (trataba v1 retirado como superseded). GREEN: 103 pruebas focalizadas, incluido el grafo de módulos; 11 de integración PG18.7, incluido provisionamiento; typecheck, lint, Prettier de archivos tocados y `git diff --check` en verde.

**#184 — evidencia:** RED: sin recuperación `createHold` escribió. Los cuatro casos materiales del HOLD pasaban sin cambios productivos y detectaron alteraciones temporales de la comparación y la compuerta de seña. GREEN: 114 pruebas focalizadas, typecheck, lint, formato focalizado y `git diff --check`.

**#185 — evidencia:** RED observado para el incremento de seña no representable y la proyección de cancelación con seña. Las regresiones detectaron alteraciones temporales de la huella de duración/seña y de la proyección o validación tardía, ya retiradas. GREEN acumulado: 127 pruebas focalizadas en 7 suites, incluido `src/module-graph.spec.ts`; 11 de integración PG18.7 en 2 suites (runtime 10, provisionamiento 1); typecheck, lint, Prettier focalizado, `git diff --check` y builds de `shared`, `database` y API; `dist` sin dobles, specs ni fixtures.

La revisión independiente técnica no encontró bloqueantes y verificó 113 pruebas focalizadas en memoria (4 suites). No sustituye la revisión en GitHub de las nuevas cabezas ni la integración real.

## Resultado final de implementación

Pendiente para el cierre global de AGT-02 y #119. A continuación, el **resultado del corte correctivo I1–I7 con dobles** (#182–#185); I8–I11 y la evidencia con fachadas reales quedan fuera de este registro.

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

- **I8–I11:** bloqueados por dependencias de Mensajería, Reservas, `workflows/` y acuerdos `INT-Q-03` / `API-Q-06`.
- **#119:** abierto hasta demostrar herramientas con fachadas reales y evidencia de aislamiento/recuperación acordada.

Mantener el plan en `active/` según [las convenciones de ExecPlans](../../PLANS.md).
