# Functional Pilot — especificaciones propuestas

**Estado:** borrador para revisión; no cambia contratos ni autoriza ejecución. **Base:** `origin/develop` `bed261b0af3d829ad155da480e6791af6b1332da`. Alcance acordado: [PRD v1.1.0](../references/agendoxa-functional-pilot.md). Secuencia y evidencia: [ExecPlan](../exec-plans/active/functional-pilot.md).

Las especificaciones amplían criterios del piloto sin sustituir UC-03, [CON-02](api-contracts.md), [CON-03](integration-contracts.md), [Messaging OpenAPI](messaging-api.openapi.yaml) ni ADRs aceptados. El [roadmap](../references/roadmap.md) sigue vigente fuera de este corte. Los ExecPlans AGT/MSG/OPS describen hitos históricos: para decidir qué reutilizar, verificar el punto de composición y su prueba en el SHA, no el estado del ticket. D9 cambia la política para Onflowlabs; D13 define un gate de **evaluación**, no declara OPS-03 o la preparación comercial completos. Registrar los cambios compartidos y decisiones correspondientes mediante [DOC-03](governance.md).

## Mapa de entrega

| PRD / SPEC | Existe en la base | Requiere integración | Desarrollo nuevo o ajuste focalizado |
|---|---|---|---|
| RF-01–04 / 01 | Landing y flags, consola, CRM autenticado, seed idempotente de demo | Onboarding de Onflowlabs; datos de operación y acceso evaluador | Perfil de carga sin impacto y límites por datos dentro del tenant |
| RF-05 / 02 | API real de conexiones, QR, pausa, retiro y controles; UI mock | Sustituir adapter de ejecución y exponer acciones autorizadas | Estados del QR y estados operativos no cubiertos; paridad RBAC |
| RF-06 / 03 | WAHA/GOWS fijado por digest, ingreso y despacho durable; evidencia técnica histórica | Config real, sesión autorizada y comprobación del candidato | Solo correcciones de brechas demostradas en ciclo de conexión y recuperación |
| RF-07–08 / 04 | Adaptador Groq, LangGraph, saver PostgreSQL, presupuesto y compuertas de admisión | Configuración productiva explícita y aprovisionamiento durable | Autorizar Onflowlabs en producción, negar fallback y cerrar mutaciones por defecto |
| RF-13 / 05 | Compose, imágenes, roles, backup/restore y rollback básico | Configuración, ensayos y evidencia de operación | Orden de corte, abortos verificables y respaldo diario conforme a D13 |
| RF-09/12 / 06 | Lecturas y HOLD/confirmación en composición; cancelación/reprogramación base; proyector y consulta de avisos | Adaptar cambios conversacionales y conectar fuente durable | Completar las piezas faltantes de autoridad/confirmación/recovery y consulta CRM |
| RF-10–11 / 07 | API de inbox, manual send, takeover/handback y detección nativa | Cablear UI y controles con permisos reales | Bandeja y estados de despacho; auditoría faltante en flujos críticos |
| Aceptación / 08 | Suites reales en PG, pruebas de UI, evidencias técnicas WAHA/D7 | F7 local + revisiones y checks + smoke manual productivo | Guion trazable, evidencia por caso y matriz de revalidación |

## SPEC-01 — Onflowlabs, dataset y acceso de evaluación · Etapa 1

- **Reusar** la [consola de operador](../references/operator-console-runbook.md) para alta y credenciales; CRM para configuración real. No ejecutar `db:seed` ni `db:demo-tenant` general sobre Onflowlabs. [El seed existente](../references/demo-tenant.md) crea calendario, catálogo, datos y claims futuros; su limpieza no puede borrar reservas, claims ni eventos (`packages/database/drizzle/0001_occupancy-history.sql`).
- **Propuesta base:** extraer/reusar identificadores deterministas, transacción, bloqueo, reglas e invariantes del seed. Crear un perfil identificable de evaluación que no modifique configuración comercial: clientes ficticios y reservas históricas terminales con razones y claims válidos, sin claims futuros, bloqueos, trabajos, mensajes ni enlaces a identidades reales. Usar servicios/recursos existentes solo si se pueden referenciar legítimamente para el histórico y no se falsean métricas comerciales. Si faltan precondiciones, abortar sin escrituras; no inventar configuración comercial. Las métricas de evaluación salen de las consultas existentes; no agregar un dashboard.
- **Separación dentro del tenant:** un rol por sí solo no filtra filas. Diseñar un alcance explícito de evaluación en autoridad/consultas/comandos, aplicado también a estadísticas, agenda, IDs directos y acciones, no solo al menú. Las vistas comerciales excluyen el dataset; las de evaluación no muestran registros privados. Identidad de evaluación nominada o revocable, sin privilegios sensibles ni credenciales públicas. Deshabilitar los enlaces/identidades cuando termine; retirar visibilidad y conservar historial inmutable. Tramitar datos personales por el procedimiento aprobado, no por rollback global.
- **Escrituras de evaluación — decisión T1.** El dataset histórico no habilita por sí solo probar escrituras. Si se autorizan reservas ficticias, limitar a recursos/ventanas inequívocamente excluidos de la disponibilidad comercial y del agente, clientes sintéticos y acciones permitidas. Si el flujo de contacto real de Onflowlabs recibe un mensaje autorizado, eso no convierte el dataset en fuente de destinatarios. Ninguna acción identificada como simulada debe emitir tráfico externo. No habilitar un modo de escritura hasta probar estas fronteras; una prueba real por WhatsApp usa cuentas autorizadas y el circuito comercial marcado como tal.
- **Aceptación:** dos ejecuciones de igual edición no duplican ni modifican configuración; testigo de agenda/slots comerciales idénticos antes y después; cero envíos, trabajos de notificación o efectos comerciales ficticios; accesos negativos por lista, ID directo, agregado y comando; revocación y retiro sin borrado. Probar actor operativo/actor evaluador con registros de ambos tipos en un mismo tenant y datos ajenos en un segundo tenant **de prueba local**, no desplegado.

