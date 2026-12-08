# AGT-02 — Herramientas y contexto autorizado

**Estado:** ExecPlan reconciliado sobre `origin/develop` (`5dba8d8`) para aprobación final. D1A–D3A y C1A–C4A están aprobadas por el responsable de los carriles B y C; D4–D6 y el inicio de implementación quedan pendientes de aprobación. Este plan no autoriza implementación, activación, push, PR ni merge.

## Objetivo

Entregar [AGT-02 (#119)](https://github.com/nanonoir/Agendoxa/issues/119): herramientas tipadas que llaman en proceso a los mismos casos de uso que el CRM. La autoridad proviene de la conexión validada, no del modelo. Terminado significa demostrar con las dependencias reales del alcance acordado que el agente no opera fuera de tenant, solicitante o recursos habilitados; no ejecuta comandos prohibidos; no revela etiquetas internas; y no duplica una mutación admisible ante replay o un resultado incierto. Los dobles habilitan ejecución y revisión temprana de I1–I7, no el cierre de #119.

## Contexto y alcance

- Referencias: [roadmap, §§4–8](../../references/roadmap.md), [CON-01 §§5–6 y 8.2](../../design-docs/modules.md), [CON-02 §§3 y 10, API-DM-15/23/27](../../design-docs/api-contracts.md), [CON-03 §§2–3, 5–6](../../design-docs/integration-contracts.md), [DOC-03](../../design-docs/governance.md) y [UC-03 BR-AGT/BR-HND, BR-IAM-07 e INV-MSG](../../product-specs/uc-03/). Las propuestas de esos documentos no quedan ratificadas por este plan.
- **Base verificada (`origin/develop` `5dba8d8`, sin commits posteriores):**
  - **AGT-01 (#118):** cerrado e integrado (PRs #148–#156; [plan completado](../completed/agt-01-langgraph-runtime.md)). `apps/api/src/modules/agent/` expone la frontera interna `conversation-runtime.ts` (`ConversationRuntimeFacade`, `CustomerContext`, `ConversationBatch`, `RuntimeOutcome`), `AgentModule` (importado por `AppModule` con `MemorySaver` y `allowedImports: []` en `src/module-graph.spec.ts`), `DurableAgentModule`, `GraphConversationRuntime` (hoy con `demo_sum` y `ConversationState` v1), `DurableConversationRuntime`, `ScriptedModel` y sondas de prueba.
  - **INF-01 (#74):** cerrado e integrado (#136–#138: mapeo HTTP, `TRANSACTION_RUNNER`, `module-graph.spec.ts`, ADR-0004).
  - **JOB-01 (#86):** PRs #157–#163 mergeados (`ADR-0005` `Accepted`), pendiente de validación final sobre `develop` ([plan activo](job-01-durable-jobs-pg-boss.md)). No bloquea I1–I8.
  - **MSG-01 (#110) y MSG-02 (#111):** #135 mergeado con [ADR-0002](../../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md) y [ADR-0003](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md) aún `Proposed` (voto Nivel 3 pendiente). #147 mergeó el puerto neutral de transporte y dobles, pendiente de reconciliación formal post-voto con MSG-01; no existe aún `MessagingModule` ni persistencia/handoff (`MSG-04/05/07`).
  - **EPIC-10 parcial:** [CAT-01 (#88, PR #165)](cat-01-services-resources-compatibility.md) integró servicio administrativo/índices sin cableado final en `CatalogModule` ni contrato interno en `catalog/contracts/`; [CLI-01 (#96, PR #166)](cli-01-customers-identity-restrictions.md) integró esquemas compartidos, fixtures y el doble `apps/api/test/doubles/customer-identity.double.ts`, sin módulo ni tabla de restricciones aún. `IAM-05`, `CAT-02/03`, `RES-01..05` y `workflows/` no existen aún en `develop`.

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

- **Clasificación y registro según [DOC-03](../../design-docs/governance.md) (propuesta #20):** decisión **Nivel 2 (Compartido)** entre el carril B (`messaging`) y el carril C (`agent`). No altera invariantes globales (Nivel 3) ni decisiones aceptadas, por lo que no abre un ADR nuevo. Consta aquí como **acuerdo aprobado por el responsable de los carriles B y C (`@nanonoir`)**; **no** constituye aprobación colectiva del equipo, ni ratifica DOC-03 (#20), CON-01/02/03 ni [ADR-0002](../../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md)/[ADR-0003](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md) (Nivel 3, siguen `Proposed`). Al publicar PRs se informará en #119 y en la sección *Impacto compartido* de la plantilla de PR conforme a DOC-03 §4.
- **C1A:** Mensajería construye `CustomerContext` desde la conexión y la identidad verificadas (conservando los 6 campos exactos de CON-03 §2 ya implementados en `apps/api/src/modules/agent/contracts/conversation-runtime.ts`, sin modificar `ConversationBatch`).
- **C2A:** Resolver la autoridad y el alcance de recursos vigente en cada invocación de herramienta.
- **C3A:** Revalidar y rechazar nuevas operaciones no autorizadas mediante una implementación simple y cerrada por defecto. Sin Redis, caché de permisos, eventos de invalidación ni infraestructura adicional.
- **C4A:** Reutilizar la frontera pública interna ya integrada de `agent` (`conversation-runtime.ts` / `index.ts`) con un puerto de resolución de autoridad inyectado, preservando el DAG acíclico de CON-01 (`MOD-DM-07` y `module-graph.spec.ts`, sin callbacks de `agent` en `messaging` ni `forwardRef`).
- **Preservación de dominio y recuperación:** las responsabilidades del dominio, CON-03 y la recuperación de comandos previamente admitidos se mantienen intactas (una toma humana bloquea nuevas admisiones pero permite terminar o recuperar un `operationId` ya admitido; la suspensión por ambigüedad sola es control de comunicación y no equivale a toma humana). Las garantías transaccionales de admisión y recuperación real corresponden a I9–I10.

**Confirmación y persistencia:** solo el backend vincula la respuesta real del cliente a solicitante, intención, condiciones vigentes y caducidad. Una modificación material exige confirmación vigente; la aceptación de una consecuencia tardía no es excepción de personal. No persistir autoridad/alcance resueltos en checkpoints ni almacenar resultados crudos.

### Decisiones pendientes de aprobación (`D4–D6`)

- **D4 — Evolución del grafo AGT-01 y checkpoints en I3:**
  - *D4A (Recomendada):* sustituir `demo_sum` en `GraphConversationRuntime` por `CustomerToolExecutor` inyectado (cerrado por defecto en `AgentModule` hasta I8), pasar `ConversationState` a `version: 2` con resultado proyectado mínimo y salida segura/rechazo explícito para checkpoints `version: 1` previos sin generar comandos nuevos, manteniendo 1 invocación acotada por recorrido (bucle multi-herramienta ≤8 queda en AGT-03a/b).
  - *D4B:* igual a D4A pero habilitando ya en I3 el bucle acotado multi-herramienta (≤8 de CON-03). Mayor superficie y riesgo de exceder el presupuesto de I3.
  - *D4C:* conservar `demo_sum` en paralelo detrás de un perfil legacy. Evita ajustar pruebas de `demo_sum`, pero mantiene código muerto y doble ruta en el grafo.
- **D5 — Ubicación de puertos salientes de herramientas/autoridad en I1–I7:**
  - *D5A (Recomendada):* definir puertos salientes estrechos propios dentro de `apps/api/src/modules/agent/` (autoridad + lecturas + mutaciones/recuperación, alineados a CON-03 §6), implementados por dobles en `apps/api/test/doubles/` (reutilizando `CustomerIdentityDouble` donde aporte), sin crear contratos en `modules/messaging/`, `modules/bookings/`, `modules/customers/` ni `workflows/`. En I8–I10, adaptadores finos en la composición de `agent` los conectan a las fachadas reales. Fallo técnico del puerto de autoridad cierra (`external_dependency`/`unavailable`) y la ambigüedad sola no bloquea admisión.
  - *D5B:* publicar interfaces/contratos directamente en los módulos dueños desde I1–I7. Invade otros carriles y genera conflictos tempranos.
- **D6 — Alcance de `escalateToHuman` (I11) respecto de #119:**
  - *D6A (Recomendada):* mantener `escalateToHuman` fuera de I1–I7 (bloqueado en allowlist; el runtime cubre salida segura `handed_off` sin simular toma humana real) y resolver I11 solo tras acordar la fachada de `MSG-07` (#116), dejando abierto si se cierra en #119 o se difiere a `MSG-07`/`AGT-03a`.
  - *D6B:* incluir contrato y doble de `escalateToHuman` en la fase de dobles (bloqueando solo su cableado real hasta `MSG-07`).
  - *D6C:* excluir `escalateToHuman` de #119 y trasladarlo formalmente a `MSG-07`/`AGT-03a`.

## Dependencias y coordinaciones pendientes

**Inicio inmediato:** tras aprobar este plan y D4–D6, **I1–I7 pueden ejecutarse en secuencia local sin esperar a otros carriles** (AGT-01 e INF-01 ya están en `develop`, y C1A–C4A desbloquea I3 con dobles). Siguen bloqueando únicamente las integraciones reales de **I8–I11** y el cierre de #119:

| Responsables a coordinar | Qué falta acordar / entregar | Gate que bloquea |
|---|---|---|
| Equipo completo — MSG-01 (#110) | Voto formal Nivel 3 sobre `ADR-0002` y `ADR-0003` (`Proposed`) y reconciliación final de MSG-02 (#147). | Migraciones y adaptadores de `MSG-04/05/07` → autoridad/alcance reales en **I8–I11**. No bloquea I1–I7. |
| Carril B — MSG-04/05/07 (#113/114/116) | Implementación del adaptador real del puerto de autoridad (`C2A`/`C3A`), conexión/alcance real (`MSG-04`), control de conversación/handoff (`MSG-07`) y, si aplica D6, fachada de `escalateToHuman`. | **I8** (alcance real de conexión), **I9–I10** (admisión/handoff real), **I11**. No bloquea I1–I7. |
| Gonza — IAM-05 (#84), CAT-01/02/03 (#88–90), RES-02/03 (#91/92), CLI-01 (#96) | Contratos públicos internos (`contracts/`) de perfil público, catálogo filtrado por alcance, disponibilidad y reservas propias (no agenda de personal); persistencia real de clientes/restricciones (CLI-01 PRs 2–4). | **I8** (divisible por grupos de lectura cuando estén listos, sin esperar escrituras). No bloquea I1–I7. |
| Gonza — RES-01/05/04a (#31/95/93), CLI-01 y `workflows/` | Coordinadores `workflows` para HOLD, confirmación sin seña, cancelación y reprogramación; revalidación de restricciones/seña/ambos extremos; preservación de reserva ante fallo; persistencia transaccional de resultado por `operationId` (`API-Q-06` / D3A). | **I9–I10** (comandos reales). No bloquea I1–I7. |
| Carril B + Reservas + AGT-03a/b (#120/121) | Qué componente de backend registra y valida la respuesta real del cliente contra `confirmationId` y `lateAcceptanceId` (origen, condiciones vigentes, vencimiento) sin depender de completar AGT-03a/b. | **I9–I10** antes de comandos reales. No bloquea I1–I7. |
| Carril B + Reservas + Agente + Plataforma (`INT-Q-03`, `API-Q-06`, JOB-01) | Protocolo concreto de serialización admisión vs. toma humana, emisión/reclamo de `operationId`, retención y conciliación ante incertidumbre; cierre de validación final de JOB-01 sobre `develop`. | **I9–I10** (pruebas durables en PostgreSQL). No bloquea I1–I8. |

No abrir un ADR nuevo salvo cambio de invariante global (Nivel 3). No introducir infraestructura para sortear un acuerdo pendiente.

## Ejecución por unidades revisables

Concentrar contratos locales, puerto de autoridad y ejecutor en un subdirectorio propio bajo `apps/api/src/modules/agent/` (reutilizando `conversation-runtime.ts` según C4A) y dobles fuera del build productivo (`apps/api/test/doubles/`). Desde I3, reutilizar `ScriptedModel` y sondas de AGT-01; el doble de MSG-02 solo prueba transporte. Componer por inyección explícita, sin callbacks de `agent` en `messaging` ni `forwardRef`. Cada unidad incluye pruebas y documentación afectadas, compila y queda cerrada por defecto sin activar tráfico real.

| Unidad / presupuesto manual estimado | Estado | Entrega y evidencia de aceptación | Dependencias |
|---|---|---|---|
| **I1 — Ejecutor, puerto de autoridad y lecturas de perfil/catálogo** · 390 | **Desbloqueado** (tras aprobar plan y D4–D6) | Contratos locales sobre `CustomerContext` existente (C4A), puerto de autoridad por invocación sin caché (C2A/C3A), allowlist y despacho; `getBusinessInformation`, `listServices` y dobles. Probar contexto ausente/inválido, autoridad rechazada o fallo técnico cerrado, nombre desconocido, operaciones de personal y diferidas, argumentos extra (tenant, requester, roles, precio), cero llamadas a fachadas ante rechazo de entrada y proyección sin campos internos. | Aprobación del plan y D5. |
| **I2 — Disponibilidad y reservas propias** · 380 | **Desbloqueado** (tras I1) | Dobles de disponibilidad, reservas y cliente/restricciones (alineable con `CustomerIdentityDouble` de CLI-01 #166); `findFreeSlots` y `listOwnBookings`. Probar dos tenants, dos solicitantes, conexiones generales vs. restringidas, `ANY` vs. recurso ajeno y autoridad/revisión obsoleta. La fachada recibe contexto separado de los argumentos. | I1. |
| **I3 — Conexión acotada con AGT-01 (dobles)** · 360 | **Desbloqueado** (tras I2; AGT-01 ya integrado y C1A–C4A aprobado) | Conectar `CustomerToolExecutor` y el puerto de autoridad por inyección en `GraphConversationRuntime` / `DurableConversationRuntime` con dobles, manteniendo `AgentModule` cerrado por defecto en `AppModule` sin tráfico real. Probar con `ScriptedModel` lectura válida, rechazo seguro, autoridad revocada/plazo agotado, ausencia de datos crudos en checkpoint/borrador, compatibilidad segura con checkpoints previos (según D4) y `src/module-graph.spec.ts` en verde. | I2 y D4. |
| **I4 — Preparación y HOLD simulados** · 380 | **Desbloqueado** (tras I3; o I2) | `prepareCustomerAction` solo para `CONFIRM_HOLD`, `CANCEL` y `RESCHEDULE` disponibles (rechazar resto de `kind`); `createHold` con dobles de reloj/confirmación/admisión. Probar selección incompatible, recurso fuera de alcance, `requester_not_eligible` sin etiqueta interna, preparación sin ocupar, HOLD sin confirmación, bloqueo de nueva admisión en takeover y no-bloqueo por ambigüedad sola. | I3 (cadena lineal I1–I7) o I2. Sin persistencia en `agent`. |
| **I5 — Confirmación y replay simulados** · 380 | **Desbloqueado** (tras I4) | `confirmHoldWithoutDeposit` con doble de identidad/resultado por dominio (D3A). Probar confirmación ajena, vencida o de otras condiciones, política con seña rechazada, replay con misma huella sin segundo efecto, conflicto de huella, consulta ante resultado incierto y recuperación del comando ya admitido durante takeover sin revivir borrador suprimido. | I4. |
| **I6 — Cancelación simulada** · 320 | **Desbloqueado** (tras I5) | `cancelOwnBooking` con confirmación fresca y revalidación de alcance. Probar reserva ajena (`not_found`), rechazo de excepción privilegiada y aceptación explícita de consecuencia tardía (`lateAcceptanceId`). | I5. |
| **I7 — Reprogramación simulada** · 350 | **Desbloqueado** (tras I6) | `rescheduleOwnBooking`; probar alcance de origen y destino por separado, cambio material de condiciones (invalida confirmación), aceptación tardía y preservación de la reserva original ante rechazo. | I6. |
| **I8 — Lecturas reales por fachada** · 380 | **Bloqueado** (dependencias reales) | Reemplazar dobles de lectura y autoridad de lectura en composición de integración sin habilitar tráfico productivo. Demostrar con PostgreSQL perfiles/servicios autorizados, disponibilidad acotada y reservas propias sin filtrar datos ajenos ni etiquetas internas. Divisible por grupos (I8a perfil/catálogo; I8b disponibilidad/reservas). | I3 + voto MSG-01 + `MSG-04` + `IAM-05` + `CAT-01..03` contratos internos + `RES-02/03` + `CLI-01` real. Puede avanzar sin esperar I4–I7. |
| **I9 — Comandos reales: preparación, HOLD y confirmación** · 380 | **Bloqueado** (dependencias reales) | Integrar contratos reales de dueños y `workflows/`. En PostgreSQL, probar carrera admisión/toma humana, pérdida de resultado post-commit y recuperación con mismo `operationId` sin segundo efecto ni envío, HOLD ≠ confirmación y rechazo si exige seña. Divisible si supera presupuesto. | I5, I8 + voto MSG-01 + `MSG-04/05/07` (`INT-Q-03`) + `RES-01/05` + `CLI-01` restricciones + `API-Q-06` + vínculo real de `confirmationId`. |
| **I10 — Comandos reales: cancelación y reprogramación** · 380 | **Bloqueado** (dependencias reales) | Comprobar propiedad, alcance por ambos extremos, aceptación tardía, preservación de reserva ante fallo y recuperación por `operationId`. Dividir por comando si supera presupuesto. | I7, I9 + fachada/workflow real de `RES-04a`. |
| **I11 — Derivación (`escalateToHuman`)** · 250 | **Bloqueado** (D6 y `MSG-07`) | Según D6: acordar `escalateToHuman` con Mensajería, probar doble e integración real sin enviar directamente ni otorgar permisos, sin declarar toma humana efectiva ante una salida segura. | D6, I3 y fachada real de `MSG-07` (post-voto MSG-01 y `MSG-05/06`). |

**Presupuesto y ramas.** Objetivo **≤400** líneas manuales y máximo **≤600** líneas manuales por unidad revisable, **incluyendo pruebas, fixtures escritos a mano, configuración y documentación** (contar adiciones y eliminaciones manuales con `git diff --numstat <base-real>...HEAD`; registrar generados y lockfile aparte). Entre 401 y 600 solo si la unidad sigue siendo coherente y revisable; **>600 se divide antes de considerar la unidad lista**. Volver a medir si cambia la base. Los números de la tabla son estimaciones.

Cada rama nace localmente de `develop` (`5dba8d8` o superior) o de su predecesora inmediata en la cadena local (`I1 → I2 → I3 → I4 → I5 → I6 → I7`, de modo que el prefijo `I1–I3` pueda integrarse y desbloquear `I8` sin arrastrar `I4–I7`). No usar ramas publicadas de #118 como base. Exclusivamente ramas y commits locales; la aprobación de este plan no autoriza push, PR ni merge. Para unidades que unen dos caminos (I9, I10), partir de una base integrada que ya contenga ambos antecedentes.

## Validación

- **Unidades con dobles (I1–I7):** pruebas focalizadas con `pnpm --filter @agendoxa/api test <archivo-o-filtro>` para la unidad y la regresión afectada del runtime. Cubrir fallos cerrados sin modelo/WAHA/cola reales. Incluir `src/module-graph.spec.ts` al cambiar composición o imports de módulos.
- **Unidades reales (I8–I11):** seguir [la guía de validación del repo](../../../AGENTS.md#focused-validation). PostgreSQL de prueba con base hija descartable y `DATABASE_URL_TEST`; `pnpm db:test:up` y `pnpm --filter @agendoxa/api test:integration <archivo-o-filtro>`. Forzar carreras con barreras controladas y verificar persistencia; no inferir éxito del texto del modelo ni usar datos personales reales.
- **Controles por cambio:** lint y typecheck de API; build si cambia composición o emisión (con `shared` y `database` preparados). Verificar formato de archivos afectados, `git diff --check` y conteo de líneas contra la base real. Revisión independiente de la frontera y de la aceptación real; sin suite completa en ramas de tarea.
- **Evidencia para cierre:** con fachadas reales, una herramienta prohibida o ID ajeno no producen efectos; la persistencia demuestra aislamiento por tenant, solicitante y alcance, sin etiquetas internas hacia el modelo o borrador; y se registra la recuperación real de I9–I10. Mientras falte integración o garantía compartida, registrar lo no verificado y conservar #119 abierto.

## Progreso

- [x] Exploración inicial de #119, roadmap y contratos; redacción inicial del ExecPlan (`7a6afd3`).
- [x] D1A–D3A y contrato de contexto B/C (`C1A–C4A`) aprobados por el responsable de los carriles B y C.
- [x] Reconciliación del ExecPlan con `origin/develop` (`5dba8d8`: AGT-01 e INF-01 integrados, JOB-01 mergeado, MSG-01/02 y CAT-01/CLI-01 parciales) y registro DOC-03 Nivel 2 sin inventar aprobaciones colectivas.
- [ ] Aprobación final del ExecPlan reconciliado y decisiones D4–D6.
- [ ] I1–I7: ejecución local con dobles, pruebas focalizadas y revisión independiente por unidad.
- [ ] I8–I11: resolver gates/coordinaciones pendientes, integrar y validar con dependencias reales.
- [ ] Reconciliar documentación y registrar resultado antes de archivar el plan en `completed/`.

**Validación realizada en esta fase:** inspección de `origin/develop` (`5dba8d8`), verificación de ausencia de commits posteriores en remoto, contraste contra código real de `agent`, `catalog`, `messaging`, `module-graph.spec.ts` y planes activos/completados, verificación de enlaces locales y `git diff --check`. Sin código implementado ni suites ejecutadas.

## Resultado final de implementación

Pendiente. Al cerrar, registrar herramientas entregadas, dependencias verificadas, evidencia de aislamiento/proyección/recuperación, desviaciones y trabajo restante. Mantener el plan activo mientras falten criterios del alcance, según [las convenciones de ExecPlans](../../PLANS.md).
