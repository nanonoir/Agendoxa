# Agendoxa Landing

- **Tipo:** Product Requirements Document (PRD)
- **Estado:** decisiones de producto aprobadas; activación de las demostraciones sujeta a verificación manual de Nahuel
- **Fecha:** 13 de diciembre de 2026
- **Producto:** Agendoxa
- **Dominio objetivo:** https://agendoxa.onflowlabs.com/
- **Idioma:** español argentino
- **Referencia de estructura y composición:** [FusionDevs — capturas y guía de lectura](landing/fusiondevs/README.md).
- **Entrega:** una feature, un PR revisable, siguiendo el flujo de integración y despliegue vigente del repositorio.

## Versión local aprobada en `/`

La [landing institucional](../../apps/web/src/app/page.tsx) presenta a **Doxa, el agente de IA de Agendoxa**, y al CRM. Es independiente de la landing pública de cada negocio. La página funciona con ambas demos apagadas.

- **Conocé a Doxa:** el visitante elige respuestas, servicio, día y horario en un [guion interactivo](../../apps/web/src/app/landing/doxa-chat-script.ts) que puede reiniciar. La conversación es ilustrativa: no consulta una IA ni disponibilidad real, no envía mensajes y no reserva.
- **Recursos:** `apps/web/public/doxa-agent/` contiene `doxa-hero.webp`, las poses en `states/` y el avatar del chat en `avatar/doxa-default.webp`. La sección del CRM usa `apps/web/public/landing/crm-agenda-light.webp` y `crm-agenda-dark.webp`, capturas de la Agenda del CRM con datos ficticios; se muestra la que corresponde al tema de la landing.
- **Contacto:** la variante A del encabezado y del pie usa WhatsApp como único canal. Los enlaces de contacto apuntan a `#acceso-doxa` mientras la demo esté apagada o el número sea inválido. El hero lleva a los avisos de cada experiencia. Consultá la [guía de activación](landing/activacion.md) para el destino, el mensaje y las condiciones de acceso.

## PRD original · referencia histórica

Las secciones 1 a 14 conservan la propuesta, sus criterios y los pendientes de entonces. Para revisar la versión local prevalece el resumen anterior: el selector por rubro, el equipo, los temas y las alternativas de navegación del PRD no describen necesariamente la página actual.

## 1. Resumen y objetivo

Construir una landing pública de Agendoxa que sirva tanto para la presentación académica como para la captación comercial posterior. La página debe explicar el producto con claridad, transmitir una identidad propia y permitir que el visitante pruebe dos experiencias reales: conversar con Doxa por WhatsApp y explorar el CRM de Agendoxa.

Agendoxa se posiciona como un CRM y plataforma integral de gestión de turnos con inteligencia artificial, orientada a cualquier negocio que trabaje con reservas, destacando barberías, centros de estética y canchas deportivas.

La marca Agendoxa es independiente. Onflow Labs participa como destino operativo de la demostración por WhatsApp, no como marca matriz ni como co-branding de la landing. La sección de equipo reconoce a los desarrolladores sin atribuir el producto a una empresa no aprobada.

### Resultados esperados

- El visitante comprende qué resuelve Agendoxa y qué hace Doxa sin necesidad de conocer el stack técnico.
- Puede identificar y acceder a las dos experiencias de demostración desde la página.
- Puede entender cómo una conversación se convierte en una reserva mediante una experiencia ilustrativa claramente identificada.
- La landing conserva una identidad visual consistente en desktop, tablet y mobile y en ambos temas.
- La landing puede publicarse independientemente de las demostraciones, sin modificar la autenticación ni las rutas y operaciones existentes del CRM.

No se fijan metas de conversión, volúmenes de clientes ni métricas comerciales inventadas. La analítica queda fuera de esta versión.

## 2. Alcance

### Incluido

- Landing pública integrada en la aplicación web existente en `/`, preservando `/login`, las fichas públicas de negocios y el CRM.
- Identidad visual independiente y dirección tecnológica, cinematográfica, premium y amigable.
- Doxa Pulse como protagonista narrativo, presentado públicamente como Doxa.
- Temas claro y oscuro según la preferencia del sistema.
- Navbar sticky, hero, demostración ilustrativa de conversación, presentación del CRM, funcionalidades, selector por rubro, equipo, CTA final y footer.
- Renders individuales de Doxa, capturas reales del CRM y movimiento mediante GSAP/ScrollTrigger.
- Dos accesos controlados por flags independientes, ambos apagados inicialmente: «Hablar con Doxa» al número real autorizado de Onflow Labs y «Probar CRM» a `/login`.
- Publicación de la landing independiente de la verificación y habilitación posterior de las demostraciones; solo Nahuel las controla, verifica y activa manualmente.
- Responsive, accesibilidad, metadata, Open Graph, favicon, sitemap, robots y datos estructurados pertinentes.
- Validación visual, funcional, técnica y despliegue a la infraestructura existente.

