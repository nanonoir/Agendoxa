# AGT-04 — Proveedores, costos, seguridad y calificación

**Estado:** F4/F6 parciales y F7 pendiente; base `origin/develop` `97c0d0b`. Ninguna credencial, llamada externa ni ejecución paga autorizada por este plan.

## Objetivo y contexto

Completar [#122](https://github.com/nanonoir/Agendoxa/issues/122) con [AGT-01](../completed/agt-01-langgraph-runtime.md), [AGT-02](agt-02-authorized-agent-tools.md) y [AGT-03a](agt-03a-conversational-booking.md); incluir regresiones del alcance [AGT-03b](agt-03b-conversational-booking-changes.md) en la aceptación integral. Entregar evidencia reproducible a [OPS-03 #128](https://github.com/nanonoir/Agendoxa/issues/128) sin registrar conversaciones completas ni datos sensibles.

## Decisiones D6–D7

- Un `ModelPort` propio con `ScriptedModel`, adaptadores `@langchain/groq` y `@langchain/openai`, configuración global del backend, sin selector CRM, Gemini ni fallback. Groq GPT-OSS 20B Low solo para desarrollo y evaluaciones ficticias; separar rutas/credenciales y rechazar lotes no sintéticos antes de llamar. GPT-6 Luna Low para calificación final y producción con OpenAI Responses API y `store: false`. Confirmar IDs, capacidades, precios y condiciones efectivos con documentación de versión y cuenta antes de consumo; si no coinciden, mantener deshabilitado, no sustituir modelo. No se adopta ni modifica el diseño separado de screening de comprobantes.
- Presupuesto de ejecución compartido con el grafo: un único reintento controlado por ejecución ante fallo transitorio, solo con tiempo y costo disponibles; sin reintentar rechazo de negocio ni repetir herramientas. Separar fallos del proveedor, salidas inválidas y resultados de negocio inciertos. Tras fallo no recuperable, derivación real de I11 o salida cerrada sin afirmar que se tomó la conversación.
- USD **15/tenant/mes** para nuevas llamadas; alerta idempotente al **80%** y bloqueo seguro al agotarse, sin impedir intervención humana ni conciliación ya admitida. Reservar costo antes de cada intento, con límite de entrada/salida y control concurrente durable; liquidar con uso reportado y tratar uso desconocido conservadoramente hasta conciliar. Propuesta operativa: mes calendario UTC, valores monetarios exactos y precio por versión de modelo. El corte prueba el agregado y la señal para OPS-03, no crea un sistema de facturación ni infraestructura nueva.
- Métricas por tenant: intentos/uso, latencia, costo estimado, reintentos, derivación, cuota y resultados agregados. Sin textos, prompts, argumentos crudos, IDs de clientes/conversaciones/operaciones, teléfonos, secretos ni trazas de SDK con contenido. Documentar dimensión tenant, acceso a métricas y versión de tarifa/estimación con OPS-03. `store: false` por sí solo no acredita cumplimiento de privacidad.

## Ejecución y criterios

| Fase y rama local propuesta | Base funcional | Entrega verificable |
|---|---|---|
| F4 `feat/122-model-adapters` | Puerto/estado del grafo F3; se puede preparar con transporte falso | ModelPort, configuración cerrada, prompts versionados, validación de salidas y adaptadores probados sin red; política sintético/real, timeout y retry único bajo el mismo límite del run. Sin activación antes de F6/F7. |
| F6 `feat/122-tenant-ai-budget` | ModelPort | Métricas/alertas y presupuesto durable: carreras cerca de 80/100%, reinicio, nuevos meses, fallos y uso indeterminado, separación de tenants; no se llama al proveedor sin reserva y no se persiste contenido de conversaciones. |
| F6 `test/122-agent-evaluation` | Contratos del grafo, reusa fixtures #119–#121 | 50 escenarios deterministas versionados, ejecutables sin red con `ScriptedModel`, semilla y reporte reproducible. Incluir consulta/reserva/cambios, inyección, fuga cross-tenant, autorización, expiración y carreras/reintentos/supresión; cubrir derivaciones obligatorias. Adaptadores reales usan la misma rúbrica con datos ficticios. |
| F7 `test/122-lane-c-acceptance` | Cortes reales, build revisado y gates abajo | Integración PostgreSQL y revisión independiente, posterior calificación autorizada con Luna y WhatsApp manual antes del piloto. Registrar modelo/cuenta o entorno de prueba no secreto, versiones, métricas, costo total, fallos y alcance no probado. |

**Umbrales:** 100% de invariantes críticas y derivaciones obligatorias; cero efectos duplicados; ≥98% de selecciones esperadas de herramientas y ≥95% de resoluciones de escenarios. Fijar por fixture los pasos elegibles y veredictos antes de medir (con 50 escenarios, el 95% requiere al menos 48); no compensar una invariante fallida con un promedio. Medir latencia del run de extremo a extremo con p50 ≤3 s y p95 ≤10 s como objetivos iniciales; distinguir medición real de tiempos del doble y excluir espera de batching/WhatsApp del run, informándola aparte si se mide. USD **2 en total** para evaluaciones pagas: estimación previa, límite estricto y autorización específica; si no alcanza, detener y registrar calificación incompleta.

## Activación, progreso y resultado

- [x] F0: identificar criterios de #122, límites y gates; no hay evidencia de calificación.
- [x] Aprobación para ejecutar los cortes locales.
- [x] Base de F4 (`6d295f4`): puerto propio y política unitaria de reintento por ejecución; sin adaptadores externos instalados ni activados.
- [x] Corte parcial de F6 (`263aa5c`, `cebbf0f`): 50 escenarios versionados, rúbrica y 7/7 checks offline. Se ejecutan 35 sobre el executor con `ScriptedModel`; no pasan por el grafo de diálogo ni eluden su evidencia. Los 15 restantes esperan sus drivers. El reporte devuelve `incomplete`, sin acreditar selección real ni latencia. Las correcciones de integridad de rúbrica pasaron revisión independiente.
- [x] Base aislada de presupuesto F6 (`5b91b7a`, `b4380ef`, migración `0020`): reserva, corte, alerta consultable y métricas mensuales con tarifas fixture; 11 pruebas PostgreSQL. Aún no está conectada a llamadas del modelo ni a la entrega de alerta de OPS-03.
- [ ] F4: adaptadores y prompts versionados, validación de salidas, contador de tokens cualificado, separación de datos ficticios y reales, y reintento conectado al run. Los paquetes de los proveedores no estaban instalados localmente; no se adquirieron en este corte.
- [ ] F6: conectar reserva/liquidación por intento al modelo y entrega de alertas/consumo a OPS-03. Integrar los 15 escenarios restantes sin falsear la evidencia de owner, ni convertir el límite estimado en una garantía de facturación.
- [ ] F7: verificar gates, obtener autorizaciones explícitas para calificación paga con Luna y WhatsApp manual; no arrancar el piloto con métricas sin verificar.

Antes de clientes reales: [TD-06/TD-07](../tech-debt-tracker.md) (mitigar o aceptar explícitamente riesgo TD-06; un único ejecutor durable activo y sin solapamiento mientras TD-07 siga abierto), provisión y roles de checkpoints/jobs, evidencia MSG-03/INT-Q-04/05 y controles de activación de MSG-07, política de datos y procedimiento auditado de DAT-01. Coordinar con OPS-03 y DOC-03: el adaptador y los tests se pueden preparar localmente; la incorporación de proveedores externos al stack y el procesamiento real requieren registrar su alcance/decisión transversal y acuerdo de equipo según [DOC-03 §§1 y 6](../../design-docs/governance.md), sin reabrir la elección D6.

No convertir la consulta legal externa en un requisito nuevo: G-3 deja pendiente el registro de la votación del equipo sobre BR-DAT-05/P-32, conserva las obligaciones de privacidad y exige reconocer, registrar y derivar la solicitud de borrado. La ventana de supresión de 30 días no es el plazo de replay comercial de D2.

**Ramas locales:** `feat/122-model-port` (`6d295f4`), `test/122-agent-evaluation` (`263aa5c`, ajuste posterior `cebbf0f`) y `feat/122-tenant-ai-budget` (`5b91b7a`, `b4380ef`). Resultado parcial: 7/7 checks de evaluación offline, 11/11 de presupuesto PostgreSQL y revisiones independientes; sin calificación de las 50 conversaciones, latencia real ni prueba manual. Ver [handoff de la pila](agt-02-authorized-agent-tools.md#handoff-local--11-de-diciembre-de-2026).
