# AGT-01 — Runtime conversacional LangGraph

**Estado:** implementación local autorizada por el responsable; no ratifica cambios compartidos ni autoriza integración real o publicación.

## Objetivo

Entregar [AGT-01 (#118)](https://github.com/nanonoir/Agendoxa/issues/118), de [EPIC-13 (#79)](https://github.com/nanonoir/Agendoxa/issues/79): una facade de NestJS que ejecute un grafo LangGraph real con modelo ficticio, produzca resultados reproducibles y pueda recuperar trabajo después de reiniciar. Mensajería debe poder consumir el mismo contrato con un runtime enteramente simulado. El cierre requiere evidencia con el almacenamiento durable real; pasar solo las pruebas en memoria no es suficiente.

## Contexto

- Base original: `875e516`. La cadena de publicación local se reconcilió por rebase sobre `origin/develop` (`6d377cd`), sin modificar las ramas originales y con `backup/118-agent-before-develop-rebase` apuntando a `5db7e52`. Los cambios de upstream no modifican la forma de `ConversationBatch`/`RuntimeOutcome`, el manifiesto de API, el lockfile ni el tracker. El nuevo chequeo Nest exige listar explícitamente `AgentModule` y `DurableAgentModule`; se agregaron sin dependencias de negocio en las unidades que los introducen.
- Fuentes: [roadmap, §§4–8](../../references/roadmap.md), [CON-03, §§2, 5, 6 y 11](../../design-docs/integration-contracts.md), [CON-01](../../design-docs/modules.md), [CON-02](../../design-docs/api-contracts.md) y [UC-03 BR-AGT/BR-HND](../../product-specs/uc-03/business-rules.md#13-ai-agent-agt-and-human-handoff-hnd). Un diseño en revisión no queda ratificado por este plan.
- La [persistencia actual](../../design-docs/rep-02-core-persistence.md) usa PostgreSQL 18. Las conexiones de checkpointers no se acoplan al pool de negocio. Si se agrega esquema, se sigue la [cadena única de migraciones](../../../packages/database/README.md#cambios-de-esquema-en-paralelo).

## Alcance

**Incluido:** `AgentModule`, facade interna, runtime real, configuración validada de proveedor/modelo/perfil, modelo determinista, una herramienta ficticia de solo cálculo y un doble completo de runtime. Estado explícito y acotado; contexto confiable separado y renovado por invocación. Validación estricta de propuestas y argumentos; resultados seguros ante fallo, timeout o entradas no procesables; checkpoints en memoria y durables, aislamiento, reanudación y verificación de concurrencia.

**Excluido:** API pública, WAHA/Evolution, jobs de batching o handoff, envío de mensajes, SDKs o llamadas a proveedores de IA, herramientas reales, consultas o comandos de reservas, SQL sobre tablas de negocio, memoria de largo plazo, subgrafos multiagente y bucles abiertos. No se adelantan DAT-01, JOB-01, AGT-02/03/04 ni operaciones reales. No se habilita procesamiento de conversaciones reales.

### Grafo y frontera de ejecución

```mermaid
flowchart LR
    B[ConversationBatch] --> N[Facade Nest: validar entrada y contexto]
    N --> M[Interpretar con modelo ficticio]
    M -->|respuesta| R[Preparar respuesta]
    M -->|propuesta| V[Validar nombre y argumentos]
    V -->|válida| T[Ejecutar herramienta ficticia]
    T --> R
    M -->|fallo o timeout| H[Preparar salida segura y derivación]
    V -->|inválida o no permitida| H
    R --> O[RuntimeOutcome]
    H --> O
```

- El grafo guarda progreso, identidad de lote, versión del estado y resultados mínimos serializables. No guarda instancias, secretos, payloads crudos, archivos, historial íntegro ni permisos reutilizables. Los IDs técnicos necesarios y la revisión de control no sustituyen la validación del contexto actual. Un borrador, si necesita contenido, sigue la frontera de almacenamiento acordada; no se usa el checkpoint como bandeja de salida.
- Un registro interno de perfiles resuelve una configuración explícita de proveedor/modelo/perfil. Inicialmente hay una sola implementación ficticia y dos perfiles distinguibles para demostrar intercambiabilidad. Configuración desconocida falla al construir la composición; nunca activa un proveedor externo ni un fallback silencioso.
- Propuesta del modelo como dato no confiable: validar forma, allowlist y argumentos; rechazar campos desconocidos, identidad, roles y permisos. El grafo ejecuta como máximo una herramienta ficticia por este recorrido; el presupuesto técnico de CON-03 no agrega más herramientas. Aplicar el menor de `deadlineAt` y el presupuesto local, propagar cancelación y no aceptar resultados tardíos. Ante fallo de almacenamiento o control sin garantía de resultado, no fabricar draft/summary IDs: distinguir derivación preparada de fallo tipado conforme al contrato.

### Coordinación y dependencias

| Con quién | Acuerdo que preparar | Qué se puede probar ya / gate real |
|---|---|---|
| Mensajería, MSG-01/02 y MSG-05/07 | Entrada `ConversationBatch` (`version`, identidad de lote, `CustomerContext`, mensajes ordenados y deadline) y salida `RuntimeOutcome` (`reply_prepared`, `handed_off`, `superseded`, `failed`) según [CON-03 §5](../../design-docs/integration-contracts.md#5-conversation-runtime-and-handoff). Acordar quién resuelve IDs a contenido minimizado, quién almacena y materializa draft/summary IDs y cómo se traduce un conflicto de ejecución sin inventar un enum público. | Contrato compartido dentro del servidor y fixtures con salida real/simulada. Mensajería conserva el claim del lote, la revisión de control, la bandeja y el despacho; revalida antes de reanudar o enviar. Un doble no demuestra takeover real, descarte de borradores obsoletos ni entrega. |
| Gonza, EPIC-10 | Facade de disponibilidad y comandos de reservar/cancelar/reprogramar, argumentos de negocio separados de `OperationContext`, identidad de operación estable, errores tipados, resultado desconocido y recuperación. El dominio decide permisos, disponibilidad y confirmación; no exponer ORM o reglas internas al agente. | AGT-01 no necesita esas facades ni las define. En los tickets consumidores, probar con dobles después de sus gates de implementación; la autorización y las garantías comerciales requieren facades y persistencia reales. |
| Agus/plataforma y responsables de migraciones | Confirmar la clasificación de persistencia de runtime bajo [INF-01 #74](https://github.com/nanonoir/Agendoxa/issues/74), orden de migración, roles y límites de conexiones. Avisar cruces en `app.module.ts`, `apps/api/package.json`, `pnpm-lock.yaml`, `.env.example` si aplica, y `packages/database/drizzle/`. | No bloquea grafo, dobles ni una prueba técnica en base descartable. El roadmap aplica #74 a escrituras reales y #118 no lista dependencias: no asumir una excepción ni activar el camino durable en una instalación real hasta confirmar con plataforma cómo aplica. |

Aplicar las dependencias del [roadmap EPIC-13](../../references/roadmap.md) sin trasladarlas a #118: AGT-02 depende de AGT-01, MSG-01 y MSG-02 para implementación y de facades EPIC-10 para integración; AGT-03a depende de AGT-02 e integra con RES-02/05, CLI-01 y MSG-05/07; AGT-03b depende de AGT-03a e integra con RES-04a; AGT-04 depende de AGT-01, AGT-02 y AGT-03a. Sin tocar issues, Project ni ramas ajenas en esta fase; la tabla registra coordinación pendiente, no acuerdos con terceros.

## Ejecución

Las rutas nuevas son propuestas; el árbol no prescribe capas sin una responsabilidad concreta.

```text
apps/api/src/modules/agent/
  index.ts · agent.module.ts · conversation-runtime.facade.ts
  contracts/conversation-runtime.ts
  runtime/conversation-graph.ts · runtime/runtime-state.ts
  runtime/model-profile.ts · runtime/scripted-model.ts · runtime/demo-tool.ts
  infrastructure/checkpoints/          # solo I3, según decisión
apps/api/test/doubles/scripted-conversation-runtime.*
apps/api/test/agent-runtime.integration-spec.ts
packages/database/                    # solo si se acordara cambiar su flujo existente
```

| Incremento | Objetivo, alcance y archivos | Dependencias, aceptación y revisión |
|---|---|---|
| **I1 — Contrato y doble** | Frontera de `agent` y doble completo independiente de LangGraph y PostgreSQL. `contracts/`, entrada pública del módulo y fixtures/pruebas junto al doble. No cablear al arranque un runtime vacío. | Revisión independiente de tipos, fixtures y rutas de resultado seguro. Requiere coordinar ownership del contrato, no código real de mensajería. Una sonda de consumidor invoca el doble sin modelo, DB ni WAHA; riesgo: confundir un resultado simulado con un envío real. |
| **I2 — Runtime real en memoria** | `AgentModule`, facade, grafo, perfiles, herramienta, validadores, cancelación y `MemorySaver` para pruebas. Cableado Nest y dependencias del workspace API; no activar consumidores ni tocar las facades de negocio. | Depende de I1. Revisión completa del comportamiento determinista y paridad de contrato sin servicios externos. Riesgos: timeouts que dejan resultados tardíos, input no confiable y defaults que activan integraciones. |
| **I3 — Persistencia, exclusión y recuperación** | Adaptador durable, provisión versionada, composición, exclusión aprobada y prueba con PostgreSQL real y dos procesos sucesivos. Verificar borrado de hilo y fallo seguro. Reconciliar documentación operativa y cerrar este plan en el último PR. | Depende de I2 y de las decisiones de persistencia, concurrencia y gobernanza. La provisión y el adaptador se revisan juntos; si no caben, separar primero la provisión aditiva sin habilitar el runtime durable. Riesgos: DDL de terceros, conexiones, migraciones concurrentes, pérdidas de conexión y reanudación de estado incompatible. |

**Entrega local:** preservar `nanonoir/agent` y la cadena original. Las copias de publicación, en orden, son `docs/118-agent-plan-reconciled`, `feat/118-agent-runtime-contract-reconciled`, `feat/118-agent-runtime-graph-reconciled`, `feat/118-agent-runtime-wiring-reconciled`, `feat/118-agent-checkpoint-provision-reconciled`, `feat/118-agent-runtime-checkpoints-reconciled`, `feat/118-agent-runtime-acceptance-reconciled`, `feat/118-agent-runtime-recovery-hardening-reconciled` y `feat/118-agent-recovery-input-verification`. Comparar cada rama con su predecesora para revisión y el acumulado con `develop`. Al autorizarse publicación, integrar solo en orden con revisión de equipo y verificar que tras retargetear cada siguiente rama a `develop` el diff no arrastra la unidad anterior (en particular si hubo squash). Objetivo 400 y tope 600 líneas manuales, incluidas pruebas; revisar aparte documentación y lockfile. Nada de esto autoriza publicación, merge, cierre remoto o archivo local del plan.

## Progreso

- [x] Explorar el carril, verificar la base y acordar grafo acotado y recuperación durable.
- [x] Redactar propuesta de implementación y verificación local.
- [x] Obtener aprobación local de ejecución y registrar TD-06 y TD-07.
- [x] I1: contrato y doble sin dependencias externas. Reviewer independiente: PASS; se reforzó el aislamiento y se eliminó la referencia compartida a fixtures. 17 pruebas focalizadas, lint, typecheck y formato correctos con Node 24.23.0.
- [x] Compatibilidad preliminar: `@langchain/langgraph` 1.7.7, `@langchain/langgraph-checkpoint-postgres` 1.2.0, `@langchain/core` 1.3.4, Zod 4.6.7 y `pg` 8.23.1; ESM, TypeScript NodeNext y prueba de saver con PostgreSQL 18 descartable (provisión repetida, lectura con pool nuevo y purga). No sustituye la prueba de reinicio de I3.
- [x] I2: grafo real y composición Nest en dos unidades (`feat/118-agent-runtime-graph` y `feat/118-agent-runtime-wiring`) para respetar el presupuesto. Revisión independiente con hallazgos: validar antes del checkpoint, entregar proyección segura al productor y no tratar el timeout como trabajo reanudable. Correcciones verificadas con 31 pruebas focalizadas, una E2E de arranque, lint, typecheck, build y formato; una prueba adicional del grafo confirma la reanudación por `null` sin repetir el modelo.
- [x] I3a: provisión aislada (`feat/118-agent-checkpoint-provision`). Prueba con PostgreSQL 18: provisión serializada y repetible, rol de ejecución con acceso limitado al esquema de estado y sin DDL, journal ni acceso a la tabla de negocio de prueba. Lint, typecheck y build pasaron. Revisión independiente: PASS; auditoría de permisos fuera del esquema y recuperación ante una provisión parcial quedan en el runbook. Sin conexión desde `AppModule`.
- [x] I3b: ejecutor durable con pool privado, claim local por hilo y barrera de escrituras. Un resultado terminal repetido no vuelve a crear borradores (ver [semántica de recuperación](#semántica-de-recuperación-i3)); el contrato de conciliación queda pendiente con mensajería. 34 pruebas focalizadas acumuladas, E2E de arranque, lint, typecheck, build y formato correctos.
- [x] I3c: PostgreSQL 18 descartable validó recuperación de un checkpoint `next: ['tool']` después del cierre del proceso A, desde proceso B con otro PID, grafo y pool nuevos. B proyectó la suma sin invocar al modelo. Se verificó control obsoleto, tres hilos en paralelo con barrera, rechazo de duplicados, purga aislada, cancelación y pérdida de conexión.
- [x] Corregir los hallazgos de la primera revisión I3b/I3c (`feat/118-agent-runtime-recovery-hardening`). PostgreSQL 18 confirmó el corte de A entre escrituras de tarea y checkpoint, la recuperación de B sin otra llamada al modelo, el corte de conexión durante ejecución y la sustitución de un pendiente obsoleto. Se corrigió también la identidad de un lote cuyo checkpoint solo contiene la entrada.
- [x] Revisión independiente de I3b/I3c sobre la base original: PASS. Se confirmaron las tres correcciones; el revisor también probó 72 combinaciones de retiro interrumpido en memoria sin reactivar el lote retirado.
- [x] Rebase de las unidades sobre `6d377cd`; preservación del respaldo original y validación de grafo Nest, mapeo HTTP y runner PG de INF-01. TD-06 y TD-07 siguen abiertos y no colisionan con `develop`.
- [x] Validar en PostgreSQL el corte con solo el checkpoint `source: 'input'`: A termina tras confirmar la entrada, B recupera el mismo lote con una sola llamada ficticia y un artefacto; un tenant distinto no puede reanudarlo y la redelivery terminal no repite el efecto.
- [x] Revisión independiente de la reconciliación: sin bloqueantes de código; observación documental corregida en este plan.
- [ ] Resolver coordinaciones de mensajería y plataforma, incluido INF-01, antes de activar consumidores reales.
- [ ] Obtener revisión y evidencia de aceptación; reconciliar documentación y cerrar el ExecPlan.

## Decisiones

**Aprobadas para el carril:** grafo ramificado sin bucles abiertos, herramienta ficticia sin efectos, `MemorySaver` para pruebas rápidas y recuperación durable tras reinicio con PostgreSQL 18 y `PostgresSaver` oficial. Esquema `agent_checkpoints`, pool independiente acotado, separación de credenciales y provisión explícita, versionada y serializada. Aislamiento en backend sin RLS. Un ejecutor durable activo, con exclusión solo por hilo, concurrencia entre hilos, drenaje antes de liberar y relevo sin solapamiento. El módulo no accede a tablas de negocio; el contexto no depende del modelo ni se usa un proveedor IA real.

**Pendientes:** coordinación del contrato y materialización de borradores con mensajería, historial de provisión con plataforma e INF-01 antes de activar escrituras durables con consumidores reales. Verificar compatibilidad efectiva de versiones. Según [DOC-03, propuesta](../../design-docs/governance.md), esquema y contrato compartido requieren coordinación (nivel 2). Elevar al equipo y registrar ADR si se cambia una invariante global. La aprobación del carril no sustituye acuerdos del equipo. No contactar integrantes ni modificar recursos remotos sin autorización.

### Persistencia y concurrencia aprobadas

Reutilizar PostgreSQL 18 con `@langchain/langgraph-checkpoint-postgres` detrás de infraestructura. Candidatos inspeccionados: `@langchain/langgraph` 1.7.7 y saver 1.2.0, con sus peers requeridos y `pg` declarado en el workspace si el código allí crea el pool. Confirmar versiones, tipos, compatibilidad con NodeNext y resolución de peers en I2/I3; no agregar SDKs de modelos. Los manifiestos y fuentes se consultaron, pero no se probaron instalados.

| Aspecto | Propuesta y condición |
|---|---|
| Esquema y ownership | Esquema privado candidato `agent_checkpoints`, sin FK ni acceso a tablas de negocio. El [DDL oficial de la versión candidata](https://raw.githubusercontent.com/langchain-ai/langgraphjs/%40langchain%2Flanggraph-checkpoint-postgres%401.2.0/libs/checkpoint-postgres/src/migrations.ts) separa historial del proveedor (`checkpoint_migrations`), fotos con vínculo al padre (`checkpoints`), valores serializados (`checkpoint_blobs`) y escrituras pendientes (`checkpoint_writes`). `agent` posee el estado, su versión y el adaptador; plataforma coordina provisión y permisos; mensajería conserva lote, conversación y control. |
| Provisión y recursos | Ejecutar `setup()` desde un paso local/de despliegue explícito, serializado, con versión fijada y credencial de migración. No DDL en bootstrap ni en cada réplica, ni copiar automáticamente SQL de terceros al journal de Drizzle. El historial del proveedor quedaría limitado a su esquema; acordar con plataforma esa separación y el orden del flujo, sin abrir una segunda cadena para el core. `setup()` no hace atómicos todos los pasos: verificar instalación limpia y repetida, y documentar recuperación de una provisión parcial antes de habilitar el adapter. Pool propio acotado y cerrado por Nest, rol de ejecución con DML solo sobre el esquema; sin acoplar al pool de negocio. Si no se admite historial separado, evaluar incorporar SQL fijado y su metadata a la cadena única con el responsable de database, o volver a comparar adaptadores. |
| Hilo y recuperación | Derivar una clave versionada e inequívoca de `(tenantId, conversationId)` desde contexto verificado. Nunca aceptar `thread_id`, `checkpoint_id` ni selección de un snapshot del modelo o de un cliente. Bajo la exclusión, distinguir lote nuevo, mismo lote pendiente y mismo lote terminado; un lote nuevo no pisa trabajo anterior pendiente, ni una redelivery terminal reejecuta solo por llegar otra vez. Revisar `batchId`, revisión actual, vigencia y versión antes de reanudar; falla segura si no coincide. Persistir sincrónicamente los pasos relevantes y probar un checkpoint intermedio confirmado; no confundir persistencia de pasos con aceptación durable de un lote ni con commit comercial. |
| Aislamiento y privacidad | El saver oficial no tiene columnas `tenant_id` ni RLS. La frontera es el backend: solo operaciones dirigidas a un hilo derivado, sin mostrar historial global ni aceptar IDs del modelo, con rol acotado al esquema. No equivale a aislamiento impuesto por SQL; si se exige esto, revisar la alternativa propia. Verificar minimización en estado, metadatos, escrituras pendientes y logs; no almacenar transcripciones ni credenciales como metadata. |
| Retención y purga | Sin TTL autónomo ni scheduler en #118; misma política de la conversación según CON-03 y flujo propietario de eliminación/anonimización. Exponer purga interna idempotente y acotada al hilo, después de bloquear nuevos runs y drenar los activos bajo la exclusión. `deleteThread` borra el estado completo del hilo, no borradores, backups ni datos del dominio. Probar aislamiento y que una reanudación sin estado no recree una conversación retirada; la prohibición persistente y el borrado coordinado de borradores corresponden al flujo dueño, no se declaran entregados. Antes de datos reales acordar retención y manejo de copias. |

### Semántica de recuperación (I3)

Se aplica después de validar el control y el plazo del lote recibido.

- **Pendiente:** `next` o `tasks` no vacíos. `next: []` no prueba que el hilo haya terminado. El mismo lote reanuda con `invoke(null)`; solo se conserva el cómputo cuyas escrituras quedaron guardadas, el resto se recalcula.
- **Terminado, mismo último lote:** `failed/unavailable` (`timeout` o `superseded` si así quedó registrado). El checkpoint no prueba que exista el artefacto y no se vuelve a crear. Un lote histórico, ya reemplazado por otro, sigue devolviendo `superseded`.
- **Pendiente abandonado:** plazo persistido vencido, control revocado o timeout registrado. Solo un `execute` de un lote nuevo lo cierra, bajo el mismo claim y marcado con el lote viejo, mediante `updateState(…, null, END)`: confirma las escrituras guardadas y descarta lo programado sin ejecutar nodos. No hay purga. Un pendiente vigente o de forma desconocida sigue bloqueando.

### Conciliación de `failed/unavailable` — propuesta para mensajería

Un checkpoint terminal no prueba que se materializó, conservó o entregó un artefacto. `failed/unavailable` tampoco distingue hoy un fallo previo a ejecutar de un resultado terminal no demostrable. Repetir automáticamente el lote o asignarle otro ID podría duplicar el borrador/handoff, retomar trabajo obsoleto o, en incrementos futuros, repetir un comando ya admitido.

- **Runtime:** informar incertidumbre sin acuñar IDs, recrear artefactos ni autorizar despacho. Reanudar solo trabajo identificable como pendiente, bajo el mismo lote y con autorización vigente. Un checkpoint no prueba una operación comercial ni el estado del transporte.
- **Mensajería:** conservar el claim del lote y conciliar contra su registro durable de borrador/resumen y control mediante una clave estable de tenant, conversación, lote y revisión. Si encuentra un artefacto válido, reutilizarlo por el circuito normal de dispatch, sin volver a ejecutar el runtime ni reenviar a ciegas. Si la revisión ya no es vigente, invalidar según CON-03.
- **Límite:** si no hay evidencia suficiente, no repetir `runBatch` a partir de `unavailable` por sí solo. Propuesta: consultas de conciliación acotadas, con máximo de intentos/ventana a acordar; si se agotan, registrar una situación de atención operativa y finalizar la redelivery automática, sin inventar una respuesta. Solo admitir una nueva ejecución de la misma identidad cuando exista evidencia positiva de trabajo pendiente o no iniciado y siga autorizado.
- **Acuerdo previo a consumidores reales:** quién registra y consulta la prueba del artefacto, clave/unicidad y durabilidad frente a una pérdida de respuesta, semántica de rechazo y destino operativo al agotar la conciliación. Acordar si basta la consulta del dueño o hace falta distinguir los casos en el contrato interno; no se añade ahora un enum, job, tabla ni política de reintentos.

### INF-01 sobre la base reconciliada

[PR #136](https://github.com/nanonoir/Agendoxa/pull/136) está mergeado en `bdddd7f` y aporta el mapeo HTTP 404/403/409 (incluido `resource_busy`); [PR #137](https://github.com/nanonoir/Agendoxa/pull/137) está mergeado en `6d377cd` y aporta el chequeo de ciclos y la composición en `TenantsModule`. [El issue #74](https://github.com/nanonoir/Agendoxa/issues/74) sigue abierto: [PR #138](https://github.com/nanonoir/Agendoxa/pull/138), que declara `Closes #74` y resuelve el criterio de operadores con ADR-0004, figura abierto y sin merge. Su propuesta cambia `apps/api/package.json` y `pnpm-lock.yaml`; reconciliar esos archivos si entra antes de publicar. Los PRs integrados no equivalen al cierre del issue.

El saver no ejecuta transacciones de negocio ni usa el runner de `TenantsModule`, Drizzle o el filtro HTTP; su rol, pool y esquema separados son compatibles con [REP-02](../../design-docs/rep-02-core-persistence.md). No se comprobó un acuerdo de plataforma que habilite escrituras durables en una instalación real con el gate general de #74. No bloquea este ensayo ni su publicación técnica; mantiene la activación real pendiente de coordinación de provisión, roles/permisos efectivos y conexiones, y de resolver cómo aplica el gate a esas escrituras.

**Concurrencia.** Un solo ejecutor durable activo, con exclusión por hilo compartida por ejecución, reanudación y purga. Lotes incompatibles del mismo hilo se rechazan sin sobrescribir estado; conversaciones distintas, incluso de tenants distintos, se ejecutan en paralelo. Cancelar y drenar los pasos y escrituras antes de liberar el hilo. El relevo empieza solo tras terminar el proceso anterior. No exponer el camino durable a consumidores reales en #118.

**Riesgos residuales aceptados para AGT-01:** [TD-06 y TD-07](../tech-debt-tracker.md). Revisar y aceptar explícitamente el riesgo de aislamiento dependiente del backend antes de incorporar clientes reales. Resolver coordinación entre ejecutores y escrituras obsoletas antes de habilitar múltiples instancias activas; el saver no cubre esa garantía. No se selecciona una solución en este incremento.

**Alternativas de almacenamiento.** Un saver propio en PostgreSQL/Drizzle permite imponer el alcance y el fencing dentro de cada consulta, pero obliga a implementar y mantener padres, versiones, blobs, escrituras pendientes y el protocolo de replay: no basta con una columna JSON. SQLite admite reinicio en un host, pero suma un archivo/volumen, backups y una dependencia nativa, sin resolver exclusión entre hosts. Memoria queda para pruebas, no como alternativa durable. No se justifica un servicio adicional.

## Validación

| Nivel | Evidencia de aceptación |
|---|---|
| Unitario y módulo Nest aislado, sin red/DB | Respuesta directa sin tool; propuesta válida ejecuta exactamente una vez la herramienta ficticia y proyecta su resultado; propuesta inválida (incluidos nombre no permitido, exceso y campos de identidad) no ejecuta; modelo lanza o tarda y produce fallback seguro con derivación, sin aceptar salida tardía. Configuración cambia de perfil sin editar el grafo; perfil inválido no llama ningún proveedor. |
| Contrato | Misma matriz de shapes, IDs opacos y semántica de `RuntimeOutcome` en la facade real y en el doble, sin igualar su implementación. Simular `superseded` con control obsoleto y comprobar que no entrega un borrador. Separar casos de respuesta preparada, derivación preparada y estado sin artefacto recuperable. |
| PostgreSQL 18 descartable | Proceso A guarda un checkpoint verificable en un paso intermedio, se detiene antes de finalizar y termina. Proceso B, con pool y grafo nuevos, recibe contexto validado para el mismo lote y reanuda los pasos pendientes sin reiniciar el lote ni usar memoria del proceso A. Probar aislamiento con dos conversaciones del mismo tenant y la misma identidad de conversación de prueba en tenants distintos. Rechazar contexto o revisión incompatible; no reanudar un checkpoint de otro hilo ni sobrescribirlo. |
| Concurrencia y eliminación | Con la propuesta de un ejecutor, barrera reproducible en una instancia: duplicado y lote distinto del mismo hilo no ejecutan en paralelo, hilos distintos progresan; timeout/cancelación y pérdida de DB no liberan el hilo mientras pueda escribir un paso anterior. Detener el proceso anterior antes de reanudar desde el siguiente. Comprobar que purga y ejecución no se pisan, ningún checkpoint histórico del hilo eliminado se recupera y otros hilos se conservan. Si se aprueba operación multirréplica, agregar prueba con dos procesos simultáneos y caída/pérdida del claim mientras el anterior aún intenta escribir. No acreditar esa garantía con el ensayo de un ejecutor. |

Evidencia local sobre `6d377cd`, Node 24.23.0 y pnpm 12.16.1: 56 unitarias/contractuales de AGT-01, 35 unitarias de grafo Nest y errores de plataforma, 9 E2E (arranque, errores y servicios públicos), lint, typecheck, build de API y dependencias, formato, `git diff --check`, instalación con lockfile congelado y `db:check`. PostgreSQL 18 en Compose: 8/8 de provisión y runtime y 10/10 del runner de plataforma. Bases hijas descartables, sin base de desarrollo, cambios de migración Drizzle ni procesos/pools pendientes. B conserva el cómputo si las escrituras se guardaron y solo ejecuta pasos no confirmados (una llamada al modelo cuando solo existe la entrada). AGT-04 separará calidad y costos del comportamiento determinista.

## Resultado final de implementación

Implementación y aceptación técnica locales, reconciliadas sobre `6d377cd`; no publicadas ni integradas. `AgentModule` usa memoria por defecto y `DurableAgentModule` solo se compone explícitamente en ensayos. Se verificó la recuperación desde una pausa limpia, desde escrituras de tarea sin checkpoint siguiente y desde un checkpoint que solo contiene la entrada. No quedan bloqueantes técnicos locales. La activación real sigue pendiente de coordinación con consumidores, aplicación de INF-01 y DoD del equipo. No archivar el plan ni cerrar el issue en la entrega local.