### Excluido

- Rediseño general del CRM o reescritura de los módulos de negocio.
- Modelo 3D interactivo, WebGL o Three.js.
- Chatbot nuevo integrado a la landing o integración adicional con proveedores de mensajería.
- Landings independientes por rubro, traducciones e internacionalización.
- Precios, pagos comerciales nuevos, testimonios ficticios, analítica o tracking comercial.
- CMS y nuevo sistema de componentes generalista.
- Cambios o pruebas reales de cuentas, permisos/RBAC, sesiones, cuotas, WAHA, IA, PostgreSQL o infraestructura de demo.
- Crear otro tenant, infraestructura o base de datos para la demostración, o un flujo exclusivo de reservas.
- Inventar rutas, credenciales, teléfonos, capacidades o pantallas no verificadas.

Los hallazgos de seguridad se informan a Nahuel para resolverlos antes de habilitar el acceso afectado; no bloquean la entrega ni la publicación independiente de la landing con los flags apagados.

## 3. Dirección artística y sistema visual

### 3.1 Design read

Landing SaaS para negocios que trabajan con reservas y evaluadores del producto, con una estética tecnológica y cinematográfica, identidad premium y un personaje expresivo. La narrativa se organiza alrededor del paso de una conversación a una reserva, no alrededor de efectos visuales genéricos.

| Parámetro | Dirección propuesta a partir de las decisiones aprobadas |
|---|---|
| Variación compositiva | 8/10: jerarquía tipográfica fuerte, asimetría y composiciones diferenciadas |
| Intensidad de movimiento | 7/10: scrolltelling, parallax moderado y microinteracciones con propósito |
| Densidad visual | 4/10: espacio negativo, textos concisos y protagonismo de los assets |

Estos valores orientan el diseño, no son métricas de aceptación numéricas.

Tomar de FusionDevs la jerarquía, la distribución de texto y visuales, y el ritmo entre secciones, según la [guía de capturas](landing/fusiondevs/README.md). El orden, el contenido, la identidad visual y el movimiento de Agendoxa se rigen por este PRD. No copiar el estilo, los componentes, las ilustraciones ni el diseño de FusionDevs.

### 3.2 Paleta y temas

| Token de identidad | HEX | Función |
|---|---|---|
| Midnight | `#0E1014` | Fondo oscuro y contraste |
| Graphite | `#161A21` | Superficies oscuras y profundidad |
| Gold | `#E8B04A` | Acento principal de marca y CTAs |
| Neutral | `#ECEEF2` | Texto claro y base de superficies claras |
| Blue Focus | `#7FB2FF` | Foco, información y acentos secundarios funcionales |

- Dorado como único acento comercial dominante. Azul reservado a foco, información y detalles existentes del personaje; verde y rojo para estados semánticos cuando corresponda.
- Definir tokens semánticos de fondo, superficie, texto, texto secundario, borde, acción, foco y estados para ambos temas.
- En tema claro, no utilizar el dorado original como texto pequeño sobre fondo claro sin comprobar contraste. Derivar tonos accesibles del mismo color cuando haga falta. El agente propone los valores finales compatibles con el sistema existente.
- Respetar `prefers-color-scheme` y evitar cambios arbitrarios de tema entre secciones. Si existe un mecanismo de tema reutilizable, evaluarlo antes de añadir otro; un selector manual no es obligatorio.
- La landing no debe modificar globalmente el aspecto del CRM por aplicar sus tokens.

### 3.3 Tipografía, superficies y layout