## SPEC-02 — Configuración real de WhatsApp · Etapa 1

Usar controladores y schemas de MSG-04/07; cambiar solo el camino productivo de `settings/whatsapp` y conservar el mock en tests. Propagar sesión, CSRF, `Origin` e idempotencia según contratos. Alinear capacidades de Mensajería con Identity sin ampliar acceso del evaluador. Renderizar QR temporal sin cache ni logs con contenido sensible; reflejar expiración, carga, error de proveedor y estados tras recarga. Distinguir pausa, pérdida del enlace, reanudación, retiro y cierre de sesión WAHA; cotejar qué hace `retire` de extremo a extremo antes de ofrecer «cerrar sesión». Si no hay contrato para una operación de proveedor separada, resolver T3 sin duplicar lifecycle.

**Aceptación:** navegación real, lectura, alta y comandos con sesión; conexión acertada queda reflejada en el CRM; perfil sin autorización no accede por URL ni API; QR expirado y desconexión no fingen éxito. Vinculación real solo con Nahuel en F7/smoke.

## SPEC-03 — Runtime WAHA/GOWS · Etapa 1

Reusar el [adaptador y calificación MSG-03](../references/waha-gows-qualification-report.md), Compose privado, validación de webhook, pg-boss e idempotencia. Configurar el digest aprobado, sin conexión pública de control; respuestas por la conexión original, con scope y sin fallback automático (ADR-0002/0003). El historial de calificación no reemplaza la evidencia de la configuración final.

**Aceptación:** validar firma y atribución de ingreso y reentrega; confirmar una sola admisión/respuesta aplicable, enlaces y recursos correctos, pausa/desconexión y recuperación sin reenvío ante incertidumbre. En F7, distinguir respuesta manual desde CRM del mensaje nativo enviado desde el teléfono y verificar detección con las cuentas autorizadas; no generar tráfico como parte de los seeds.

## SPEC-04 — LangGraph y Groq productivos · Etapa 1

Reusar `agent-model-config.ts`, el adaptador Groq, la composición de Mensajería, presupuesto y saver PostgreSQL. Autorizar Onflowlabs por identidad de tenant verificada, no por slug hardcodeado ni input del modelo. Mantener `NODE_ENV=production`; separar evaluación sintética local de autorización productiva. Rechazar habilitación si falta proveedor real, modelo aprobado, credencial, autorización o checkpoint PostgreSQL operativo; no caer a `fake`, `MemorySaver` u otro proveedor. Mantener IA/mutaciones apagadas por defecto; no bloquear atención manual por un fallo del modelo. Para un proveedor agotado o indisponible: no prometer éxito, usar el mecanismo de error/handoff vigente, no repetir efectos inciertos y permitir pausa operativa.

**Propuesta T2:** evaluar como baseline `openai/gpt-oss-20b` con perfil `dialogue` y configuración del [checklist AGT-04](../exec-plans/active/agt-04-whatsapp-manual-checklist.md); validar disponibilidad y límites del plan comercial antes de fijarlos. Reusar como punto de partida el límite documentado de USD 15/tenant/mes y los umbrales de [AGT-04](../exec-plans/active/agt-04-agent-qualification.md), no asumir que tarifa, cuota o contabilización estimada equivalen a un tope efectivo de facturación de Groq. Fijar presupuesto, topes de peticiones/tokens, timeout, política ante agotamiento, datos permitidos y retención/tratamiento del proveedor. No exportar credenciales, textos innecesarios ni datos de identidad ajenos a la tarea.

**Aceptación:** matriz de configuración positiva y negativa; un tenant no autorizado no llama al proveedor; restart recupera contexto sin repetir comandos; cuotas y fallos derivan sin éxito ficticio. Evidencia de calidad D7 no se presenta como F7 y las suites ordinarias no consumen Groq.

## SPEC-05 — Despliegue, seguridad y recuperación · Etapa 1

Reusar [runbook](../references/deployment-runbook.md), imágenes por SHA, Compose, roles, Tunnel y scripts. Corregir `deploy.sh:43–56`: impedir nuevas escrituras, detener y verificar todos los escritores, tomar backup de corte y solo después migrar; ante cualquier fallo, abortar y dejar un estado recuperable. Verificar permisos efectivos, HTTPS y mismo origen, rutas internas, secretos fuera de logs, PG y jobs listos para una operación real (no solo `/health`), rollback compatible y pasos de recuperación del intercambio de bases/ACL.

