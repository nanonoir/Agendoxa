# CFG-06 · Conexiones WhatsApp e IA global con API simulada

## Objetivo y contexto

Avanzar con [#108](https://github.com/nanonoir/Agendoxa/issues/108) en Configuración. [CU-18](../../product-specs/uc-02/use-cases.md#cu-18) y [ADR-0003](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md) describen conexión, alcance y ciclo de vida. La integración real depende de [MSG-04 #113](https://github.com/nanonoir/Agendoxa/issues/113) y [MSG-07 #116](https://github.com/nanonoir/Agendoxa/issues/116).

## Alcance y decisiones

Listar, crear y configurar conexiones generales o limitadas a recursos. Mostrar ciclo de vida y observación técnica por separado. Simular vinculación, QR con vencimiento, pausa, reanudación y retiro. Editar la IA global de forma independiente. El escenario de administración requiere el rol Admin de sistema, según CU-18 y BR-HND-04.

Usar un PNG con texto sintético como QR de prueba. El doble lo devuelve solo al invocar la operación privada de vinculación y no lo incluye en el listado. Se usan rutas y formatos provisionales mientras se cierran MSG-04/07. La demo se habilita únicamente en desarrollo con el origen local del mock.

## Plan y progreso

- [x] Confirmar alcance, dependencias y rama desde develop.
- [x] Reproducir la falta de la pantalla con una prueba de navegador.
- [x] Implementar la pantalla y el doble de las operaciones.
- [x] Probar los escenarios Admin y Staff, la vinculación y el ciclo de vida.
- [x] Verificar lint, tipos, build y documentar el arranque.

## Validación

- Chromium con Playwright a 390 y 1280 px. La primera prueba detectó la ruta ausente. La prueba final verificó el alta con validación de alcance, la edición, la apertura y el cierre del QR, la vinculación simulada, el error técnico, la pausa, la reanudación, el retiro, el interruptor de IA global y el rechazo del acceso Staff.
- Tras actualizar la rama sobre `develop` (`e83b248`), se repitió la prueba de CFG-06 y se comprobó que CFG-01 y CFG-06 se pueden ejecutar juntas con sus respectivos perfiles de prueba.
- Pasó `node --test apps/web/scripts/mock-whatsapp-settings.test.mjs apps/web/scripts/mock-customers.test.mjs`. Se verificaron el QR con `Cache-Control: no-store`, su ausencia del listado, el rechazo para Staff y recursos de otro negocio, el vencimiento, la independencia de IA y el ciclo de vida, y la liberación del número tras el retiro.
- Pasaron lint, typecheck y build de `@agendoxa/web`, Prettier de los archivos afectados y `git diff --check`. Con `next start` la demo devolvió `404` aun al configurar las variables de desarrollo.

## Resultado

Configuración incluye escenarios con acceso Admin y Staff. El [README](../../../README.md#conexiones-whatsapp-e-ia-con-datos-de-prueba-cfg-06) explica cómo probarlos. La conexión y los estados reales de WAHA, el control real de IA y el cierre de [#108](https://github.com/nanonoir/Agendoxa/issues/108) quedan para la integración de [MSG-04 #113](https://github.com/nanonoir/Agendoxa/issues/113) y [MSG-07 #116](https://github.com/nanonoir/Agendoxa/issues/116).