- Space Grotesk para titulares; Geist para cuerpo, navegación e interfaz. Integración mediante el mecanismo de fuentes ya utilizado o `next/font` si corresponde.
- Titulares expresivos, tracking ajustado, interlineado controlado y composición equilibrada; pesos diferenciados sin recurrir a gradientes de texto como recurso principal.
- Ancho máximo de contenido orientativo: 1280-1400 px. Utilizar espacios generosos, grillas responsivas y un sistema de radios coherente. Propuesta de partida: 8 px en controles pequeños, 12 px en botones y 20 px en superficies; adaptar a los tokens existentes.
- Fondos con profundidad sutil, iluminación coherente con Doxa y superficies sobrias. Evitar neón excesivo, glassmorphism generalizado, efectos gratuitos y tarjetas genéricas repetidas.
- No utilizar dashboards recreados como si fueran capturas del producto, logotipos de clientes ficticios ni números de adopción sin evidencia.

### 3.4 Dirección de Doxa

La dirección visual prevista para Doxa Pulse es una silueta de burbuja de conversación flotante, cuerpo midnight/graphite, visor oscuro con ojos blancos expresivos, micrófono y detalles dorados, manos minimalistas, credencial frontal y luces secundarias discretas. La referencia visual canónica no está disponible en este entregable: contrastar estos detalles y proporciones con ella cuando se facilite, sin inventar el diseño definitivo ni convertirlo en un robot genérico. El nombre visible será Doxa; Doxa Pulse queda como nombre interno de la dirección artística.

Doxa aparece en momentos específicos del relato, no como widget persistente que interrumpe la navegación. La interacción utiliza renders WebP transparentes, cambios de pose y transformaciones 2D, no un modelo tridimensional en tiempo real.

## 4. Arquitectura de información y contenido

El orden siguiente es el alcance funcional aprobado. Los identificadores de sección y anchors se determinan al implementar; el acceso CRM usa `/login`.

### 4.1 Navbar

- Identidad Agendoxa, enlaces Producto, Doxa y Cómo funciona, y CTA de acceso al CRM.
- Sticky con fondo translúcido al desplazarse, siempre con contraste suficiente.
- Menú mobile accesible, foco visible, navegación por teclado y cierre mediante Escape cuando aplique.
- El acceso «Probar CRM» apunta a `/login` cuando su flag está activado.

### 4.2 Hero

Composición desktop de titular y acciones a la izquierda y Doxa de gran escala a la derecha. En mobile se reordena en una columna, preservando la comprensión y la disponibilidad de los CTAs.

**H1 aprobado:** Tus turnos, en piloto automático.

**Subtítulo propuesto:** Automatizá tus reservas por WhatsApp y administrá tu negocio desde un solo lugar.

- **CTA primario:** Hablar con Doxa.
- **CTA secundario:** Probar CRM.

Doxa flota suavemente y presenta reacciones discretas al puntero en dispositivos compatibles. El hero debe mostrar titular, propuesta de valor y acciones sin scroll en tamaños desktop representativos. Evitar tarjetas flotantes numerosas, estadísticas ficticias o fondos que compitan con el personaje. El asset principal tiene prioridad de carga y dimensiones reservadas.

### 4.3 Conocé a Doxa / Cómo funciona

Una demostración ilustrativa animada muestra la secuencia realista de una reserva, con Doxa cambiando de expresión:

1. El cliente solicita un turno por WhatsApp.
2. Doxa ofrece opciones de disponibilidad.
3. El cliente elige una opción y confirma explícitamente.
4. La conversación ilustrativa finaliza con una reserva confirmada.

Ejemplo de copy (ficticio):

- Cliente: «Hola, ¿tenés turno para mañana?»
- Doxa: «Tengo disponibilidad a las 10:30 y a las 16:00. ¿Qué horario preferís?»
- Cliente: «A las 16:00».
- Doxa: «¿Te confirmo el turno para mañana a las 16:00?»
- Cliente: «Sí, confirmame».
- Doxa: «Tu turno quedó confirmado para mañana a las 16:00».

Los horarios son ejemplos, no disponibilidad real. Identificar la sección como ejemplo o demostración ilustrativa. No enviar mensajes ni crear reservas desde esta animación; la prueba real ocurre en WhatsApp. Ofrecer una forma accesible de avanzar o repetir y una alternativa legible sin movimiento. CTA hacia la demostración real.

### 4.4 Presentación del CRM

**Titular propuesto:** Tu negocio, en un solo lugar.

Utilizar capturas auténticas del CRM de Agendoxa obtenidas con datos ficticios o sanitizados, acompañadas de animaciones de entrada o transiciones. Mostrar la agenda y otras pantallas existentes que el agente confirme. No mostrar secretos, teléfonos reales, clientes identificables, sesiones ni información comercial privada.

