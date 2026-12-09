# CFG-05 · Roles, permisos y membresías con API simulada

## Objetivo y contexto

Entregar la pantalla de [#107](https://github.com/nanonoir/Agendoxa/issues/107) dentro de Configuración. [CON-02 §11.2](../../design-docs/api-contracts.md#112-next-contract-increment) describe las rutas de IAM-04 y [BR-IAM-02/04](../../product-specs/uc-03/business-rules.md#3-personnel-roles-and-privileges-iam) protege el rol Admin y reserva la administración a ese rol.

## Alcance y decisiones

Crear roles, cambiar sus nombres y permisos, asignar roles a membresías existentes y desactivarlas. Cada membresía conserva su identidad y su rol al desactivarse. La pantalla oculta la edición del rol Admin de sistema y las acciones que dejarían al negocio sin Admin activo. El mock vuelve a aplicar esas reglas al guardar.

Reutilizar el contrato compartido de `/me`. Los formatos de pedido/respuesta de roles, permisos y membresías y los motivos de conflicto del doble son provisionales hasta [IAM-04 #83](https://github.com/nanonoir/Agendoxa/issues/83). El escenario Staff permite probar el rechazo por falta de autorización. El alta de personal sigue a cargo del operador y las invitaciones quedan fuera del alcance.

## Plan y progreso

- [x] Confirmar reglas, rutas y dependencias. Preparar una rama desde `develop`.
- [x] Comprobar en navegador que la pantalla todavía falta.
- [x] Añadir el mock y la pantalla, con validaciones de acceso y del último Admin.
- [x] Verificar flujos de Admin y Staff en navegador y las respuestas del mock.
- [x] Verificar el workspace web y documentar el arranque.

## Validación

- Chromium con Playwright a 390 y 1280 px. La prueba inicial detectó que faltaba la ruta. Con el cambio se verificaron la protección del rol de sistema, la creación y renombrado de roles, la asignación de permisos, el cambio de rol y la desactivación de una membresía con su historial conservado.
- En navegador se desactivó un segundo Admin mientras otra pantalla seguía abierta. El guardado rechazó el intento de cambiarle el rol al último Admin, y al recargar se ocultaron sus controles. En el escenario Staff apareció el error de permiso.
- La regresión del PR #170 se probó en dos pestañas de Chromium. En la segunda se editaron el nombre y los permisos de Recepción y se cambió el rol de Sofía Demo. Al crear otro rol en la primera, la revalidación actualizó los tres controles. Volver a guardar conservó los cambios de la segunda pestaña y un borrador de otro rol siguió intacto mientras su valor guardado no cambió.
- Pasó `node --test apps/web/scripts/mock-staff-access.test.mjs apps/web/scripts/mock-customers.test.mjs`. Se verificó que el mock devuelve `403` para Staff, `404` para identificadores de otro negocio, `409` para cambios al rol protegido y al último Admin, y `400` para permisos desconocidos.
- Pasaron lint, typecheck y build de `@agendoxa/web`, Prettier de los archivos afectados y `git diff --check`. Con `next start`, la ruta devolvió `404` aun con las variables de la demo.

## Resultado

Configuración incluye una pantalla de administración con escenarios para Admin y Staff. Los cambios son locales al mock y se reinician junto con él. El [README](../../../README.md#roles-permisos-y-membresías-con-datos-de-prueba-cfg-05) explica cómo ejecutar los dos escenarios. La sesión, las comprobaciones de autorización con datos reales y el cierre de [#107](https://github.com/nanonoir/Agendoxa/issues/107) dependen de [IAM-04 #83](https://github.com/nanonoir/Agendoxa/issues/83).
