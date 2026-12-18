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

### Reopened 2026-12-18: second pass

The plan was closed too early (9e3897d). Reviewing the original requirements against the code showed gaps in RF-04/05/10/11 and DA-04/05. Customers still got fixed templates for offers, holds and questions. Business hours reached the model in English, so it could not explain a miss. A reply that newer messages had already made obsolete was still sent.

Decisions:

5. **Luna writes, the backend checks facts.** Luna writes offers and results; the backend checks facts, not style ([verified wording](../../../apps/api/src/modules/agent/models/verified-wording.ts)).
   - Offers: the `ofrecer_horarios` message is the whole customer message. It holds exactly the options it names, in reading order.
   - Results (hold, prepared change, confirmation, cancellation, reschedule, refusal): Luna writes them in a second call to the same model, with no tools and only verified facts.
   - What is checked: times, dates and relative days, professionals, prices or "sin costo", durations, policy minutes, verbatim late notices, the closing question and result claims.
   - On failure: offers spend the single run retry, and results keep the backend text. No operation is ever repeated.
6. **Backend questions are also worded by Luna.** This covers which service, which professional, which booking, the kept-service limit, and terms shown again after an unclear or unreadable reply. Each carries verified facts plus its template as the fallback. Every option must still appear.
7. **Hours explain misses.** Regular hours are passed in Spanish per day. A missed time is labelled as outside hours, closed that day, or within hours but with no free place. Luna explains only with that data and picks the alternatives closest to the request. It names them earliest first and speaks for the business.
8. **Obsolete small talk is dropped (TD-20).** A reply is purely conversational when no tool ran and the dialogue memory did not change. Such a reply is marked SUPERSEDED in TX2, without dispatch, if:
   - a newer eligible inbound has bumped `inboundGeneration`; and
   - the batch has no undispatched confirmation presentation.

   The next batch sees those messages in history, and the prompt asks it to answer them together. Replies with offers, presentations or results are always sent, because their evidence depends on dispatch.
9. **Free replies are checked more strictly.** Spoken times such as "hasta las 14" must appear in what the model was shown. The prompt is now `agt-prompt-10`.

Commits: 3f6eb6d, e1f618c, dcade2b, 037b0f8, 22d3407 on `fix/AGT-04-luna-composition`.

Validation:
- Unit tests: `vitest run src/modules/agent src/workflows/messaging src/modules/messaging` (15 files, 204 tests) and the runtime specs `test/agent-runtime`, `agent-booking-graph`, `agent-durable-runtime`, `agent-tools-mutations` and `test/doubles` all pass. The final agent/messaging subset passes with 199 tests.
- Static checks: API `lint` and `tsc --noEmit` pass, and shared, database and API builds succeed.
- Real Luna Low wording check: isolated, synthetic data, no dataset or harness. The verified texts of each step were all accepted as model wording:
  - offer after a missed 17:00, earliest first, with the Saturday closing hour as the reason;
  - hold with duration, "sin costo", policy and expiry;
  - confirmation;
  - professional clarification.