Incluir CTA «Probar CRM». No inventar una interfaz ni presentar una pantalla de marketing como funcional.

### 4.5 Funcionalidades

**Titular propuesto:** Todo lo que necesitás para organizar tus turnos.

Bento asimétrico con una celda principal para agenda y celdas complementarias para WhatsApp, clientes, recordatorios y gestión operativa. La lista y el copy final deben contrastarse con las capacidades efectivamente desplegadas; no promocionar funciones de roadmap como disponibles. Variar escala y contenido, sin huecos de relleno. Combinar capturas reales, poses de Doxa y elementos visuales del producto.

### 4.6 Adaptado a tu negocio

Selector interactivo de tres rubros: barberías, estética y canchas deportivas. Al cambiar de rubro se actualiza el ejemplo de conversación, servicio solicitado y contexto visual. El cambio no realiza consultas reales ni modifica el destino de WhatsApp aprobado.

| Rubro | Ejemplo de servicio |
|---|---|
| Barberías | Corte de cabello |
| Estética | Turno de tratamiento estético |
| Canchas | Reserva de cancha |

Los ejemplos son ilustrativos. Mantener una opción inicial clara, selección mediante teclado y presentación mobile sin desbordes. Implementar sin depender del scroll animado para acceder al contenido.

### 4.7 Equipo

Sección breve cerca del cierre que reconoce al equipo de desarrollo. El agente debe obtener del responsable o del repositorio los nombres y roles autorizados, y utilizar fotografías únicamente si están disponibles y aprobadas. No transformar la sección en un catálogo técnico ni atribuir el producto a Onflow Labs como empresa desarrolladora.

### 4.8 CTA final y footer

- Repetir las dos intenciones de acceso: «Hablar con Doxa» y «Probar CRM», con los mismos destinos y flags del hero.
- Doxa en una pose positiva de cierre.
- Footer compacto con identidad Agendoxa, navegación útil y aviso de demostración aprobado. No añadir precios ni enlaces legales ficticios.
- El contacto por WhatsApp puede identificarse como el número de Onflow Labs para evitar confusión al abrir la aplicación, sin co-branding de la página.

## 5. Motion y experiencia de interacción

GSAP y ScrollTrigger son la elección aprobada para el movimiento principal (D39B). Verificar dependencias, compatibilidad y convenciones del repositorio antes de incorporar paquetes. CSS puede cubrir estados de interacción y degradaciones simples. No sumar otro motor de animación para los mismos efectos sin justificación.

| Momento | Movimiento | Propósito |
|---|---|---|
| Hero | Entrada escalonada, flotación suave y parallax moderado de Doxa | Presentar el personaje y jerarquizar el mensaje |
| Conversación ilustrativa | Revelado secuencial y cambios de expresión | Explicar la progresión de una reserva |
| CRM | Transición de capturas al entrar en viewport | Mostrar el producto sin distraer |
| Bento | Revelado breve por grupos, hover discreto | Organizar la exploración visual |
| Rubros | Transición entre ejemplos y poses | Comunicar cambio de contexto |
| CTA | Feedback hover, focus y pressed | Confirmar interacción |

- Animar preferentemente transform y opacity; evitar animar propiedades que disparen layout por frame.
- Aislar animaciones y APIs del navegador en componentes cliente cuando corresponda. Registrar y limpiar instancias, timelines, listeners y ScrollTriggers al desmontar o cambiar de breakpoint.
- Respetar `prefers-reduced-motion`: desactivar parallax, flotación automática, pinning y scrubbing no esenciales; mantener todo el contenido y las acciones accesibles.
- No bloquear el scroll nativo ni hacer depender la navegación del estado de una animación.
- Evitar efectos pesados en mobile, interacciones dependientes del hover y re-renderizados continuos para seguir el cursor.

## 6. Demostración real por WhatsApp

### 6.1 Flujo aprobado

Landing → «Hablar con Doxa» → WhatsApp de Onflow Labs → mensaje precompletado → Doxa → consulta de disponibilidad real → elección → confirmación del visitante → reserva persistida.

Mensaje aprobado para precompletar:

> Hola, quiero probar Agendoxa agendando una llamada.

El enlace abre WhatsApp con un mensaje editable; el visitante decide enviarlo. No implica envío automático ni reserva automática por abrir el enlace. El número debe obtenerse de configuración pública autorizada, en formato internacional compatible con el enlace de WhatsApp, sin inventarlo.

