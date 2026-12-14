# Activación de los accesos de la landing

En `/`, **ambas demos están apagadas por defecto** y muestran «Demo no disponible por ahora». El guion interactivo de Doxa funciona igual. Solo Nahuel decide cuándo habilitar cada experiencia, por separado y después de verificarla.

El hero lleva a `#acceso-doxa` y `#acceso-crm`. En el encabezado y el pie (variante A), WhatsApp es el único contacto:

- Con el flag apagado o un número inválido, los enlaces de contacto llevan a `#acceso-doxa` y el guion oculta la opción de abrir WhatsApp. El número público predeterminado puede seguir visible en el pie.
- Con el flag habilitado y un número válido, el contacto abre WhatsApp directamente. También aparece la salida desde el guion y el botón «Probar en WhatsApp» en la tarjeta, cuyo aviso identifica el destino como WhatsApp de Onflowlabs. El mensaje «Hola, quiero reservar un turno!» es editable; solo el visitante decide enviarlo.

| Variable del proceso web | Comportamiento |
|---|---|
| `LANDING_CRM_ENABLED` | Solo `true` muestra el enlace a `/login`. No modifica el login ni las sesiones. |
| `LANDING_DEVLIGHTS_EMAIL`, `LANDING_DEVLIGHTS_PASSWORD` | Opcionales. Solo se muestran juntos si el CRM está habilitado. Son **datos destinados a ser públicos**, no usar nunca credenciales privadas ni la cuenta temporal anterior. La contraseña no viaja en la URL. |
| `LANDING_WHATSAPP_ENABLED` | Solo `true` permite mostrar el enlace de WhatsApp si el destino es válido. |
| `LANDING_WHATSAPP_NUMBER` | Si falta o queda vacío al quitar espacios exteriores, usa `5493795053602`. Para reemplazarlo, usar un número autorizado de 7 a 15 dígitos, sin cero inicial, `+` ni separadores. Un valor no vacío inválido bloquea el enlace. |

En local, usar `apps/web/.env.local`. En producción, usar la configuración del **servicio web** del [runbook de despliegue](../deployment-runbook.md), no la de la API. Las variables se leen al atender `/`; se aplican al recrear el servicio web con la configuración autorizada, sin reconstruir la imagen. El `web.env` del VPS se vuelve a renderizar al ejecutar `configure.sh`: revisar sus valores si se vuelve a provisionar. Un número sintácticamente válido no acredita que la conexión esté operativa.

Para desactivar la visibilidad de un acceso, quitar su flag o dejarlo en `false`. **Ocultar un CTA no revoca** credenciales, sesiones ni enlaces ya compartidos. La baja de esos accesos sigue el procedimiento operativo existente; no forma parte del despliegue de la landing.
