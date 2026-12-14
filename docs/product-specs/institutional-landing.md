# Landing institucional de Agendoxa

**Estado:** comportamiento aprobado para la landing institucional. Esta página presenta Agendoxa y sus accesos de evaluación; no reemplaza ni modifica la landing pública de cada negocio, cuyas reglas están en [BR-CH-02](uc-03/business-rules.md#1-channels-ch).

## Presentación y navegación

La página presenta a Doxa como **agente de IA**, nunca como «asistente», y explica la relación entre la conversación por WhatsApp y el CRM de turnos. Incluye una presentación del producto, agenda, clientes, servicios y recursos, el origen del proyecto y accesos de evaluación. La captura del CRM identifica sus datos como ficticios.

El encabezado de vidrio enlaza a Doxa, producto y cómo funciona. Su acción «Hablar con Doxa» abre el WhatsApp de evaluación cuando está disponible; de lo contrario lleva a `#acceso-doxa`, donde se informa su estado. En pantallas pequeñas, el menú permite acceder a las mismas secciones y cerrarse; al elegir un enlace se cierra y se navega a su destino.

El hero muestra a Doxa flotando. Con un puntero preciso, responde al movimiento solo dentro de su zona: al salir vuelve a su posición de reposo. El efecto no sigue el puntero por toda la página.

El pie, variante A, incluye navegación, producto, contacto, la marca Agendoxa y Doxa saludando. WhatsApp es el único canal de contacto publicado: se usa un único número configurable para los accesos de contacto y evaluación, no números distintos según la ubicación del enlace.

## Conversación de ejemplo

La página ofrece una conversación interactiva **guionada y de ejemplo**, no un agente conectado ni una reserva real. El visitante elige respuestas sugeridas, sin escribir texto libre, y puede iniciar una conversación de barbería, estética o canchas.

- Para el rubro elegido, Doxa presenta servicios y horarios ficticios. El visitante puede elegir otro día, seleccionar un horario, cambiarlo o confirmar el ejemplo.
- Si ningún horario sirve, puede elegir el ejemplo de aviso cuando se libere un lugar o el de contacto con una persona. Estas respuestas tampoco crean avisos ni transfieren una conversación real.
- La confirmación muestra el resumen ficticio y un recordatorio ilustrativo. Al finalizar cualquiera de los caminos, se puede empezar de nuevo; si el WhatsApp de evaluación está disponible, también se ofrece continuar allí.
- La conversación muestra mensajes del visitante y de Doxa, estado de escritura y lectura, y expresiones de Doxa acordes con la etapa. Las respuestas nuevas se mantienen visibles dentro de la conversación.

## Accesos de evaluación

Los accesos a WhatsApp y al CRM son **independientes y opt-in**: ambos están desactivados por defecto y activar uno no activa el otro. Cada sección comunica cuando su demo no está disponible.

- El acceso a WhatsApp requiere habilitación y un número válido. El número es configurable y, si no se configura, se usa el número predeterminado. Sin habilitación o con número inválido, no se ofrece el enlace externo y las acciones de contacto llevan a `#acceso-doxa`. Cuando está disponible, la tarjeta ofrece «Probar en WhatsApp» y los enlaces del encabezado, el pie y el chat pueden abrir WhatsApp directamente, sin pasar previamente por la tarjeta. Solo en la tarjeta `#acceso-doxa` se informa que se sale a WhatsApp de Onflowlabs, que la conversación y los datos se conservan hasta terminar la evaluación y que confirmar allí registra una reserva real que ocupa disponibilidad.
- El acceso al CRM requiere habilitación. Cuando está habilitado, ofrece el ingreso; muestra las credenciales de evaluación únicamente si están configurados tanto el correo como la contraseña. Advierte que el acceso es compartido y opera sobre el negocio real, que no se deben ingresar datos personales de terceros y que los registros de prueba se revisan y limpian manualmente al terminar la evaluación.

La conversación guionada permanece disponible aunque ambas demos externas estén desactivadas. Ninguna interacción de la landing crea, cancela o modifica reservas; la reserva real mencionada ocurre fuera de la landing, en la demo de WhatsApp.

## Accesibilidad y movimiento

La navegación y las respuestas del ejemplo se pueden usar con teclado, con foco visible. Hay un enlace para saltar al contenido; los enlaces internos llevan el foco al destino y los contenidos animados se muestran al recibir foco. El encabezado vuelve a estar disponible cuando recibe foco.

La preferencia de movimiento reducido evita los efectos de movimiento decorativos y las esperas animadas de la conversación; la información y las acciones siguen disponibles. La navegación interna sigue funcionando como enlace incluso sin animación.