### 6.2 Reservas en el negocio real

La experiencia usa el mismo negocio real de Onflow Labs, sin otro tenant, infraestructura ni base. No hay servicio, disponibilidad ni flujo exclusivos de demostración. Las reservas hechas por WhatsApp persisten y ocupan cupos reales; pueden producir los efectos normales que permitan las capacidades verificadas. No asumir que esas capacidades ya están implementadas ni inventar excepciones para la demo. La confirmación y demás reglas normales del producto siguen aplicando.

Nahuel controla y verifica manualmente el destino, las capacidades y los efectos reales antes de activar el acceso. La landing no implementa ni prueba ese flujo real.

### 6.3 Estados y degradación

- Flag apagado, destino no configurado o indisponibilidad conocida: acceso no operativo y aviso comprensible; ofrecer «Probar CRM» si su flag está habilitado.
- Flag activado manualmente por Nahuel y destino configurado: CTA habilitado con el enlace autorizado.
- Disponibilidad desconocida: no mostrar un indicador de conexión verificada. Proponer una señal confiable de disponibilidad si existe; no inventar un endpoint ni exponer información operativa sensible.
- La verificación real corresponde a Nahuel fuera de esta entrega. No enviar mensajes ni crear reservas reales durante el desarrollo o las pruebas de la landing.

## 7. Acceso al CRM de evaluación

«Probar CRM» lleva a `/login` y reutiliza el acceso existente. Su flag es independiente del de WhatsApp y está apagado inicialmente; solo Nahuel lo activa manualmente tras controlar y verificar las condiciones de acceso y seguridad.

La evaluación de Devlights ocurre en el mismo negocio real de Onflow Labs. Las credenciales de evaluación pueden ser públicas solo después de la autorización de Nahuel. La cuenta debe tener permisos funcionales, excepto WhatsApp, seguridad y acceso a Nahuel. Permanece vigente hasta su baja manual. La limpieza es manual y los datos se conservan hasta el fin de la evaluación. No se promete aislamiento de los datos o de las operaciones del negocio.

La landing incluye un aviso breve que informa el registro de datos durante la evaluación, su conservación hasta el fin de esta y su eliminación manual posterior. La revisión de permisos efectivos, credenciales, datos y seguridad corresponde a Nahuel antes de habilitar el acceso; no forma parte de la implementación ni de las pruebas reales de esta entrega.

## 8. Assets y gestión de contenido

Los adjuntos del responsable son la referencia canónica de identidad visual, pero no se cuenta aquí con esos insumos ni con renders individuales verificados. Deben facilitarse al implementador; no inventar sus detalles. También faltan la verificación de capturas sanitizadas y los nombres, roles y fotografías autorizados del equipo.

| Asset | Uso | Formato / tamaño orientativo |
|---|---|---|
| Doxa principal / saludando | Hero | WebP con alpha, hasta 1600 × 1600 |
| Doxa escuchando / atento | Conversación | WebP con alpha, 800-1200 px |
| Doxa trabajando / procesando | Narrativa y funcionalidades | WebP con alpha, 800-1200 px |
| Doxa agendando | Reserva y rubros | WebP con alpha, 800-1200 px |
| Doxa confirmando / feliz | Cierre de la demostración | WebP con alpha, 800-1200 px |
| Doxa entusiasmado | CTA final | WebP con alpha, 800-1200 px |
| Avatar Doxa | Conversación de ejemplo | WebP, hasta 512 × 512 |
| Capturas CRM reales | Presentación y bento | WebP, tamaño según colocación |
| Marca y favicon | Navbar y navegador | SVG o formato existente aprobado |
| Open Graph | Vista previa al compartir | 1200 × 630 px |
| Fotografías del equipo | Sección de equipo, si autorizadas | WebP optimizado |

Generar o preparar las poses individualmente preservando la hoja de personaje. No usar la hoja completa como asset principal ni recortar con pérdida de calidad cuando se requiera un render de mayor tamaño. Revisar bordes alpha, iluminación, halos y legibilidad en ambos temas. Los assets se alojan en el directorio público de la aplicación web, según estructura propuesta por el agente. Carga diferida fuera del hero y tamaños responsivos.

## 9. Arquitectura y propuesta de rutas

### 9.1 Requisitos técnicos aprobados

