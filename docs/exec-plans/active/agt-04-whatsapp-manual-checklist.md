# F7 · Validación manual de WhatsApp (sin ejecutar)

**No enviar ni vincular cuentas en este corte.** Los resultados automatizados [D7](agt-04-d7-live-evidence.md) ya fueron aceptados y no se repiten. Este procedimiento no habilita tráfico, piloto, despliegue ni cierre de F7.

## Preparación aislada

1. Usar un proyecto Compose separado y una base PostgreSQL 18 descartable para la prueba, nunca la base de desarrollo con clientes reales. Provisionar migraciones de la aplicación, esquema de jobs y checkpoints con sus roles separados según [arquitectura](../../../ARCHITECTURE.md). Anotar commit, versión de Node, proveedor, engine y digest. No reutilizar volúmenes de sesiones ya vinculadas.
2. Reutilizar el perfil local `waha-qual` de [MSG-03](msg-03-waha-gows-adapter-and-qualification.md), con WAHA/GOWS fijado por digest y puerto publicado solo en loopback. Reservar dos cuentas/números de prueba autorizados para cuando se apruebe el envío; no enlazarlos ahora. No exponer puertos de WAHA ni publicar el webhook fuera de la red local de prueba.
3. Preparar un tenant sintético con catálogo, un profesional, horarios libres y ocupados, un turno confirmado y un segundo usuario ficticio para comprobar aislamiento. Configurar `AGENT_PROVIDER=groq`, `AGENT_MODEL=openai/gpt-oss-20b`, `AGENT_PROFILE=dialogue`, `AGENT_REASONING_EFFORT=low`, `AGENT_SYNTHETIC_TENANT_IDS=<tenant sintético>` y `AGENT_OPENAI_PAID_ENABLED=false` **solo para la futura sesión autorizada**. No cargar la clave de OpenAI ni reutilizar la base, la sesión o la cuenta de WhatsApp comercial. Inyectar las credenciales de Groq, el acceso REST de WAHA y el HMAC del webhook fuera de Git y por separado.
4. Antes de vincular, cotejar contra [AGT-02](agt-02-authorized-agent-tools.md), [AGT-03a](agt-03a-conversational-booking.md) y [AGT-03b](agt-03b-conversational-booking-changes.md) qué acciones tienen fachada real. Si una acción sigue con doble o cerrada, verificar solo la salida segura esperada; no simular éxito comercial.

## Qué probás vos cuando autorices el envío

| Prueba | Resultado observable |
|---|---|
| Vincular el número de prueba y conversar desde la segunda cuenta autorizada | La respuesta sale del número correcto, en español, con información del tenant sintético |
| Consultar disponibilidad, elegir una opción entregada y comprobar el estado en CRM | El turno nace una sola vez y el bot no promete confirmación antes del resultado; si la fachada no está disponible, no simula confirmación |
| Pedir mover el turno a una hora ocupada y luego cancelar o mover a una libre | Se conserva el turno original ante conflicto; no se muta sin una confirmación atribuible y vigente |
| Pedir una persona y tomar control en CRM | La escalación aparece en CRM y la intervención frena borradores del bot. La detección del operador directo en WhatsApp se registra por separado según MSG-03 |
| Probar replay o reentrega con el operador observando | No se duplican turno, aviso ni respuesta; una operación incierta no se repite |
| Pausar la conexión y finalizar | No se envían respuestas pendientes; se desvincula la sesión de prueba y se conserva solo evidencia sanitizada |

## Qué automatiza el asistente sin WhatsApp ni proveedor de IA

| Preflight en este corte | Resultado |
|---|---|
| Validación estática de Compose, con valor descartable y sin iniciar WAHA | PASS |
| Inspección del digest local fijado para Linux/amd64 | PASS |
| Arranque aislado del canal, vínculo y envío entre cuentas de prueba | BLOQUEADO por alcance; no se ejecutó |

- Confirmar configuración Compose y digest local sin iniciar ni modificar sesiones; comprobar que el entorno candidato no expone puertos públicos.
- Ejecutar únicamente pruebas focalizadas con adaptador simulado, modelo determinista y PostgreSQL descartable: HMAC inválido, deduplicación, atribución/autorización, admisión, recuperación y supresión bajo control humano según el cambio que se entregue.
- Consolidar estados y contadores sin números, nombres, textos, credenciales ni identificadores de clientes. Registrar `PASS`, `FAIL` o `BLOQUEADO` por prueba y revisar los gates [INT-Q-04/05 y MSG-07](msg-03-to-07-messaging-lane.md). La evidencia offline no sustituye los pasos humanos ni cierra F7.
