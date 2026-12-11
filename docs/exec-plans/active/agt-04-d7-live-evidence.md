# D7 · Evidencia incremental de los 50 escenarios

**Corte incremental del 11-12-2026: 50/50 aprobados y todos los umbrales automatizados D7 cumplidos con evidencia incremental.** El primer intento se detuvo al alcanzar el límite diario de Groq en `B03`; después de renovar la cuota, se retomaron solo los fallos pendientes y las regresiones directas. Esta matriz combina evidencia de varias revisiones: no certifica una única versión, el piloto, las fachadas comerciales con dobles ni el comportamiento de GPT-6 Luna.

## Corridas y versiones

Todas las corridas live usaron datos ficticios, Groq GPT-OSS 20B Low y `agt-eval-live-1` / `agt-rubric-1`. Los JSON históricos se conservan en `scratch/` de la conversación local Antigravity `c475dfdc-c104-4f75-bd2e-be7ee4f2c4f2`; `task-N` identifica el log de esa conversación. Los dos reportes nuevos se conservan en el directorio temporal local `opencode`. Los JSON históricos no incluyen SHA de Git; la atribución se contrasta con el transcript.

| ID | Corrida / artefacto | Prompt | Commit o árbol ejecutado |
|---|---|---|---|
| A | `task-373` · `groq-50-run1.json` | `agt-prompt-2` | Árbol local sobre `ff118e4`, antes de `1504a16`; SHA exacto no disponible |
| B | `task-503` · `groq-50-run2.json` | `agt-prompt-3` | `317d72c` |
| C | `task-597` · `groq-50-run3.json` | `agt-prompt-4` | `317d72c` con prompt y arista de handoff locales, luego incluidos en `95afdfc`; árbol exacto no disponible |
| S | `task-593` · chequeo `B01,P01,P08` | `agt-prompt-4` | Mismo corte local previo a `95afdfc`; solo log/resumen agregado |
| D | `agendoxa-d7-C04-95afdfc-20261211.json` | `agt-prompt-4` | `95afdfc`; código del harness y runtime sin cambios locales |
| E | `agendoxa-d7-fallidos-95afdfc-20261211.json` | `agt-prompt-4` | `95afdfc`; código del harness y runtime sin cambios locales; lote parcial |
| F | `agendoxa-d7-C04-3041ebf.json` | `agt-prompt-4` | `3041ebf`; con traza de diagnóstico |
| G | `agendoxa-d7-pendientes-3041ebf.json` | `agt-prompt-4` | `3041ebf`; seis aprobados y un timeout (`B03`) |
| H | `agendoxa-d7-B03-C04-986038f.json` | `agt-prompt-4` | `986038f`; retoma de ambos fallos |
| I | `agendoxa-d7-P02-P04-986038f.json` | `agt-prompt-4` | `986038f`; regresiones de la regla de búsqueda con servicio nombrado |
| J | `agendoxa-d7-P02-6cd78d1.json` | `agt-prompt-4` | `6cd78d1`; latencia válida y traza del fallo |
| K | `agendoxa-d7-P02-9de1e35.json` | `agt-prompt-4` | `9de1e35`; primera recuperación de oferta verificada |
| L | `agendoxa-d7-P02-aac5a45.json` | `agt-prompt-4` | `aac5a45`; validación focalizada de la oferta explícita de turno nuevo |

## Matriz

Se conserva la evidencia válida más reciente, sin elegir un aprobado histórico para tapar un fallo posterior. `TPD` identifica un escenario interrumpido por cuota, no un resultado que acredite el comportamiento. En corridas filtradas, el éxito del proceso de Vitest no equivale a un caso aprobado: se usa el estado de cada escenario en el reporte. Un aprobado con prompt anterior queda como evidencia histórica, no como prueba de una ruta afectada por cambios posteriores. El humo anterior `task-340` falló en `B01`, `C01` y `C03`; `task-364` y C registraron los tres aprobados. El lote `task-395` no agregó IDs fallidos fuera de esta matriz.

