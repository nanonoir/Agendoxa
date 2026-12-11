# AGT-03a — Consultar y reservar por conversación

**Estado:** F0 aprobado; base `origin/develop` `97c0d0b`. Este plan no declara integración ni habilita tráfico real.

## Objetivo y contexto

Completar [#120](https://github.com/nanonoir/Agendoxa/issues/120): consultas verificables y reserva sin seña por WhatsApp, con datos faltantes, reserva para otra persona, HOLD, vencimiento y confirmación explícita. Nunca anunciar éxito antes del commit. Cubrir el pedido de borrado con reconocimiento, registro y derivación; la ejecución de la supresión es [DAT-01 #131](https://github.com/nanonoir/Agendoxa/issues/131). No preguntar por preferencias de avisos (G-4).

Reusar [AGT-01](../completed/agt-01-langgraph-runtime.md), [AGT-02 I1–I7](agt-02-authorized-agent-tools.md), [CON-03 §§5–6](../../design-docs/integration-contracts.md#5-conversation-runtime-and-handoff), [UC-03](../../product-specs/uc-03/) y el [roadmap](../../references/roadmap.md). MSG-05/07 ya tienen persistencia de ingesta, batching y handoff, pero la composición no entrega un flujo comercial real. RES-05 publica el contrato; el ciclo HOLD real es dependencia, no tarea duplicada del agente. La ruta de reserva CRM no acredita una respuesta de WhatsApp.

## Decisiones y alcance (D3–D5)

- Mensajería entrega contexto autorizado de los últimos **10 mensajes entrantes del cliente** con todas las respuestas de IA y personal efectivamente enviadas en esa ventana. Usar orden estable y un corte reproducible para el lote; excluir borradores, ecos sin autoría resuelta, suprimidos y envíos inciertos. Los mensajes durante toma humana pueden ser contexto posterior, no lotes retroactivos. Conservar el lote actual y confirmaciones relevantes; **4.000 tokens iniciales para el historial**, no un recorte por caracteres ni una licencia para truncar evidencia. Si lo indispensable no cabe, pedir aclaración o derivar sin actuar sobre contexto incompleto.
- Componer por fachada: Clientes para nombre y fecha de registro; Reservas para completadas, última visita, servicio/profesional más frecuentes y próximas reservas; Catálogo para nombres permitidos; Tenants para negocio y zona horaria; reloj del backend para fecha y hora local. El solicitante autoriza; la persona que asistió determina las estadísticas que describen visitas. No inventar una visita ni acceso a una reserva de terceros. Confirmar semántica de asistencia, desempates y casos sin datos con los dueños (ver [AGT-02](agt-02-authorized-agent-tools.md)).
- Un único grafo por aplicación: `loadContext → checkControl → reason → validateAction → executeTool → updateState → prepareReply`, con retroalimentación y `handoff` según resultado. El modelo propone; validación, admisión, proyecciones y estados terminales pertenecen al backend. Reusar `CustomerToolExecutor` y checkpoints; máximo **8 invocaciones secuenciales y 30 segundos por ejecución**, incluido contexto, espera, reintento y persistencia dentro del run. No ejecutar tools en paralelo ni reiniciar el presupuesto por nodo o recuperación; la conciliación durable de algo ya admitido conserva su identidad sin abrir una ventana nueva de admisión.
- Estado versionado: intención, etapa, servicio, profesional, fecha, horario, destinatario, opciones ofrecidas y referencias pendientes con vencimiento. Revalidar referencias antes de actuar o afirmar un resultado; limpiar finalizadas, vencidas o invalidadas sin perder una operación incierta pendiente de conciliación. No guardar historial completo, edad, autoridad resuelta, secretos, resumen acumulativo, vectores ni RAG. Compatibilidad: restaurar v2 solo mediante conversión explícita que no repita efectos, o recuperación segura sin admisión nueva; preservar el rechazo seguro de v1 y de versiones desconocidas. Probar reinicio y rollback de aplicación con checkpoints mixtos antes de activar.

## Ejecución y aceptación por entrega

| Fase y rama local propuesta | Base funcional | Entrega verificable |
|---|---|---|
| F1 `feat/120-authorized-context` | F0; reutiliza los cortes I8 disponibles | Ventana real de Mensajería y fecha/hora/zona; perfil por puertos, con dobles explícitos donde falte contrato. Probar límites del lote, mensajes bajo handoff, cambio de día/zona, scopes, omisiones, 10 entradas con varias salidas y presupuesto. Conectar las proyecciones reales en el corte de su dueño, sin duplicar lecturas. |
| F3 `feat/120-bounded-booking-graph` | F1 + interfaz de artefactos/control F2 de #119; no depende del HOLD real | Estado y único grafo con `ScriptedModel`; tests de reinicio, v2/versión desconocida, 8/30, falta de datos, otra persona, selección entre opciones reales del puerto, negativa/cambio de intención, HOLD expirado, seña/restricción, solicitud de humano/borrado. Confirmación solo con evidencia persistida; la salida segura no finge toma humana. |
| F5 `feat/119-conversational-hold-integration` | F3 + contrato y escrituras reales RES-05/CLI-01 + D1/D2 y NOT-01 (mismo corte que I9, no duplicar) | PostgreSQL: reserva sin seña con solicitante y asistente distintos, prueba de respuesta válida, HOLD de 10 minutos y vencimiento durable con el margen operativo RES-05 (no extiende el plazo del cliente); carreras, recuperación y liberación sin no-show. Un único aviso interno desde confirmación persistida; nunca desde HOLD, fracaso ni texto generado. La respuesta dentro de la conversación no es un aviso WhatsApp independiente. |
| F7, aceptación compartida con [AGT-04](agt-04-agent-qualification.md) | Fachadas reales I8–I11 pertinentes, F5 y gates de activación | Integración con Mensajería sin envío real por defecto. Revisión independiente de evidencia local; calificación y comprobación real de WhatsApp solo tras autorización de ejecución. No cerrar si faltan dependencias o criterios del issue. |

No extrapolar el flujo sin seña a cobros, comprobantes, preferencias, lista de espera, invitaciones o borrado automático. Las mutaciones y el mecanismo de admisión se siguen en [AGT-02](agt-02-authorized-agent-tools.md); proveedores y métricas en [AGT-04](agt-04-agent-qualification.md).

## Progreso, validación y resultado

- [x] F0: revisar alcance de #120 y separar los contratos integrados de las capacidades faltantes.
- [x] Aprobación del plan y actualización Q3/Q4 vía [AGT-02](agt-02-authorized-agent-tools.md).
- [ ] F1/F3 locales; integración y aceptación real.

Validación prevista: pruebas focalizadas del grafo y políticas, regresión de checkpoints en PostgreSQL 18 descartable, `module-graph.spec.ts`, lint, tipos y build según impacto. Las evaluaciones con dobles etiquetan el modo y no acreditan fachadas reales. **Resultado:** pendiente; esta fase solo documenta.