- Mantener la aplicación web existente en el monorepo; no crear una aplicación o repositorio nuevo por defecto.
- Reutilizar componentes, tokens y convenciones existentes; crear componentes de marketing específicos solo cuando haga falta.
- Mantener aislada la landing de layouts privados y evitar cambios globales que alteren el CRM.
- GSAP/ScrollTrigger como motor de motion aprobado. Revisar el manifiesto y lockfile antes de añadir dependencias.
- Destino público de WhatsApp configurable y flags independientes para ambos accesos, apagados por defecto; solo Nahuel decide su activación manual. No exponer secretos mediante configuración cliente.
- La [guía de activación](landing/activacion.md) documenta los flags y los datos de evaluación que pueden hacerse públicos. La propuesta inicial de pasar siempre por el aviso fue sustituida por el contacto directo de la variante A cuando WhatsApp está habilitado y el destino es válido.
- Mantener rendering servidor para contenido estático cuando sea compatible y limitar las islas cliente a interacciones, tema y animaciones que lo requieran.

### 9.2 Decisiones delegadas al agente con acceso al repositorio

Antes de implementar, inspeccionar las rutas, layouts, configuración pública, componentes, fuentes, estilos y flujo de despliegue pertinentes. Presentar una propuesta breve con:

| Tema | Qué debe proponer el agente |
|---|---|
| Landing pública | Layout y grupos de rutas para `/`, preservando `/login`, fichas públicas y CRM |
| CRM | Enlace a `/login` y presentación del estado del acceso según su flag |
| Secciones | Anchors e identificadores coherentes con la navegación |
| Demo WhatsApp | Configuración del destino público autorizado y estado de su flag |
| Demo CRM | Estado de su flag y presentación del aviso de evaluación |
| Código y assets | Ubicación y organización de componentes, estilos, hooks de motion y archivos públicos |
| Publicación | Rama base, flujo de PR, configuración requerida, smoke tests y procedimiento de despliegue |

No imponer nombres de archivos, variables ni nuevas APIs. No cambiar rutas existentes, autenticación, permisos ni comportamiento del producto. No confundir el dominio objetivo con una arquitectura interna verificada.

## 10. SEO, accesibilidad, privacidad y rendimiento

- Metadata con título, descripción, canonical cuando corresponda, Open Graph, favicon y tarjetas sociales; sitemap y robots coherentes con el despliegue real. No indexar áreas privadas ni exponer datos de evaluación en metadata. Robots no sustituye autenticación.
- Datos estructurados pertinentes a la aplicación o sitio; no inventar precios, valoraciones, organización legal o disponibilidad comercial.
- Un H1, jerarquía semántica, navegación por teclado, enlace de salto al contenido, foco visible, controles etiquetados, textos alternativos y targets táctiles adecuados (objetivo 44 × 44 CSS px).
- WCAG AA como piso, incluyendo contraste de texto normal de 4.5:1 y componentes/estados gráficos relevantes de 3:1. Probar ambos temas y reducción de movimiento.
- Sin analítica en esta versión.
- Incluir un aviso breve de demostración: salida a WhatsApp, carácter de evaluación y registro, conservación hasta el fin de la evaluación y eliminación manual posterior de datos. No inventar textos legales aprobados ni presentar el aviso como sustituto de obligaciones aplicables.
- Objetivos de rendimiento: LCP ≤ 2.5 s, CLS ≤ 0.1 e INP ≤ 200 ms cuando exista medición de campo representativa. Medir LCP/CLS en laboratorio con configuración documentada y utilizar pruebas de interacción como diagnóstico de INP; no afirmar resultados de campo antes de disponer de ellos. Optimizar imágenes, fuentes y JS y evitar cargar escenas pesadas en el primer render.

## 11. Criterios de aceptación