**Aceptación:** fallo de detención no toma un backup de corte inválido ni migra; dump restaurado en una base aislada con datos y permisos testigo; backup diario con evidencia y medición de RPO/RTO de D13. Nahuel documenta manual de incidentes, pausa del agente, retención y eliminación manual auditable (DAT-01); preservar las obligaciones de privacidad y el estado de revisión de BR-DAT-05/P-32. No incorporar observabilidad avanzada. T4 fija destino, protección, retención y verificación manual del respaldo y qué desvío medido requiere un nuevo GO.

## SPEC-06 — Cambios de reservas y avisos · Etapa 2

Reusar RES-04a, AGT-02/03a/03b, proyector y consulta NOT-01. Conectar en producción la preparación, confirmación, admisión, cancelación y reprogramación con prueba fresca, scope en ambos extremos, idempotencia y preservación atómica del turno ante conflicto. No ignorar la política de seña. Cambiar la fuente `null` de `OperationNoticeConnector` por resultados confirmados durables; mantener propietario y proyector separados conforme a CON-03. Exponer la consulta autorizada en CRM; probar la tabla de casos de RF-12, recuperación, repetición y despacho fallido/suprimido. T5: documentar el corte más pequeño que preserve esas garantías antes de introducir schema o intermediarios adicionales.

**Reprogramación CRM (D12):** el `BookingRescheduleController` ya aplica permisos e idempotencia. Hay UI de ciclo de vida y selección de slots para alta, pero no se verificó formulario reutilizable completo de cambio (destino válido excluyendo el turno, causa, aceptación tardía, idempotencia y conflicto). Estimar con una inspección focalizada de `booking-lifecycle-*` y `booking-create-form.tsx`; incluirla solo si puede ser una extensión pequeña y no demora la operación WhatsApp. Si no, registrar la decisión como diferida sin afectar F7.

## SPEC-07 — Bandeja, envío y control humano · Etapa 2

Integrar inbox, historial paginado, envío manual, estado de despacho, takeover/handback y controles de Mensajería vía sus APIs. Mostrar estado de intervención nativa y del CRM sin confundirlos, y respetar reglas de ambigüedad existentes. No sustituir los controles backend por visibilidad de botones. Resolver el escritor de auditoría `Noop` donde falte evidencia exigida, sin construir una interfaz integral de auditoría. **Aceptación:** permisos y aislamiento, error/estado incierto sin repetición, operador autorizado toma y devuelve control, comandos ya admitidos se recuperan una sola vez y respuestas suprimidas no reaparecen.

## SPEC-08 — F7 local, promoción y activación · Etapa 2 / salida

Usar [F7](../exec-plans/active/agt-04-whatsapp-manual-checklist.md) como punto de partida y distinguir su histórico de evaluación sintética de la autorización D9. Ejecutar el escenario del PRD completo con ambas mutaciones de cambio por separado y negativos de scope, cuotas/fallos, duplicación, reapertura, pausa y recuperación. Guardar prueba por caso vinculada a SHA, digest WAHA, modelo, esquema y configuración no secreta; sin mensajes de clientes en los artefactos. Después de la aprobación local seguir D11, sin otro staging desplegado ni repetición íntegra; mapear cada diferencia de release a pruebas afectadas. El smoke manual productivo precede a la activación, con acceso controlado; no comunica GO comercial a la barbería.

## Decisiones técnicas para revisión

| ID | Qué debe confirmar Nahuel | No se reabre |
|---|---|---|
| **T1** | Operaciones exactas y personas autorizadas como evaluadores, alcance de escrituras simuladas, separación propuesta y retiro. Recomendación: histórico sin ocupación como base; sumar escrituras acotadas solo con separación verificable de recursos y destinatarios. | Un tenant productivo, ninguna instalación adicional, sin borrado de historial. |
| **T2** | Modelo/perfil y plan de Groq, topes, tratamiento de datos y verificación del presupuesto; documentar la autorización técnica mediante gobernanza. | Groq para Onflowlabs y uso de `NODE_ENV=production`. |
| **T3** | Número/cuentas autorizados para F7 local versus producción, secuencia de vinculación y retiro/cierre de sesión para evitar afectar una vinculación existente. | F7 solo local y participación manual del responsable. |
| **T4** | Destino/retención/cifrado de backups, política de retención operativa, responsable de lectura manual (Nahuel) y tratamiento de desvíos de RPO/RTO. | Mínimo D13, sin observabilidad avanzada. |
| **T5** | Solo si hay cambio de contrato o schema compartido para resultados/avisos, revisar el diseño mínimo con los afectados antes de aprobarlo. | Un aviso durable por éxito automático y semántica ADR-0003. |

La estimación de reprogramación CRM es un punto de revisión de esfuerzo, no una condición previa del resto del piloto. No hay aprobación implícita para contactar proveedores, vincular un número, promover ni desplegar.
