# ExecPlan — Functional Pilot de Agendoxa

**Estado:** planificación general cerrada (D15–D18A); **ejecución en pausa por la última indicación de Nahuel**. No iniciar implementación hasta nueva instrucción. **Base de diagnóstico:** `bed261b0af3d829ad155da480e6791af6b1332da` (`origin/develop`). **Dueño:** Nahuel. **Objetivo inmediato:** evaluación de Devlights en Onflowlabs, sin señas.

Superar el [PRD v1.2.0](../../references/agendoxa-functional-pilot.md) con Web → API → PostgreSQL y WhatsApp → WAHA → Mensajería → LangGraph/Groq → dominio → PostgreSQL → CRM, sin simulación en producción. La salida exige F7 local, promoción revisada, comprobación manual productiva y aprobación de apertura. Este plan no sustituye la [matriz de operaciones](../../references/agendoxa-functional-pilot.md#matriz-mínima-por-canal-d12) ni aprueba cambios a contratos.

## Contexto y alcance

- Reusar consola, seed de demo como referencia, endpoints de Identity/Catalog/Bookings/Messaging, adaptador WAHA, jobs, runtime LangGraph/checkpoints, proyector NOT-01 e infraestructura existente. La matriz de brechas en las especificaciones separa integrado, por integrar y nuevo.
- Fuera de alcance: finanzas, recordatorios, walk-ins específicos, nuevo proveedor WhatsApp, nuevo tenant de demo productivo, otra instalación para evaluadores y observabilidad avanzada. Reprogramación CRM solo si el análisis de reuso la justifica. No introducir reglas exclusivas de Onflowlabs en dominio ni copiar contratos.
- D15–D18A cierran las decisiones técnicas de planificación de la etapa 1. La última indicación pausa su ejecución. Al levantar la pausa, el alcance de arranque será **solo SPEC-01 a SPEC-05**, sin iniciar SPEC-06/07, promover ni desplegar. Las decisiones compartidas y el traspaso de carriles siguen la [contribución](../../../CONTRIBUTING.md) y la [gobernanza](../../design-docs/governance.md); el acuerdo de producto no ratifica otros documentos.

## Ruta más corta

Un único worktree aislado y entregas incrementales en ramas/PRs revisables cuando correspondan. Se pueden preparar commits y PRs encadenados para revisión, **sin integrar el piloto a `develop` antes de F7**. Encadenar solo lo que comparte contratos o gates; no hacer un PR monolítico ni esperar al dataset para comenzar validaciones de infraestructura o UI. Los pasos de F7 local y entorno productivo no se solapan.

| Corte | Trabajo concreto y dependencias | Criterio de salida y pruebas previstas |
|---|---|---|
| **0 · Pausa** | Registrar D15–D18A y esperar nueva instrucción. Confirmar la base remota al reanudar. Reprogramación CRM no condiciona el arranque. | Planificación actualizada; ninguna implementación ni operación externa en este corte. |
| **1A · Seguridad y runtime** · SPEC-04/05 | Configurar el mismo modelo aprobado en D16, compuertas API y roles/checkpoints. Corregir el orden de corte y preparar cron/retención local de D17. No ejecutar sobre producción. | Config válida e inválida y restart durable; modelo sin cambios; aborto si no se pueden detener escritores; backup privado, restore aislado, rollback y RPO/RTO medidos. |
| **1B · Aprovisionamiento y dataset** · SPEC-01 | Reusar consola, RBAC y seed adaptado en PG local con las dos cuentas y prohibiciones de D15. Aprovisionar credenciales fuera del código; no ejecutar el seed general en producción. | Rerun idempotente; historial inmutable; slots reales intactos; cero envíos ficticios; pruebas negativas de bypass y protección del Admin. |
| **1C · Conexiones y canal** · SPEC-02/03 | Integrar UI y API real, alinear controles con 1A, y preparar Compose/digest y el traspaso local/productivo de D17. No vincular sin Nahuel. | Playwright contra API+PG y control de permisos/QR/estados; webhook y jobs focalizados. Vinculación coordinada con Nahuel, sin consumidores simultáneos. |
| **2A · Reservas y avisos** · SPEC-06 | Completar cancelación/reprogramación conversacional con admisión y recuperación; conectar fuente durable y consulta. Depende de 1A para apertura de mutaciones, no para pruebas locales deterministas. Consumir los contratos CRM existentes; solo RFC/ADR si lo exige gobernanza. | PG y contratos: prueba fresca, scope, éxito/fracaso, origen intacto, sin seña omitida, uno o cero avisos según caso y recuperación aunque se suprima WhatsApp. UI autorizada visualiza avisos reales. |
| **2B · Bandeja y control** · SPEC-07 | En paralelo a 2A sobre contratos existentes; reutilizar 1C para sesión/permiso. UI de conversaciones y acción manual, takeover/handback y auditoría crítica verificable. | Navegador y PG: envío por conexión correcta, doble evento y resultado incierto, exclusión de evaluador, intervención y handback, sin revivir respuestas, comandos admitidos recuperables. |
| **2C · Validación integral** · SPEC-08 | Cerrar 1A–2B, congelar candidato documentado y terminar las pruebas automatizadas. F7 completa solo local con servicios reales y participación manual según D17. | Acta F7 por caso: SHA, esquema, imágenes, perfil de modelo/digest, resultado, evidencia sanitizada; ambos cambios de turno, negativos y reinicio. No integrar un candidato con falla P0. |
| **Salida · D11** | Solo tras F7: integrar a `develop`, promover `staging`, luego `main` con PRs/revisiones/checks. No desplegar staging adicional. Repetir checks afectados por diferencias relevantes. **Desplegar y activar son autorizaciones posteriores separadas.** | Nahuel valida el entorno productivo efectivo y hace smoke manual controlado antes de activar la evaluación. El ofrecimiento comercial del 15/12 no altera esta secuencia. |

## Validación y participación manual

- **Automatizada por corte:** lint/typecheck del workspace afectado, unitarias de políticas y contratos, integración focalizada con PostgreSQL descartable, HTTP E2E y navegador con API real donde existan pantallas. Correr un caso negativo de aislamiento además del caso feliz. Reusar la evidencia previa solo si conserva SHA/configuración o se justifica el delta. En promociones exigir `quality` y `database-integration` y adjuntar evidencia de UI/F7 fuera de CI.
- **F7 local:** Nahuel coordina la vinculación de Onflowlabs, escanea el QR, envía desde su WhatsApp personal y coteja las respuestas. No procesar los mismos mensajes desde local y producción a la vez. Validar persistencia conjunta en PG y CRM, aviso durable, intervención nativa por separado, repetición del evento y reinicio. No exponer secretos ni contenido real en la evidencia. Registrar estado y traspaso de sesiones.
- **Salida productiva:** Nahuel comprueba TLS, roles, respaldo, estado del canal, pausado inicial y credenciales; con autorización separada vincula o verifica el número, comprueba flujos mínimos y control humano desde el celular. Las mutaciones de prueba se acotan a la comprobación autorizada; no abrir a evaluadores hasta registrar su aprobación. Si cambia el candidato, revalidar el tramo afectado (por ejemplo, modelo/prompt → comportamiento del agente; digest WAHA → sesión/ingreso/despacho; migración → datos, permisos y restore).

## Progreso y decisiones

- [x] Reconciliación documental con `origin/develop`; PRD y propuestas preparados para revisión.
- [x] Planificación general cerrada y decisiones D15–D18A registradas.
- [ ] Recibir instrucción para levantar la pausa antes de implementar.
- [ ] Etapa 1, validaciones y evidencia.
- [ ] Etapa 2, F7 local y entrega revisada.
- [ ] Registro del seguimiento de promoción y activación en el lugar operativo acordado según `docs/PLANS.md`; no mantener el ExecPlan abierto solo para acciones posteriores al merge.

**Resultados y cierre:** todavía no hay implementación ni evidencia nueva de ejecución. Registrar por corte comandos y resultados reales, desviaciones, riesgos residuales y enlaces. Antes de cerrar, añadir resultado, mover el mismo plan según [PLANS](../../PLANS.md) y dejar la promoción/activación posterior trazada por separado.