| ID | Criterio verificable |
|---|---|
| LAND-01 | La landing pública está en `/` y preserva `/login`, las fichas públicas y el CRM. |
| LAND-02 | Se respeta la identidad independiente de Agendoxa, la paleta, Space Grotesk + Geist y el H1 aprobado. Doxa conserva su diseño original. |
| LAND-03 | El hero y los dos CTAs son visibles y utilizables en tamaños desktop representativos; mobile no presenta desbordes ni controles inaccesibles. |
| LAND-04 | Navbar sticky y navegación entre secciones funcionales, con comportamiento mobile y foco accesible. |
| LAND-05 | Los temas claro y oscuro responden a la preferencia del sistema, mantienen contraste y no afectan el CRM. |
| LAND-06 | La conversación ilustrativa muestra solicitud, opciones, selección, confirmación y resultado; se identifica como ejemplo y no ejecuta operaciones reales. |
| LAND-07 | El CRM se presenta con capturas reales sanitizadas, y las funcionalidades anunciadas corresponden a capacidades verificadas. |
| LAND-08 | El bento es asimétrico y el selector de rubros cambia correctamente el ejemplo sin modificar el flujo real. |
| LAND-09 | Existe sección de equipo breve, CTA final y footer con aviso de demostración. No hay precios, tracking ni afirmaciones ficticias. |
| LAND-10 | Los renders individuales de Doxa tienen calidad suficiente, fondo transparente donde aplique y no producen artefactos visibles en ambos temas. |
| LAND-11 | GSAP/ScrollTrigger proporciona motion significativo, limpio y degradable; reduced motion conserva toda la información y los controles. |
| LAND-12 | Cuando está habilitado y configurado, «Hablar con Doxa» abre el destino autorizado con el texto aprobado, sin enviar mensajes automáticamente. |
| LAND-13 | Los dos flags son independientes y están apagados por defecto; solo Nahuel controla su activación manual. |
| LAND-14 | La ausencia de configuración, flag apagado o indisponibilidad conocida de WhatsApp presenta un estado comprensible, sin afirmar disponibilidad no verificada. |
| LAND-15 | «Probar CRM», cuando está habilitado, apunta a `/login` sin cambiar el flujo existente. |
| LAND-16 | La landing comunica que las reservas de WhatsApp utilizan disponibilidad real y pueden producir efectos normales según las capacidades verificadas. |
| LAND-17 | El aviso breve informa el registro, la conservación hasta fin de evaluación y la eliminación manual posterior de los datos. |
| LAND-18 | La validación de la landing no crea reservas ni modifica o prueba cuentas, permisos, sesiones, cuotas o infraestructura real. |
| LAND-19 | Metadata, Open Graph, favicon, sitemap y robots son correctos para el entorno, sin enlaces ficticios ni contenido privado indexable. |
| LAND-20 | Validación visual en desktop/tablet/mobile y ambos temas; navegación por teclado, contraste y reduced motion revisados. |
| LAND-21 | Lint, typecheck, build y pruebas relevantes pasan según los scripts existentes; no se introducen regresiones en CRM ni autenticación. |
| LAND-22 | Se documentan mediciones de rendimiento, problemas detectados y evidencia visual reproducible; se corrigen regresiones atribuibles a la feature antes del cierre. |
| LAND-23 | La configuración pública de la landing no contiene secretos; los destinos se verifican sin realizar operaciones reales. |
| LAND-24 | La feature se entrega en un PR revisable; cualquier despliegue y smoke de la landing requiere autorización y sigue el procedimiento del repositorio. |

La entrega de la landing no depende de habilitar ni probar las demostraciones reales. Nahuel verifica y resuelve los hallazgos de seguridad antes de habilitar cada acceso; mientras tanto, sus flags permanecen apagados.

## 12. Entrega y validación

### Antes de codificar

El agente debe presentar la propuesta técnica de la sección 9.2 y verificar dependencias, disponibilidad de assets y comportamiento de despliegue. Registrar el destino WhatsApp y los insumos autorizados que falten; no inventarlos.

### Durante la implementación

Organizar el trabajo en etapas dentro de una misma feature: fundamentos visuales, composición y assets, interacciones, configuración de accesos, validaciones y documentación. Mantener un único PR revisable; informar hallazgos de seguridad a Nahuel sin ampliar el alcance ni bloquear la landing.

### Evidencia de cierre

- Resumen del diseño y de las decisiones técnicas, incluyendo rutas efectivas y cambios de dependencias.
- Capturas desktop, tablet y mobile en claro y oscuro, y evidencia de interacciones y reduced motion.
- Resultados de lint, typecheck, build, pruebas relevantes y revisión de accesibilidad/rendimiento.
- Evidencia de estados apagados y comportamiento de los accesos mediante dobles o configuración no operativa, sin pruebas reales de cuentas, reservas ni infraestructura.
- Lista de variables necesarias sin valores secretos, assets faltantes y procedimiento de publicación/rollback conforme al repositorio.
- Si se autoriza el despliegue, smoke postdeploy de la landing y navegación sin acciones reales. Este PRD no autoriza push, merge, despliegue, activación ni envíos reales por sí mismo.

