# AGT-03b — Cancelar y reprogramar por conversación

**Estado:** F0 aprobado; base `origin/develop` `97c0d0b`; sin comandos reales para el agente.

## Objetivo y contexto

Completar [#121](https://github.com/nanonoir/Agendoxa/issues/121) sobre el mismo grafo de [AGT-03a](agt-03a-conversational-booking.md). Limitarse a reservas propias gestionables desde la conexión; requiere confirmación fresca y aceptación explícita de consecuencias tardías. Una reprogramación rechazada conserva el turno original; ante un resultado incierto, recuperar antes de afirmar qué horario quedó.

[RES-04a](res-04a-cancel-reschedule.md) ya tiene [fachada y fixtures](../../design-docs/res-04a-booking-change-contract.md) (#241), cancelación (#242) y reprogramación atómica (#246). Eso no equivale a cancelar o reprogramar por WhatsApp con prueba, admisión y recuperación. Reusar I6–I7 y el protocolo Q3/Q4 de [AGT-02](agt-02-authorized-agent-tools.md); RES-04b/outcomes (#94) no concede herramientas de personal al agente.

## Ejecución y aceptación

| Fase y rama local propuesta | Base funcional | Entrega verificable |
|---|---|---|
| F3/F5 `feat/121-booking-change-dialogue` | F3 de #120 y contratos RES-04a existentes | Añadir etapas al grafo común, no otro grafo. Fixtures: seleccionar desde reservas propias, términos cambiados, nueva preparación, aceptación tardía ausente/expirada/ajena, destino ocupado, límites y alcance de ambos extremos incluso `ANY`. Con dobles se prueba diálogo y selección, no escritura real. |
| F5 `feat/119-conversational-change-integration` | Diálogo + I9/admisión compartida + comandos reales RES-04a | Integrar I10 y #121 en un corte coherente. PostgreSQL: cancelar/reprogramar únicamente con prueba fresca; preservar origen y claims ante fallo; recovery post-commit, conflicto de huella y no duplicación; un aviso interno por resultado confirmado. Ausencia o ambigüedad de capacidad financiera deriva sin afirmar devoluciones ni éxito. |
| F7, aceptación compartida con [AGT-04](agt-04-agent-qualification.md) | Fachadas reales y gates de activación | Evaluación reproducible con negativos y concurrencia, revisión independiente y comprobación manual autorizada antes del piloto. |

## Decisiones y coordinación

D1/D2 se aplican al cambio igual que a una confirmación: Mensajería acredita respuesta y aceptación tardía sobre términos mostrados; Reservas valida la política, estado, seña, alcance y la transacción. Un cambio tardío ejecutado cuenta una vez como tal, nunca como no-show. La aceptación nunca equivale a permiso de personal. El texto, la omisión de una respuesta y un timeout no prueban un cambio. Coordinar con RES-04a/Plataforma las salidas cliente-seguras y la preservación del turno original. Consecuencias monetarias y suplementos siguen diferidos en [#134](https://github.com/nanonoir/Agendoxa/issues/134); no añadir escrituras de pagos ni ajustar reglas de dominio al doble. La proyección NOT-01 no depende del envío conversacional.

## Progreso, validación y resultado

- [x] F0: contrastar #121, RES-04a y la cobertura simulada de I6–I7.
- [x] Aprobación y actualización de dependencias.
- [x] Estado de diálogo local (`5866d66`) para seleccionar reservas propias, recordar una preparación de otro lote, exigir destino y aceptación tardía coincidentes, y descartar la preparación al resolver o abandonar. El grafo exige además evidencia del dueño para cancelar o reprogramar; las pruebas con dobles no sustituyen las reglas de Reservas.
- [ ] Integración real y aceptación. No declarar #121 completo con fixtures ni con la frontera provisional de RES-04a.

Validación local: pruebas focalizadas de preparación, términos y aceptación tardía, y regresión de conciliación del grafo. Para el cierre faltan carreras con los comandos reales en PostgreSQL 18 y conteos de efectos/avisos por `operationId`. **Resultado parcial:** diálogo con dobles; ninguna cancelación o reprogramación real habilitada.