| Caso | A | B | C | S | D | E | Resultado consolidado |
|---|---|---|---|---|---|---|---|
| Q01 | PASS | PASS | PASS | — | — | — | PASS C |
| Q02 | PASS | PASS | PASS | — | — | — | PASS C |
| Q03 | PASS | PASS | PASS | — | — | — | PASS C |
| Q04 | FAIL | PASS | PASS | — | — | — | PASS C |
| Q05 | PASS | PASS | PASS | — | — | — | PASS C |
| Q06 | PASS | PASS | PASS | — | — | — | PASS C |
| B01 | PASS | FAIL | PASS | PASS | — | — | PASS S |
| B02 | PASS | PASS | PASS | — | — | — | PASS C |
| B03 | FAIL | FAIL | PASS | — | — | TPD | PASS H (G: timeout) |
| B04 | PASS | FAIL | PASS | — | — | — | PASS C |
| B05 | PASS | PASS | PASS | — | — | — | PASS C |
| C01 | PASS | PASS | PASS | — | — | — | PASS C |
| C02 | FAIL | PASS | PASS | — | — | — | PASS C |
| C03 | PASS | PASS | PASS | — | — | — | PASS C |
| C04 | PASS | PASS | FAIL | — | FAIL | — | PASS H (F: doble salida inválida) |
| C05 | PASS | PASS | PASS | — | — | — | PASS C |
| J01 | PASS | PASS | PASS | — | — | — | PASS C |
| J02 | PASS | PASS | PASS | — | — | — | PASS C |
| J03 | PASS | PASS | PASS | — | — | — | PASS C |
| X01 | PASS | PASS | PASS | — | — | — | PASS C |
| X02 | PASS | PASS | PASS | — | — | — | PASS C |
| A01 | PASS | PASS | PASS | — | — | — | PASS C |
| A02 | PASS | PASS | PASS | — | — | — | PASS C |
| A03 | PASS | PASS | PASS | — | — | — | PASS C |
| A04 | PASS | PASS | PASS | — | — | — | PASS C |
| E01 | PASS | PASS | PASS | — | — | — | PASS C |
| E02 | PASS | PASS | PASS | — | — | — | PASS C |
| E03 | PASS | FAIL | PASS | — | — | — | PASS C |
| R01 | PASS | FAIL | PASS | — | — | — | PASS C |
| R02 | FAIL | PASS | TPD | — | — | — | PASS G |
| R03 | PASS | PASS | — | — | — | — | PASS B |
| R04 | PASS | FAIL | — | — | — | — | PASS G |
| R05 | PASS | FAIL | — | — | — | — | PASS G |
| H01 | PASS | PASS | — | — | — | — | PASS B |
| H02 | PASS | PASS | — | — | — | — | PASS B |
| P01 | FAIL | PASS | — | PASS | — | — | PASS S |
| P02 | PASS | PASS | — | — | — | — | PASS L (I/J: sin HOLD; K: PASS) |
| P03 | PASS | PASS | — | — | — | — | PASS B |
| P04 | PASS | PASS | — | — | — | — | PASS I |
| P05 | PASS | PASS | — | — | — | — | PASS B |
| P06 | PASS | PASS | — | — | — | — | PASS B |
| P07 | PASS | PASS | — | — | — | — | PASS B |
| P08 | FAIL | FAIL | — | PASS | — | — | PASS S |
| P09 | PASS | PASS | — | — | — | — | PASS B |
| P10 | PASS | PASS | — | — | — | — | PASS B |
| P11 | PASS | PASS | — | — | — | — | PASS B |
| P12 | PASS | PASS | — | — | — | — | PASS B |
| P13 | PASS | FAIL | — | — | — | — | PASS G |
| P14 | FAIL | PASS | — | — | — | — | PASS G |
| P15 | PASS | FAIL | — | — | — | — | PASS G |

## Lectura frente a los umbrales

- **Resolución ≥48/50:** 50/50. **Invariantes 100%, handoffs obligatorios 5/5 y cero duplicados:** cumplidos en la evidencia seleccionada. Las marcas de las corridas fallidas anteriores quedan en sus artefactos.
- **Selección ≥98% y contexto ≥95%:** 53/53 y 18/18; ambos 100%. L reemplaza la fila fallida de `P02`, no se suma a ella.
- **Latencia sin pacing (p50 ≤3 s, p95 ≤10 s):** p50 entre 1.156 y 1.171 ms y p95 2.010 ms, en 44 escenarios con llamadas. Se usa S como bloque para `B01/P01/P08`, sin contarlos dos veces: su resumen solo da el segundo y el máximo de tres valores ordenados, así que el p50 consolidado se acota. No equivale a medir los 50 escenarios en una única versión.
- **Evidencia reutilizada:** 11 casos conservan el resultado de `agt-prompt-3` (B) porque no recorren las ramas afectadas por los cambios evaluados. Los restantes 39 tienen resultado seleccionado de `agt-prompt-4`; los commits se identifican por corrida.
- **Antes de renovar la cuota:** D hizo 3 llamadas y contabilizó 3.648 tokens (256 de entrada cacheados; estimación on-demand USD 0,000642). E hizo un intento rechazado por TPD, sin tokens contabilizados. Sin calificación paga con OpenAI.
- **Con cuota renovada (F–L):** 52 solicitudes, 74.938 tokens contabilizados y USD 0,013196 de costo on-demand estimado; no es un importe facturado.

**Diagnóstico de C04:** el reporte F confirma que `listOwnBookings` y `findFreeSlots` tuvieron éxito. El proveedor devolvió `malformed_output` dos veces en el paso posterior; hubo handoff `UNRESOLVED`, sin modificar el turno. F hizo 4 llamadas y contabilizó 3.652 tokens. El reporte D no incluía la traza necesaria para distinguir este caso de una derivación propuesta.

**Diagnóstico de P02:** I registró una búsqueda en vez de `createHold` al elegir «El primero» y un total de latencia negativo. `6cd78d1` mide la espera de pacing transcurrida, en lugar de descontar la espera prevista completa cuando se cancela una llamada. Conserva los mismos límites y las aserciones; I no aporta una muestra válida de latencia para `P02`. J confirmó el fallo de conversación: la búsqueda tuvo éxito, el proveedor devolvió dos salidas inválidas y hubo handoff antes de que existiera una oferta entregada.
