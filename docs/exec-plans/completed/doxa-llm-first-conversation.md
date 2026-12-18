# Doxa: contextual decisions and verified replies

## Objective and scope

Make Luna Low interpret the whole WhatsApp turn, including corrections and explicit consent, and communicate verified results. Keep the existing tenant, customer, control, evidence, terms, transaction, recovery and dispatch boundaries ([integration contracts](../../design-docs/integration-contracts.md)). Local only, based on develop 9800c6f. No production, remote delivery, dataset or harness changes.

## Decisions and execution

1. Bind acceptance to the current presented action and complete ordered customer batch. Reject stale generations under lock. Remove lexical consent and phrase gates, not delivery or terms checks.
2. Delegate dialogue decisions to Luna using authorized numbered references, contextual corrections, prompt and state. Keep time preferences when ranking alternatives.
3. Compose verified results without further commands. Recover committed effects, preserve evidence and fall back safely on budget/time failure.
4. Check compilation and essential local functionality. Provision isolated PostgreSQL, jobs, checkpoints, CRM, WAHA and Luna. Stop before phone pairing; verify channel and CRM after owner confirmation.

## Progress and validation

Approved 2026-12-18. Implemented in ec88e36, 22d8c1f, 53e3bde and a395adb. Shared, database and API builds succeeded. Real Luna Low selected `confirmHoldWithoutDeposit` for a colloquial acceptance in an isolated model check; no booking was executed in that check. Local PostgreSQL, jobs, checkpoints, tenant seed, authenticated CRM bookings and WhatsApp pages, tenant and channel AI, and QR generation were checked. A stale, unpaired WAHA session needed a local restart after the QR window expired. Owner explicitly deferred qualification; see [accepted debt](../tech-debt-tracker.md#doxa--deferred-local-qualification-2026-12-18).

## Implementation Outcome

### Implemented

Luna Low interpreta el turno completo de WhatsApp: correcciones contextuales, consentimiento explícito sobre la acción presentada y respuestas redactadas solo con resultados verificados. Commits: `dbe553f` (consentimiento ligado a lotes completos), `ec88e36`, `22d8c1f` (decisión de diálogo con referencias numeradas autorizadas), `53e3bde` (composición de resultados sin herramientas y límite de preguntas repetidas), `a395adb` (alternativas ordenadas por preferencia horaria), `39f37c7` (registro de readiness local). Áreas: messaging (consentimiento y lotes), agent (decisión y composición) y el flujo de reservas por WhatsApp. Sin cambios de código después de `39f37c7`. Rama local sin publicar.

Aceptación manual del propietario (2026-12-18, ~03:20–03:29 ART): WhatsApp real → WAHA local → API local, PostgreSQL aislado, GPT-6 Luna con razonamiento low, prompt `agt-prompt-8`.

- Reserva: saludo y pedido de turno para mañana; servicio, "a las 16" y luego "mejor 17" en un mismo lote → se explicó que no había disponibilidad a las 17 y se ofrecieron alternativas cercanas, y después opciones anteriores a pedido; "A las 9:15" seguido de "No mejor a las 9" en un lote → retención a las 09:00 (se respetó la última corrección) presentada con duración, precio y políticas; "Si te confirmoooo" → confirmada en un solo paso, sin repreguntar.
- Persistido: un único turno `CONFIRMED`, origen `WHATSAPP`, sábado 19/12 09:00; eventos `CREATED` y `CONFIRMED`. Todos los lotes `COMPLETED`, ninguno `FAILED` y sin respuestas de fallback.
- Reprogramación: 09:00 → 11:00 persistida: claim del hueco anterior `CLOSED`, nuevo claim `ACTIVE` y evento `RESCHEDULED`.
- Takeover y devolución a la IA desde el CRM verificados (control `AI`, handoff `NONE`).

### Deviations from Design

Ninguna en el código respecto del diseño. Incidencia de configuración local: el primer intento de reprogramación terminó en traspaso con motivo `BOOKING_CHANGES_DISABLED`, porque el lanzador local (fuera del repositorio, ignorado por Git) no fijaba `AGENT_BOOKING_CHANGES_ENABLED`. El default del código sigue en `false`; producción lo fija en `true` según D20 de [functional pilot](../active/functional-pilot.md). Se corrigió solo el lanzador local y se reinició solo la API local; después la reprogramación fue correcta.

### Validation

- Builds de `shared`, `database` y API correctos (ver Progress).
- Comprobación aislada con Luna Low real: ante una aceptación coloquial eligió `confirmHoldWithoutDeposit` (sin reserva en esa comprobación).
- Aceptación manual descrita arriba, realizada por el propietario y verificada en PostgreSQL.
- No ejecutado: revisión independiente (aplazada explícitamente por el propietario), batería de 50 escenarios, regresiones exhaustivas, auditoría de seguridad y mediciones de latencia y coste. Ver [deuda aceptada](../tech-debt-tracker.md#doxa--deferred-local-qualification-2026-12-18).
- Esta actualización es solo documental: verificación de rutas y enlaces y `git diff --check`.

### Follow-up

- Lotes de mensajes: una ráfaga separada por más de 5 s puede generar respuestas duplicadas; registrado como TD-20 en el [registro de deuda](../tech-debt-tracker.md).
- Calificación diferida: los puntos de la sección "deferred local qualification" siguen abiertos.
- Sin autorización de despliegue remoto. La reactivación de la IA en producción y la desconexión del entorno local quedan en manos del propietario tras las pruebas.
