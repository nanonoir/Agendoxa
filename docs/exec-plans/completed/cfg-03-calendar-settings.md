# CFG-03 · Horarios y calendarios con API simulada

## Objetivo

Permitir que el equipo pruebe [#105](https://github.com/nanonoir/Agendoxa/issues/105) con datos sintéticos mientras avanza [CAT-02 #89](https://github.com/nanonoir/Agendoxa/issues/89).

## Contexto y alcance

[CON-02 §7.4](../../design-docs/api-contracts.md#74-catalog-calendars-hours-blocks-and-openings) define calendarios, franjas semanales y excepciones. [BR-DISP-01–08](../../product-specs/uc-03/business-rules.md#6-availability-disp) define herencia, zona horaria, precedencia de bloqueos y conservación de reservas confirmadas. La disponibilidad para nuevas reservas se calcula en los flujos de reservas.

## Plan y progreso

- [x] Verificar el contrato y preparar la rama a partir de `develop`.
- [x] Reproducir la ausencia de la pantalla con una prueba de navegador.
- [x] Agregar un mock local para consultar y editar horarios base y propios, herencia y excepciones.
- [x] Construir la pantalla dentro de Configuración y probar validación y conflictos.
- [x] Verificar lint, tipos, build y documentar el arranque.

## Decisiones

Reutilizar el servidor HTTP de mocks con una demo habilitada solo en desarrollo. Separar los datos sintéticos de los formularios. Leer la zona horaria del perfil simulado y serializar las excepciones como instantes. Usar los motivos de conflicto declarados por CON-02. El acceso real y la reevaluación de reservas quedan para la integración.

## Validación

- Chromium con Playwright a 390 y 1280 px. La primera prueba detectó que faltaba la ruta. Con la implementación pasaron carga, zona horaria, rechazo de franjas superpuestas, guardado y recarga de horarios, creación y eliminación del calendario propio, y alta y baja de bloqueos y aperturas. Se verificaron los dos conflictos, el perfil de solo lectura y un negocio sin datos.
- En el mock HTTP se verificaron respuestas `400`, `403` y `409` con sus motivos de conflicto. También se comprobó que repetir una creación con la misma clave y los mismos datos devuelve la misma excepción, que el listado filtra por intersección de fechas y que una eliminación válida devuelve `204`.
- Pasaron lint, typecheck y build de `@agendoxa/web`, Prettier de los archivos modificados, `git diff --check` y `node --test apps/web/scripts/mock-customers.test.mjs`. En producción, `next start` respondió `404` para la demo incluso con las variables del mock habilitadas.

## Resultado

Configuración permite editar franjas del negocio o del recurso, consultar el horario heredado y administrar excepciones expresadas en la zona horaria del negocio. El [README](../../../README.md#horarios-y-calendarios-con-datos-de-prueba-cfg-03) documenta los escenarios. Los cambios del doble duran hasta reiniciarlo. La validación con sesión, API y reservas reales queda pendiente de [CAT-02 #89](https://github.com/nanonoir/Agendoxa/issues/89).
