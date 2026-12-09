# CFG-04 · Políticas de reserva y asignación con API simulada

## Objetivo y contexto

Entregar una pantalla para revisar [#106](https://github.com/nanonoir/Agendoxa/issues/106) antes de integrar [CAT-03 #90](https://github.com/nanonoir/Agendoxa/issues/90). [CON-02 §7.3](../../design-docs/api-contracts.md#73-catalog-services-resources-compatibility-and-policies) define los niveles y la prioridad por campo. [CON-02 §11.2](../../design-docs/api-contracts.md#112-next-contract-increment) propone la operación de asignación.

## Alcance y decisiones

Editar aviso previo, aviso de recordatorio y límite de reprogramaciones en los tres niveles. Editar la anticipación mínima de reserva, el tope futuro y el modo de asignación solo para el negocio. Mostrar el origen de cada valor efectivo para una combinación de servicio y recurso compatible.

Mostrar la seña y su devolución de solo lectura. La demo conserva esos valores al guardar y rechaza solicitudes que intenten alterarlos. Una política efectiva con seña sigue impidiendo la reserva sin seña. El recordatorio se configura como dato de política.

La asignación usa un contrato provisional de demo con `GET` y `PUT` sobre `/settings/resource-assignment` y cuerpo `{mode}`. Se usa el permiso sintético `policies.manage` para editarlo hasta integrar la API real.

## Plan y progreso

- [x] Confirmar reglas y preparar la rama sobre `develop`.
- [x] Verificar en navegador que la pantalla todavía falta.
- [x] Implementar el mock, la resolución por campo y la pantalla de Configuración.
- [x] Probar los tres niveles, la protección de seña, los parámetros y los permisos.
- [x] Verificar el workspace web y documentar el arranque.

## Validación

- Chromium con Playwright a 390 y 1280 px. La primera prueba detectó que faltaba la ruta. Con el cambio pasaron la carga, el guardado y la recarga, la asignación por rotación, la herencia recurso → servicio → negocio, el cambio de combinación compatible, la protección visible de la seña y el escenario sin permisos de escritura.
- La regresión del PR #169 cubre una URL con un recurso incompatible, el cambio de servicio con la carga demorada, la selección explícita antes de editar y la conservación de un recurso compatible. Al pasar de Corte clásico a Perfilado de barba se comprobó que Sillón Norte conserva su política y que el guardado solo modifica Sillón Sur después de seleccionarlo.
- También se probó cambiar de servicio con un ámbito o un recurso todavía pendiente. La consulta de compatibilidad actualiza las opciones y conserva los valores compatibles en el formulario. La URL y la edición solo se actualizan al pulsar **Ver políticas**.
- `node --test apps/web/scripts/mock-booking-policies.test.mjs apps/web/scripts/mock-customers.test.mjs` pasó. Se verificaron el rechazo de escrituras sin permiso, el tope inválido, la herencia y el rechazo de intentos de quitar la seña por reemplazo o eliminación.
- Pasaron lint, typecheck y build de `@agendoxa/web`, Prettier en los archivos afectados y `git diff --check`. La ruta de la demo responde `404` con `next start`, incluso con las variables de desarrollo configuradas.

## Resultado

La pantalla de Configuración permite consultar el origen de cada valor efectivo y editar las políticas admitidas por la demo. El [README](../../../README.md#políticas-de-reserva-y-asignación-con-datos-de-prueba-cfg-04) documenta los escenarios editable y de solo lectura. La integración con la API, la autenticación y las reservas reales depende de [CAT-03 #90](https://github.com/nanonoir/Agendoxa/issues/90).
