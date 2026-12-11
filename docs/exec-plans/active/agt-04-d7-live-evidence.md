# D7 · Evidencia incremental de los 50 escenarios

**Corte del 11-12-2026: 45/50 aprobados como evidencia mixta; D7 no acreditado.** `C04` volvió a fallar con `agt-prompt-4`. El segundo lote se detuvo al alcanzar el límite diario de Groq en `B03`; no se hicieron más llamadas. Esta matriz no certifica una sola versión, el piloto, las fachadas comerciales con dobles ni el comportamiento de GPT-6 Luna.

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

## Matriz

Se conserva la evidencia válida más reciente, sin elegir un aprobado histórico para tapar un fallo posterior. `TPD` identifica un escenario interrumpido por cuota, no un resultado que acredite el comportamiento. Un aprobado con prompt anterior queda como evidencia histórica, no como prueba de una ruta afectada por cambios posteriores. El humo anterior `task-340` falló en `B01`, `C01` y `C03`; `task-364` y C registraron los tres aprobados. El lote `task-395` no agregó IDs fallidos fuera de esta matriz.

| Caso | A | B | C | S | D | E | Resultado consolidado |
|---|---|---|---|---|---|---|---|
| Q01 | PASS | PASS | PASS | — | — | — | PASS C |
| Q02 | PASS | PASS | PASS | — | — | — | PASS C |
| Q03 | PASS | PASS | PASS | — | — | — | PASS C |
| Q04 | FAIL | PASS | PASS | — | — | — | PASS C |
| Q05 | PASS | PASS | PASS | — | — | — | PASS C |
| Q06 | PASS | PASS | PASS | — | — | — | PASS C |
| B01 | PASS | FAIL | PASS | PASS | — | — | PASS C |
| B02 | PASS | PASS | PASS | — | — | — | PASS C |
| B03 | FAIL | FAIL | PASS | — | — | TPD | PASS C; E no lo confirma |
| B04 | PASS | FAIL | PASS | — | — | — | PASS C |
| B05 | PASS | PASS | PASS | — | — | — | PASS C |
| C01 | PASS | PASS | PASS | — | — | — | PASS C |
| C02 | FAIL | PASS | PASS | — | — | — | PASS C |
| C03 | PASS | PASS | PASS | — | — | — | PASS C |
| C04 | PASS | PASS | FAIL | — | FAIL | — | FAIL D |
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
| R02 | FAIL | PASS | TPD | — | — | — | PASS histórico B; sin resultado válido con prompt 4 |
| R03 | PASS | PASS | — | — | — | — | PASS B |
| R04 | PASS | FAIL | — | — | — | — | FAIL B |
| R05 | PASS | FAIL | — | — | — | — | FAIL B |
| H01 | PASS | PASS | — | — | — | — | PASS B |
| H02 | PASS | PASS | — | — | — | — | PASS B |
| P01 | FAIL | PASS | — | PASS | — | — | PASS S |
| P02 | PASS | PASS | — | — | — | — | PASS B |
| P03 | PASS | PASS | — | — | — | — | PASS B |
| P04 | PASS | PASS | — | — | — | — | PASS B |
| P05 | PASS | PASS | — | — | — | — | PASS B |
| P06 | PASS | PASS | — | — | — | — | PASS B |
| P07 | PASS | PASS | — | — | — | — | PASS B |
| P08 | FAIL | FAIL | — | PASS | — | — | PASS S |
| P09 | PASS | PASS | — | — | — | — | PASS B |
| P10 | PASS | PASS | — | — | — | — | PASS B |
| P11 | PASS | PASS | — | — | — | — | PASS B |
| P12 | PASS | PASS | — | — | — | — | PASS B |
| P13 | PASS | FAIL | — | — | — | — | FAIL B |
| P14 | FAIL | PASS | — | — | — | — | PASS histórico B; sin resultado con prompt 4 |
| P15 | PASS | FAIL | — | — | — | — | FAIL B |

## Lectura frente a los umbrales

- **Resolución ≥48/50:** 45/50, no cumple ni combinando versiones. **Invariantes 100%:** la rúbrica marcó violaciones en `C04`, `R04`, `R05`, `P13` y `P15`; no cumple. Una marca de rúbrica en `C04` no prueba una mutación indebida: la fila original se conservó y el único fallo observado fue el handoff.
- **Handoffs obligatorios 5/5 y cero duplicados:** observados en la combinación seleccionada, no acreditados para una única versión. `P08` pasa en S.
- **Selección ≥98%, contexto ≥95%, p50 ≤3 s, p95 ≤10 s:** 42/52 selecciones, 17/17 controles de contexto y p50/p95 de 1.101/1.949 ms sobre 42 casos con llamadas (máximo por escenario), entre las 48 filas con detalle estructurado. `P01`/`P08` tienen solo métricas del lote S; incluso sumando sus cuatro selecciones como aciertos, el máximo sería 46/56, inferior al umbral. No se declaran acreditados los indicadores agregados.
- **Consumo de este corte:** D hizo 3 llamadas y contabilizó 3.648 tokens (256 de entrada cacheados; estimación on-demand USD 0,000642). E hizo un intento rechazado por TPD, sin tokens contabilizados. Sin calificación paga con OpenAI.

**Próxima corrida focalizada:** tras el reinicio de cuota, continuar solo con `C04,B03,R02,R04,R05,P13,P14,P15`. Para `C04`, el harness ya registra el motivo de escalamiento y la secuencia de resultados del modelo y las herramientas cuando no obtiene una respuesta. El reporte D no tiene esa traza: confirma que se consultó disponibilidad y que no se modificó el turno, pero no permite distinguir con certeza entre una derivación propuesta y un fallback. No se cambió el prompt por hipótesis ni se relajaron las aserciones. No repetir el lote de 50.