Owner functional acceptance given on 2026-12-18 after the final WhatsApp and CRM test on the local environment. Recorded in the [Implementation Outcome](#implementation-outcome); the plan is closed with the second pass.

### 2026-12-18: services are chosen, never guessed

In an owner test, the agent booked a non-client into "Reunión de mejora o nuevo alcance" from the word "reunión". It also ignored "¿de qué vamos a hablar?".

Causes:
- Luna never saw the catalog.
- The service lookup accepted a partial word.
- The profile line was ambiguous.
- The hold wording had no service description.

10. **Luna sees the live catalog.** Each run reads the tenant's active services in the connection's scope: name, duration, price and the business-written description (≤ 300 characters). These are shown as data, not orders. At most 20 are shown; `ver_servicios` covers the rest and now also shows descriptions. Nothing about services is hardcoded.
11. **The service is never guessed.** `buscar_horarios` runs only on an exact catalog name (case and accents folded); partial word matching still applies to professionals. Otherwise:
    - several close names produce a question with every option;
    - anything else returns the catalog and tells Luna to ask, optionally suggesting the best fit from descriptions and the profile.

    The backend still revalidates the service when it executes. Rules about who fits which service (clients vs prospects) belong in tenant descriptions, not in code.
12. **The profile is explicit.** "Quien escribe" says "contacto nuevo" when there are no completed visits and no upcoming bookings, and lists completed visits. It details up to three upcoming bookings (service, day, time, professional, status).
13. **A question that comes with a choice is answered.** Hold and confirmation wording now receive the service description as a verified fact, or the fact that there is none. The compose prompt answers a pending customer question only from verified facts, and otherwise says honestly that the detail is unknown. The prompt is now `agt-prompt-11`.

Branch `fix/AGT-04-catalog-context`.

Validation:
- `vitest run src/modules/agent src/workflows/messaging`: 14 files, 205 tests.
- Runtime specs `test/agent-runtime`, `agent-booking-graph`, `agent-durable-runtime`, `agent-tools-mutations`: 122 tests.
- API `lint` and `tsc --noEmit` pass.

## Implementation Outcome

### Implemented

Luna Low interpreta el turno completo de WhatsApp: correcciones contextuales, consentimiento explícito sobre la acción presentada y respuestas redactadas solo con resultados verificados. Primera pasada (ver "Reopened" arriba para la segunda). Commits: `dbe553f` (registro documental de la ejecución aprobada), `ec88e36` (consentimiento ligado a lotes completos), `22d8c1f` (decisión de diálogo con referencias numeradas autorizadas), `53e3bde` (composición de resultados sin herramientas y límite de preguntas repetidas), `a395adb` (alternativas ordenadas por preferencia horaria), `39f37c7` (registro de readiness local). Áreas: messaging (consentimiento y lotes), agent (decisión y composición) y el flujo de reservas por WhatsApp. Primera pasada: sin cambios de código después de `39f37c7`. Rama local sin publicar.

Segunda pasada (ver "Reopened" arriba; decisiones 5–13): Luna redacta ofertas y resultados, y el backend comprueba solo hechos. Las preguntas de backend las redacta Luna con su plantilla como respaldo. Las horas explican los descartes y las alternativas se ordenan de la más temprana a la más tarde. Una respuesta puramente conversacional obsoleta se marca SUPERSEDED (TD-20 parcialmente mitigado). Luna ve el catálogo vivo con descripciones; el servicio nunca se adivina (coincidencia exacta de nombre o pregunta con todas las opciones). El perfil indica "contacto nuevo" y las reservas próximas, y las respuestas a preguntas del cliente solo usan hechos verificados. Prompts `agt-prompt-10` y `agt-prompt-11`. Commits: `3f6eb6d`, `e1f618c`, `dcade2b`, `037b0f8`, `22d3407`, `d9a9cf7` (rama `fix/AGT-04-luna-composition`) y `92c4152` (rama `fix/AGT-04-catalog-context`).

Aceptación manual del propietario (2026-12-18, ~03:20–03:29 ART): WhatsApp real → WAHA local → API local, PostgreSQL aislado, GPT-6 Luna con razonamiento low, prompt `agt-prompt-8`.

- Reserva: saludo y pedido de turno para mañana; servicio, "a las 16" y luego "mejor 17" en un mismo lote → se explicó que no había disponibilidad a las 17 y se ofrecieron alternativas cercanas, y después opciones anteriores a pedido; "A las 9:15" seguido de "No mejor a las 9" en un lote → retención a las 09:00 (se respetó la última corrección) presentada con duración, precio y políticas; "Si te confirmoooo" → confirmada en un solo paso, sin repreguntar.
- Persistido: un único turno `CONFIRMED`, origen `WHATSAPP`, sábado 19/12 09:00; eventos `CREATED` y `CONFIRMED`. Todos los lotes `COMPLETED`, ninguno `FAILED` y sin respuestas de fallback.
- Reprogramación: 09:00 → 11:00 persistida: claim del hueco anterior `CLOSED`, nuevo claim `ACTIVE` y evento `RESCHEDULED`.
- Takeover y devolución a la IA desde el CRM verificados (control `AI`, handoff `NONE`).

### Deviations from Design

Ninguna en el código respecto del diseño. Incidencia de configuración local: el primer intento de reprogramación terminó en traspaso con motivo `BOOKING_CHANGES_DISABLED`, porque el lanzador local (fuera del repositorio, ignorado por Git) no fijaba `AGENT_BOOKING_CHANGES_ENABLED`. El default del código sigue en `false`; producción lo fija en `true` según D20 de [functional pilot](../active/functional-pilot.md). Se corrigió solo el lanzador local y se reinició solo la API local; después la reprogramación fue correcta.

### Validation

- Builds de `shared`, `database` y API correctos (ver Progress).
- Segunda pasada: `vitest run src/modules/agent src/workflows/messaging` (14 archivos, 205 tests); specs de runtime `test/agent-runtime`, `agent-booking-graph`, `agent-durable-runtime` y `agent-tools-mutations` (122 tests); `lint` y `tsc --noEmit` de la API correctos.
- Comprobación real aislada con Luna Low (datos sintéticos, sin dataset ni harness): sin descripciones de servicio, Luna preguntó entre los cuatro servicios en lugar de adivinar; con descripciones eligió "Diagnóstico inicial" para un contacto nuevo. La retención respondió "¿de qué vamos a hablar?" de forma honesta sin descripción y desde la descripción cuando existía.
- Aceptación funcional del propietario (2026-12-18), tras la prueba final de WhatsApp y CRM en el entorno local: se pidió el servicio, la retención y la confirmación usaron hechos verificados, y el cambio 13:15 → 14:00 no produjo doble reserva.
- Comprobación aislada con Luna Low real: ante una aceptación coloquial eligió `confirmHoldWithoutDeposit` (sin reserva en esa comprobación).
- Aceptación manual descrita arriba, realizada por el propietario y verificada en PostgreSQL.
- No ejecutado: revisión independiente (aplazada explícitamente por el propietario), batería de 50 escenarios, regresiones exhaustivas, auditoría de seguridad y mediciones de latencia y coste. Ver [deuda aceptada](../tech-debt-tracker.md#doxa--deferred-local-qualification-2026-12-18).
- Esta actualización es solo documental: verificación de rutas y enlaces y `git diff --check`.

### Follow-up

- Lotes de mensajes: una ráfaga separada por más de 5 s puede generar respuestas duplicadas; registrado como TD-20 en el [registro de deuda](../tech-debt-tracker.md). Mitigado en la segunda pasada para respuestas puramente conversacionales (decisión 8). Una respuesta posterior a una herramienta de solo lectura (p. ej. `listServices`) no se marca como obsoleta, porque la mitigación cubre solo ejecuciones sin herramientas; observado en la aceptación del propietario.
- Respuestas fuera de tema: ante la insistencia del cliente, Luna respondió una petición ajena al negocio (una receta en la segunda insistencia). La regla de alcance del prompt es débil y la verificación de respuestas libres comprueba hechos, no tema. Registrado como TD-24.
- Reserva tras cambio de hora: tras pasar de 13:15 a 14:00, Luna volvió a buscar y ofreció un único hueco en lugar de reservar el 14:00 ya ofrecido. No hubo doble reserva. Registrado como TD-25.
- Calificación diferida: los puntos de la sección "deferred local qualification" siguen abiertos.
- Sin autorización de despliegue remoto. La reactivación de la IA en producción y la desconexión del entorno local quedan en manos del propietario tras las pruebas.
