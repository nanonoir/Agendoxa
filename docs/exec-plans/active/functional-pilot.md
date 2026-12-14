# ExecPlan — Functional Pilot de Agendoxa

**Estado:** propuesta para revisión de Nahuel; ejecución detenida. **Base de diagnóstico:** `bed261b0af3d829ad155da480e6791af6b1332da` (`origin/develop`). **Dueño:** Nahuel. **Objetivo inmediato:** evaluación de Devlights en Onflowlabs, sin señas.

Superar el [PRD v1.1.0](../../references/agendoxa-functional-pilot.md) con Web → API → PostgreSQL y WhatsApp → WAHA → Mensajería → LangGraph/Groq → dominio → PostgreSQL → CRM, sin simulación en producción. La salida exige F7 local, promoción revisada, comprobación manual productiva y aprobación de apertura. Este plan no sustituye la [matriz de operaciones](../../references/agendoxa-functional-pilot.md#matriz-mínima-por-canal-d12) ni aprueba las [ocho especificaciones propuestas](../../design-docs/functional-pilot-specifications.md).

## Contexto y alcance

- Reusar consola, seed de demo como referencia, endpoints de Identity/Catalog/Bookings/Messaging, adaptador WAHA, jobs, runtime LangGraph/checkpoints, proyector NOT-01 e infraestructura existente. La matriz de brechas en las especificaciones separa integrado, por integrar y nuevo.
- Fuera de alcance: finanzas, recordatorios, walk-ins específicos, nuevo proveedor WhatsApp, nuevo tenant de demo productivo, otra instalación para evaluadores y observabilidad avanzada. Reprogramación CRM solo si el análisis de reuso la justifica. No introducir reglas exclusivas de Onflowlabs en dominio ni copiar contratos.
- Resolver T1–T4 en los cortes afectados; T5 se activa solo si hay cambio transversal. Las aprobaciones D9–D14 están en el PRD. Las decisiones compartidas y el traspaso de carriles se registrarán por el flujo de [contribución](../../../CONTRIBUTING.md) y [gobernanza](../../design-docs/governance.md), sin asumir que el acuerdo de producto ratifica otros documentos.

## Ruta más corta

Un único worktree aislado y entregas incrementales en ramas/PRs revisables cuando correspondan. Se pueden preparar commits y PRs encadenados para revisión, **sin integrar el piloto a `develop` antes de F7**. Encadenar solo lo que comparte contratos o gates; no hacer un PR monolítico ni esperar al dataset para comenzar validaciones de infraestructura o UI. Los pasos de F7 local y entorno productivo no se solapan.

| Corte | Trabajo concreto y dependencias | Criterio de salida y pruebas previstas |
|---|---|---|
| **0 · Revisión** | Revisar este plan, fijar T1–T4 según dependencias y coordinar titularidad. Confirmar la base remota antes de implementar. Estimar reprogramación CRM sin comprometerla. | Revisión explícita del plan; ningún servicio ni mutación externa antes de autorización. |
| **1A · Seguridad y runtime** · SPEC-04/05 | En paralelo: compuertas API y roles/checkpoints; hot path de deploy y recuperación aislada. El ensayo de Groq real espera T2 y el permiso de uso de la cuenta; se pueden usar dobles en tests. No ejecutar scripts sobre producción. | Casos de config válida e inválida y restart durable; PG con roles separados; prueba de aborto si no se pueden detener escritores; restore aislado y ensayo rollback con medición. |
| **1B · Aprovisionamiento y dataset** · SPEC-01 | Implementar el perfil mínimo y su aislamiento sobre PG local después de T1; reusar consola, transacción e invariantes, no ejecutar seed general en producción. La habilitación del acceso de terceros depende de 1A y de esta aceptación. | Rerun idempotente; historial inmutable; slots, estadísticas e identidad comercial intactos; cero emisiones por datos ficticios; controles de acceso y revocación verificados. |
| **1C · Conexiones y canal** · SPEC-02/03 | En paralelo a 1A/1B, integrar UI con API real de conexión y controles. Fijar diferencias de contrato y red/roles con 1A. No vincular el número operativo; preparar Compose/digest y el procedimiento para T3. | Playwright contra API+PG para acciones, permisos, QR y estados controlados; integración focalizada de webhook, jobs y despacho. Validar vinculación real en F7 con Nahuel. |
| **2A · Reservas y avisos** · SPEC-06 | Completar cancelación/reprogramación conversacional con admisión y recuperación; conectar fuente durable y consulta. Depende de 1A para apertura de mutaciones, no para pruebas locales deterministas. Consumir los contratos CRM existentes; solo RFC/ADR si lo exige gobernanza. | PG y contratos: prueba fresca, scope, éxito/fracaso, origen intacto, sin seña omitida, uno o cero avisos según caso y recuperación aunque se suprima WhatsApp. UI autorizada visualiza avisos reales. |
| **2B · Bandeja y control** · SPEC-07 | En paralelo a 2A sobre contratos existentes; reutilizar 1C para sesión/permiso. UI de conversaciones y acción manual, takeover/handback y auditoría crítica verificable. | Navegador y PG: envío por conexión correcta, doble evento y resultado incierto, exclusión de evaluador, intervención y handback, sin revivir respuestas, comandos admitidos recuperables. |
| **2C · Validación integral** · SPEC-08 | Cerrar 1A–2B, congelar candidato documentado y terminar las pruebas automatizadas. F7 completa solo local con servicios reales; requiere T3 y participación manual. | Acta F7 por caso: SHA, esquema, imágenes, perfil de modelo/digest, resultado, evidencia sanitizada; ambos cambios de turno, negativos y reinicio. No integrar un candidato con falla P0. |
| **Salida · D11** | Solo tras F7: integrar a `develop`, promover `staging`, luego `main` con PRs/revisiones/checks. No desplegar staging adicional. Repetir checks afectados por diferencias relevantes. **Desplegar y activar son autorizaciones posteriores separadas.** | Nahuel valida el entorno productivo efectivo y hace smoke manual controlado antes de activar la evaluación. El ofrecimiento comercial del 15/12 no altera esta secuencia. |

## Validación y participación manual

- **Automatizada por corte:** lint/typecheck del workspace afectado, unitarias de políticas y contratos, integración focalizada con PostgreSQL descartable, HTTP E2E y navegador con API real donde existan pantallas. Correr un caso negativo de aislamiento además del caso feliz. Reusar la evidencia previa solo si conserva SHA/configuración o se justifica el delta. En promociones exigir `quality` y `database-integration` y adjuntar evidencia de UI/F7 fuera de CI.
- **F7 local:** Nahuel autoriza las cuentas, escanea QR, envía mensajes y coteja las respuestas en el teléfono. No usar sesión de un número operativo sin confirmar T3. Validar persistencia conjunta en PG y CRM, aviso durable, intervención nativa por separado, repetición del evento y reinicio. No exponer secretos ni contenido real en la evidencia. Terminar documentando el estado y las sesiones de prueba.
- **Salida productiva:** Nahuel comprueba TLS, roles, respaldo, estado del canal, pausado inicial y credenciales; con autorización separada vincula o verifica el número, comprueba flujos mínimos y control humano desde el celular. Las mutaciones de prueba se acotan a la comprobación autorizada; no abrir a evaluadores hasta registrar su aprobación. Si cambia el candidato, revalidar el tramo afectado (por ejemplo, modelo/prompt → comportamiento del agente; digest WAHA → sesión/ingreso/despacho; migración → datos, permisos y restore).

## Progreso y decisiones

- [x] Reconciliación documental con `origin/develop`; PRD y propuestas preparados para revisión.
- [ ] Revisión del plan y cierre de T1–T4 según el corte.
- [ ] Etapa 1, validaciones y evidencia.
- [ ] Etapa 2, F7 local y entrega revisada.
- [ ] Registro del seguimiento de promoción y activación en el lugar operativo acordado según `docs/PLANS.md`; no mantener el ExecPlan abierto solo para acciones posteriores al merge.

**Resultados y cierre:** todavía no hay implementación ni evidencia nueva de ejecución. Registrar por corte comandos y resultados reales, desviaciones, riesgos residuales y enlaces. Antes de cerrar, añadir resultado, mover el mismo plan según [PLANS](../../PLANS.md) y dejar la promoción/activación posterior trazada por separado.