## 13. Trazabilidad de decisiones

Las decisiones explícitas en el cuerpo de este documento prevalecen sobre formulaciones anteriores incompatibles. No se dispone de la fuente canónica del contenido de D05–D07; no se atribuyen contenidos a esos identificadores.

| ID | Opción | Decisión |
|---|---|---|
| D01 | C | Presentación académica y captación comercial con demo funcional |
| D02 | B | CRM y plataforma integral de turnos con IA |
| D03 | C | Cualquier negocio con reservas, destacando tres rubros |
| D04 | A | Marca Agendoxa completamente independiente |
| D08 | A | Space Grotesk + Geist |
| D09 | C | Motion alto controlado |
| D10 | B | Doxa protagonista de la narrativa |
| D11 | C | Doxa público, Doxa Pulse interno |
| D12 | A | Renders WebP transparentes y animación 2D (motor refinado por D39) |
| D13 | B | Flotación, reacción discreta al cursor y cambios de pose |
| D14 | B | Generar poses individuales conservando el diseño |
| D15 | A | Hero dividido, texto izquierda y Doxa derecha |
| D16 | D | Tus turnos, en piloto automático |
| D17 | — | CTA principal «Hablar con Doxa» |
| D18 | A | Producto, Doxa, Cómo funciona y acceso CRM |
| D19 | B | Navbar sticky con fondo translúcido al scroll |
| D20 | B | Landing completa |
| D21 | B | Conversación animada y acceso a prueba real |
| D22 | C | Capturas reales del CRM, animación y acceso |
| D23 | A | Bento asimétrico |
| D24 | B | Selector interactivo por rubro |
| D25 | A | Sin precios |
| D26 | B | Sección breve de equipo |
| D27 | A | WhatsApp real de Onflow Labs |
| D28 | A | Hola, quiero probar Agendoxa agendando una llamada. |
| D29 | — | Reserva en el flujo normal del negocio real |
| D30 | — | Disponibilidad real, sin capacidad separada de demo |
| D31 | A | Aviso de indisponibilidad y alternativa CRM |
| D32 | — | CRM y negocio reales de Onflow Labs |
| D33 | — | Credenciales públicas de evaluación solo tras autorización de Nahuel |
| D34 | — | Permisos funcionales, salvo WhatsApp, seguridad y acceso a Nahuel |
| D35 | — | Limpieza manual y conservación hasta fin de evaluación |
| D36 | — | Flags independientes; experiencias sobre el mismo negocio real |
| D37 | — | Landing en `/`, preservando `/login`, fichas y CRM |
| D38 | A | Reutilizar componentes existentes y añadir específicos |
| D39 | B | GSAP y ScrollTrigger como motor principal |
| D40 | A | Assets optimizados en public |
| D41 | A | Configuración de enlaces por variables de entorno |
| D42 | A | Español argentino |
| D43 | B | Desktop, tablet y mobile adaptados |
| D44 | B | SEO, metadata, Open Graph, favicon, sitemap, robots y datos estructurados |
| D45 | A | Sin analítica |
| D46 | B | Aviso de demostración únicamente como alcance legal elegido |
| D47 | B | Validación técnica, visual, responsive, accesibilidad, rendimiento y enlaces |
| D48 | A | Una feature, un PR revisable |
| D49 | A | Flujo de ramas existente y despliegue en VPS |
| D50 | B | PRD completo, sin ExecPlan obligatorio en el mismo documento |

## 14. Pendientes y límites de este PRD

1. Nahuel verifica destino, capacidades, efectos y seguridad de cada experiencia antes de activar manualmente su flag. La landing puede entregarse y publicarse independientemente.
2. El número público pendiente ya tiene un valor predeterminado en la [guía de activación](landing/activacion.md). La conexión efectiva con Doxa requiere verificación independiente.
3. Las [capturas de FusionDevs](landing/fusiondevs/README.md) están disponibles como referencia de composición. Las imágenes de Doxa fueron aportadas por Nahuel en `apps/web/public/doxa-agent/`; quedan por preparar los renders individuales que se usen en la implementación, las capturas CRM sanitizadas y el contenido autorizado del equipo.
4. No está disponible la fuente canónica del contenido de D05–D07; sus identificadores no se atribuyen a decisiones supuestas.
5. Las obligaciones de privacidad aplicables a las experiencias reales deben verificarse antes de habilitarlas; el aviso breve no sustituye esa revisión.
