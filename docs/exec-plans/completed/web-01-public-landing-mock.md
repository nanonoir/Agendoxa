# WEB-01 · Landing pública con API simulada

## Objetivo

Entregar la landing informativa y responsive de [#109](https://github.com/nanonoir/Agendoxa/issues/109) con datos sintéticos para que el equipo revise la pantalla mientras avanzan las APIs reales.

## Contexto

[CON-02 §7.2](../../design-docs/api-contracts.md#72-tenants-and-the-public-endpoints) define `GET /public/businesses/{slug}` y `GET /public/businesses/{slug}/services`. La versión 0.5.0 del contrato OpenAPI reemplaza el número único por `whatsappLinks`, según MSG-01 ([#110](https://github.com/nanonoir/Agendoxa/issues/110), ratificado en #181). El catálogo público ya existe. El perfil depende de [IAM-05 #84](https://github.com/nanonoir/Agendoxa/issues/84) y los servicios reales de [CAT-01 #88](https://github.com/nanonoir/Agendoxa/issues/88).

## Alcance

Mostrar nombre, marca, enlaces de WhatsApp, servicios activos, horarios semanales y ubicación. Responder 404 cuando el negocio no existe. Sin disponibilidad, formulario ni reserva pública (BR-CH-02, API-DM-01). Los esquemas compartidos, las conexiones reales y la integración con la API quedan para cuando se publiquen.

## Plan y progreso

- [x] Confirmar campos, estados y reglas de `whatsappLinks` contra CON-02 y el OpenAPI.
- [x] Añadir el perfil público al servidor mock con tres escenarios y su prueba.
- [x] Validar el perfil en el adaptador web y reemplazar la página de servicios por la landing.
- [x] Ejecutar navegador, pruebas del mock, lint, typecheck, build y comprobaciones del diff. Documentar el arranque.

## Decisiones

- El perfil se lee solo con `WEB_01_MOCK_LANDING=1`, `next dev` y el origen local del mock, como en CFG-01. Sin esa variable, la página conserva el comportamiento anterior y muestra solo los servicios, porque la API real todavía no sirve el perfil y cada pedido terminaría en 404.
- El adaptador valida el perfil hasta que IAM-05 publique su esquema. Acepta solo enlaces `https://wa.me/<dígitos>` y mapas `https`, porque se muestran como links.
- Cada enlace de WhatsApp se muestra con su alcance («Consultas generales» o «Para …» con los recursos que cubre), en el orden de la API y con el mismo estilo. Ninguno se destaca como predeterminado (API-DM-27).
- Los horarios listan los siete días; un día sin franjas se muestra como «Cerrado». No se calcula disponibilidad.

## Validación

- Navegador del escritorio a 320, 390 y 1280 px, en tema claro y oscuro: tres escenarios y el 404, sin desborde horizontal ni formularios. Se revisaron los atributos `target`, `rel` y `aria-label` de los enlaces.
- Sin la variable del mock, `demo-barber` mostró solo los servicios y los slugs inexistentes o inválidos respondieron 404.
- `node --test` pasó con las pruebas del mock de la landing y de clientes.
- Pasaron `pnpm --filter @agendoxa/web lint`, `typecheck` y `build`, Prettier de los archivos modificados y `git diff --check`.

## Resultado

La landing permite revisar identidad, WhatsApp con varios números, servicios, horarios y ubicación con datos de prueba. El arranque está en el [README](../../../README.md#landing-pública-con-datos-de-prueba-web-01). El cierre de [#109](https://github.com/nanonoir/Agendoxa/issues/109) queda sujeto a la integración real con IAM-05, CAT-01 y las conexiones de mensajería.
