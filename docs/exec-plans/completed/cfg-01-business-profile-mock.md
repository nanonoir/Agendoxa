# CFG-01 · Perfil de negocio con API simulada

## Objetivo

Entregar la pantalla de configuración general de [#103](https://github.com/nanonoir/Agendoxa/issues/103) con un formulario funcional y pruebas de navegador contra datos sintéticos.

## Contexto

Configuración ya usa el layout compartido del CRM. [CON-02 §7.2](../../design-docs/api-contracts.md#72-tenants-and-the-public-endpoints) define la lectura y actualización del perfil. [IAM-05 #84](https://github.com/nanonoir/Agendoxa/issues/84) entrega la API real.

## Alcance

Editar nombre y marca. Mostrar slug, zona horaria IANA y moneda en solo lectura. Probar carga, errores, validación, guardado y consulta sin permiso de edición. El flujo usa el servidor local de mocks. La sesión, la autorización real y los esquemas compartidos de IAM-05 quedan para la integración.

## Plan y progreso

- [x] Confirmar permisos, campos y rutas contra CON-02.
- [x] Escribir y ejecutar las comprobaciones del flujo en navegador antes del cambio.
- [x] Añadir demo editable y de solo lectura al servidor mock y conectar la pantalla de Configuración.
- [x] Ejecutar navegador, lint, typecheck, build y comprobaciones del diff. Documentar el arranque.

## Decisiones

La demo requiere `CFG_01_MOCK_PROFILE=1`, `next dev` y el origen local del mock. Usa el contrato compartido para `/me` y valida el perfil en el adaptador web hasta que IAM-05 entregue su esquema. La URL selecciona el fixture y el mock devuelve las capacidades de ese escenario. El servidor web comprueba `tenant.manage` antes de mandar el `PATCH` y el mock vuelve a comprobarlo al recibirlo.

## Validación

- Edge con Playwright a 320, 390 y 1280 px. La prueba inicial detectó la pantalla sin implementar. Con el cambio pasaron la carga, el nombre en blanco, el guardado de nombre y marca, la recarga, la vista de solo lectura y el perfil inexistente. La prueba adicional de desconexión confirmó que el formulario conserva el borrador, permite reenviar y recupera la lectura al reintentar.
- El mock rechazó un `PATCH` sin `tenant.manage` con `403` y un intento de cambiar la zona horaria con `400`. El catálogo público siguió respondiendo. `node --test apps/web/scripts/mock-customers.test.mjs` pasó.
- Pasaron `pnpm --filter @agendoxa/web lint`, `typecheck` y `build`, Prettier de los archivos modificados y `git diff --check`. `next start` mostró la configuración sin la demo aunque se pasaran las variables del mock.

## Resultado

Configuración permite probar el perfil del negocio con nombre y marca editables y con identificador público, zona horaria y moneda de solo lectura. El arranque y los perfiles de prueba están en el [README](../../../README.md#perfil-del-negocio-con-datos-de-prueba-cfg-01). La demo guarda los cambios en memoria hasta reiniciarla. La sesión, la validación con la API real y el cierre de [#103](https://github.com/nanonoir/Agendoxa/issues/103) quedan sujetos a [IAM-05 #84](https://github.com/nanonoir/Agendoxa/issues/84).
