# PRD — Agendoxa Functional Pilot

## 0. Información del documento

| Campo | Valor |
|---|---|
| Producto | Agendoxa |
| Incremento | Functional Pilot |
| Versión del PRD | 1.2.0 |
| Fecha | 14/12/2026 |
| Responsable | Nahuel Noir |
| Estado | Planificación general cerrada por el responsable de producto — implementación en pausa por indicación posterior |
| Primer negocio operativo | Onflowlabs |
| Rama de integración propuesta | `feat/functional-pilot-integration` |
| Proveedor de WhatsApp | WAHA / GOWS |
| Proveedor inicial de IA | Groq |
| Base de datos | PostgreSQL |
| Objetivo comercial | 15/12/2026, para el ofrecimiento a la barbería; no es un gate ni una fecha confirmada de lanzamiento |

**Prioridad inmediata:** evaluación funcional de Devlights con Onflowlabs. La aprobación de alcance no acredita implementación, aceptación de equipo para cambios compartidos, F7 ni autorización de promoción o activación. Véanse las [especificaciones propuestas](../design-docs/functional-pilot-specifications.md) y el [ExecPlan](../exec-plans/active/functional-pilot.md).

---

## 1. Resumen ejecutivo

Agendoxa es una plataforma multi-tenant de gestión de turnos y atención conversacional automatizada mediante WhatsApp.

El producto dispone de una arquitectura modular, infraestructura de despliegue, interfaces de CRM, persistencia, identidad, catálogo, clientes, reservas, mensajería y un agente conversacional construido sobre LangGraph.

Sin embargo, la auditoría previa a producción identificó integraciones incompletas, funcionalidades frontend respaldadas por mocks, ausencia de superficies operativas de mensajería y avisos, y validaciones pendientes con proveedores externos reales.

Este incremento tiene como finalidad completar las integraciones necesarias para disponer de una aplicación funcional de extremo a extremo, utilizando Onflowlabs como primer negocio operativo real.

No se pretende completar la totalidad del MVP comercial originalmente planificado, sino entregar un producto funcional de gestión de turnos por WhatsApp sin procesamiento de pagos ni señas.

## 2. Problema

La implementación actual dispone de numerosos módulos funcionales de manera individual, pero todavía no garantiza la operación integral del producto.

Los principales problemas identificados son:

- Configuración de WhatsApp desconectada de la API real.
- Ausencia de una bandeja operativa de conversaciones.
- Ausencia de control humano del agente desde el CRM.
- Confirmaciones de reservas que pueden no generar avisos internos.
- Configuración productiva del agente insuficientemente protegida frente a modelos simulados y checkpoints no persistentes.
- Falta de validación integral con WAHA, Groq y LangGraph sobre el candidato final.
- Riesgos en los procedimientos de despliegue, migración y recuperación.
- Experiencia de evaluación insuficiente cuando el CRM carece de datos.

El incremento deberá resolver estos problemas reutilizando las implementaciones, contratos, decisiones de arquitectura y reglas de negocio existentes.

## 3. Visión del producto

Permitir que un negocio centralice su atención por WhatsApp, delegue la gestión de turnos en un agente inteligente y supervise sus operaciones desde un CRM conectado a datos reales.

El cliente deberá poder comunicarse naturalmente con el negocio mediante WhatsApp, mientras que Agendoxa interpreta sus solicitudes, consulta información, ejecuta operaciones autorizadas y mantiene sincronizado el estado del negocio.

El personal deberá conservar el control sobre las conversaciones y las operaciones realizadas por el agente.

## 4. Objetivos

### 4.1. Objetivo principal

Entregar una versión desplegada y funcional de Agendoxa que permita a Onflowlabs operar su atención y gestión de citas mediante WhatsApp real, utilizando LangGraph, Groq, WAHA/GOWS y PostgreSQL.

### 4.2. Objetivos secundarios

- Proporcionar una experiencia completa de evaluación del producto.
- Eliminar la dependencia de mocks durante la ejecución productiva.
- Verificar la persistencia real de las operaciones.
- Integrar las funcionalidades existentes de frontend y backend.
- Garantizar el control humano de las conversaciones.
- Generar avisos internos confiables sobre operaciones relevantes.
- Mantener una arquitectura reutilizable para incorporar nuevos negocios.
- Validar el producto antes de ofrecerlo comercialmente a una barbería.

### 4.3. No objetivos

Este incremento no pretende:

- Rediseñar la arquitectura general.
- Reimplementar módulos funcionales.
- Crear un producto exclusivo para Onflowlabs.
- Completar todos los módulos del MVP original.
- Introducir nuevos proveedores de WhatsApp.
- Implementar funcionalidades ajenas al circuito principal.

## 5. Usuarios y actores

| Actor | Descripción |
|---|---|
| Administrador | Responsable de configurar y supervisar el negocio. |
| Personal operativo | Usuario autorizado para gestionar clientes, reservas y conversaciones. |
| Cliente | Persona que solicita información o turnos mediante WhatsApp. |
| Evaluador | Usuario con acceso restringido para probar las funcionalidades habilitadas del CRM. |
| Doxa | Agente conversacional responsable de interpretar solicitudes y ejecutar operaciones autorizadas. |
| Operador de plataforma | Responsable de infraestructura, aprovisionamiento, mantenimiento y recuperación. |

Los roles deberán respetar el modelo de identidad, membresías y permisos existente.

No se introducirán roles adicionales innecesarios si los mecanismos actuales permiten representar estos accesos de forma segura.

## 6. Alcance funcional

### RF-01 — Landing institucional

**Prioridad: P0**

La landing de Agendoxa deberá encontrarse disponible en el dominio productivo.

Deberá permitir:

- Conocer las funcionalidades principales del producto.
- Visualizar la presentación de Doxa.
- Acceder al CRM como parte del personal.
- Acceder a la experiencia CRM de Devlights con una identidad de evaluación autorizada y revocable.
- Contactar con Onflowlabs mediante WhatsApp cuando se autorice ese acceso, sin confundirlo con el chat guionado ni con el acceso al CRM.

La conversación guionada de Doxa en la landing seguirá siendo una demostración visual independiente del agente productivo.

No deberá ejecutar operaciones reales ni presentarse como una conversación productiva.

### RF-02 — Aprovisionamiento de Onflowlabs

**Prioridad: P0**

Onflowlabs será el primer tenant operativo real.

Deberá disponer de:

- Identidad y configuración comercial.
- Administradores y membresías.
- Servicios reales.
- Recursos necesarios para prestar dichos servicios.
- Horarios y políticas de disponibilidad.
- Configuración de reservas.
- Conexión de WhatsApp.
- Configuración operativa del agente.

Onflowlabs será el único tenant productivo. No se creará otro negocio de demostración ni se desplegará otra instalación para los evaluadores. Los fixtures y tenants técnicos descartables de las pruebas locales no son experiencias de evaluación desplegadas.

La configuración deberá utilizar las capacidades existentes de Agendoxa, evitando condiciones especiales o valores de Onflowlabs codificados directamente en los módulos de dominio.

### RF-03 — CRM con datos reales

**Prioridad: P0**

El CRM deberá consumir exclusivamente las APIs reales para las funcionalidades incluidas en este incremento.

Deberá permitir:

- Iniciar y cerrar sesión.
- Consultar el inicio operativo.
- Visualizar la agenda.
- Gestionar reservas mediante las operaciones incluidas en el alcance.
- Consultar y gestionar clientes.
- Administrar servicios y recursos.
- Configurar horarios y disponibilidad.
- Administrar personal y permisos.
- Consultar la configuración del negocio.

Las operaciones deberán persistir en PostgreSQL y conservar sus resultados después de recargar la interfaz o reiniciar los servicios.

Las funcionalidades todavía no implementadas deberán encontrarse deshabilitadas, ocultas o claramente identificadas como no disponibles.

No deberán aparentar funcionamiento mediante datos simulados.

### RF-04 — Dataset de evaluación

**Prioridad: P0**

Deberá existir un mecanismo de aprovisionamiento idempotente de datos sintéticos persistidos en PostgreSQL.

El objetivo será proporcionar una experiencia de evaluación suficientemente completa, evitando que el CRM se encuentre vacío.

El dataset podrá incluir:

- Clientes ficticios.
- Reservas históricas.
- Reservas completadas.
- Reservas canceladas.
- Actividad operativa de ejemplo.
- Datos necesarios para alimentar las vistas y estadísticas existentes.

Las estadísticas deberán derivarse de registros persistidos, no de valores estáticos incorporados en el frontend.

Los datos sintéticos deberán:

- Ser identificables.
- Poder retirarse de la experiencia de evaluación de forma controlada mediante revocación de acceso o retiro de visibilidad.
- No duplicarse al ejecutar nuevamente el aprovisionamiento.
- No desencadenar comunicaciones externas.
- No interferir con la disponibilidad comercial real.
- No afectar clientes, conversaciones o reservas legítimas.

El dataset no deberá reemplazar la configuración comercial efectiva de Onflowlabs.

Onflowlabs tendrá dos cuentas de acceso al piloto: Nahuel, administrador principal con acceso completo, y `evaluador@devlights.com`, con un rol personalizado del RBAC existente. El evaluador tendrá acceso amplio al CRM, pero no podrá eliminar el tenant, eliminar o desvincular la conexión de WhatsApp, elevar sus privilegios, modificar la cuenta del administrador principal ni eludir esas restricciones por API u otra vía. Aprovisionar la contraseña fuera del código y no publicarla en la landing, los logs ni la evidencia. **Decisiones del 2026-12-14 (evaluación MVP):** *D-B:* la contraseña del evaluador es la única que se publica, en el README, y se rota o se da de baja antes de abrir el negocio a clientes reales; las del dueño y del staff nunca se commitean y se ingresan por entorno o consola. Además de esas cuentas existe una cuenta de rol Staff (agenda, reservas y clientes). El acceso amplio no autoriza exponer secretos o información privada. Las acciones de evaluación y el retiro del dataset respetarán la inmutabilidad del historial; cualquier eliminación permitida de datos personales sigue el procedimiento manual de RF-13. *D-A:* mientras no haya clientes reales ni WhatsApp abierto a clientes, el dataset de demo de Onflowlabs ([referencia](demo-tenant.md)) puede aplicarse sobre el negocio operativo; antes de abrirlo a clientes es obligatorio cancelar por la API las reservas ficticias futuras, retirar los bloqueos de capacitación y no correr nuevas ediciones (el historial ficticio permanece). Fuera de esa ventana, no ejecutar el seed general de demo sobre el negocio operativo.

### RF-05 — Administración real de WhatsApp

**Prioridad: P0**

El CRM deberá disponer de una interfaz conectada a la API real de administración de WhatsApp.

El administrador autorizado deberá poder:

- Consultar las conexiones existentes.
- Crear conexiones según los contratos vigentes.
- Consultar el estado de una conexión.
- Obtener y visualizar el código QR.
- Vincular una cuenta de WhatsApp.
- Consultar el estado de conectividad.
- Pausar o reactivar la operación según las capacidades existentes.
- Administrar la activación del agente.
- Retirar una conexión cuando corresponda y distinguir ese estado del cierre de la sesión del proveedor.

La interfaz deberá representar estados de carga, errores, desconexiones y expiración del QR.
La pausa es administrativa; la desconexión es técnica. Reactivar, retirar y cerrar la sesión del proveedor no son la misma acción.

No deberá depender del adaptador mock utilizado actualmente en la configuración de WhatsApp.

### RF-06 — Integración productiva de WAHA

**Prioridad: P0**

WAHA será el proveedor inicial de comunicación con WhatsApp, utilizando el motor GOWS.

El sistema deberá permitir:

- Vincular el número real de Onflowlabs.
- Recibir mensajes entrantes.
- Enviar respuestas.
- Identificar correctamente la conexión de origen.
- Persistir los mensajes y conversaciones correspondientes.
- Procesar eventos duplicados de forma idempotente.
- Consultar el estado del canal.
- Gestionar desconexiones y fallos.
- Recuperar la operación de acuerdo con las garantías existentes.

Las respuestas deberán utilizar la conexión correspondiente a la conversación.

No deberá producirse un cambio automático de número durante la atención.

WAHA continuará siendo un adaptador de infraestructura detrás del contrato de mensajería existente.

### RF-07 — Agente conversacional real

**Prioridad: P0**

Doxa deberá operar mediante LangGraph utilizando Groq como proveedor inicial de modelos para Onflowlabs.

El agente deberá:

- Interpretar mensajes reales de WhatsApp.
- Identificar la intención del cliente.
- Mantener el contexto conversacional.
- Consultar información real del negocio.
- Utilizar las herramientas autorizadas de dominio.
- Solicitar información faltante.
- Solicitar confirmaciones cuando corresponda.
- Ejecutar exclusivamente operaciones permitidas.
- Derivar al personal cuando resulte necesario.
- Gestionar errores sin simular resultados exitosos.

La implementación deberá reutilizar los workflows, herramientas, políticas y mecanismos de admisión existentes.

Se autoriza Groq con conversaciones reales de Onflowlabs en `NODE_ENV=production`; esta decisión cambia la política vigente de evaluación sintética para este alcance, no autoriza a otros tenants ni elimina controles del runtime. Reutilizar exactamente el modelo Groq ya configurado y validado, sin nueva selección ni comparación. Verificar su disponibilidad, límites efectivos y tratamiento de datos según SPEC-04. No usar un ambiente de desarrollo para sortear controles.

La elección de Groq para Onflowlabs no deberá impedir la utilización futura de otros proveedores compatibles.

### RF-08 — Persistencia del agente

**Prioridad: P0**

El runtime productivo de LangGraph deberá utilizar checkpoints durables en PostgreSQL.

Deberá garantizar:

- Persistencia del contexto de ejecución.
- Recuperación conforme a las políticas existentes.
- Separación entre conversaciones y tenants.
- Prevención de operaciones duplicadas.
- Conservación de las referencias necesarias para auditar operaciones.
- Respeto por las interrupciones y el control humano.

Los checkpoints no deberán convertirse en la fuente canónica de reservas, clientes, mensajes u otros datos comerciales.

La activación del agente en producción deberá bloquearse si depende de modelos simulados o almacenamiento exclusivamente en memoria.

### RF-09 — Gestión conversacional de reservas

**Prioridad: P0**

Los clientes deberán poder gestionar turnos mediante WhatsApp utilizando información real del negocio.

El agente deberá poder:

- Consultar los servicios disponibles.
- Consultar disponibilidad.
- Ofrecer horarios válidos.
- Solicitar los datos necesarios.
- Crear reservas tras las confirmaciones correspondientes.
- Consultar reservas existentes.
- Cancelar reservas autorizadas.
- Reprogramar reservas autorizadas.

Todas las operaciones deberán ejecutarse mediante las herramientas y contratos reales del dominio.

Deberán respetarse las reglas existentes de disponibilidad, concurrencia, idempotencia, aislamiento, admisión y confirmación.

Una operación fallida no deberá comunicarse como exitosa.

Una reprogramación fallida no deberá provocar la pérdida del turno original.

La reserva deberá reflejarse en PostgreSQL y en las vistas correspondientes del CRM.

Si el servicio requiere seña, el agente no confirmará la reserva sin satisfacer esa política. Este piloto no procesa señas.

### Matriz mínima por canal (D12)

| Operación | CRM | WhatsApp |
|---|---|---|
| Consultar servicios y disponibilidad | Obligatorio | Obligatorio |
| Crear, consultar y cancelar reservas | Obligatorio | Obligatorio |
| Reprogramar reservas | Condicionado al esfuerzo; no es P0 mientras no se acepte su inclusión | Obligatorio |
| Gestionar clientes | Obligatorio | No aplica |
| Gestionar servicios, recursos y horarios | Obligatorio | No aplica |
| Gestionar personal y permisos | Obligatorio | No aplica |
| Configurar WhatsApp y consultar conversaciones | Obligatorio | No aplica |
| Enviar mensajes | Obligatorio | Obligatorio |
| Takeover | Obligatorio | Intervención humana nativa |
| Handback y consulta de avisos internos | Obligatorio | No aplica |
| Walk-ins específicos | Diferido | No aplica |

La matriz describe capacidades del producto, no permisos del evaluador. Evaluar el reuso de endpoint, componentes y formularios antes de comprometer la reprogramación CRM; su eventual exclusión no afecta el P0 de WhatsApp.

### RF-10 — Bandeja operativa de conversaciones

**Prioridad: P0**

El personal autorizado deberá disponer de una bandeja conectada al backend real de Mensajería.

La bandeja deberá permitir:

- Consultar conversaciones existentes.
- Visualizar mensajes entrantes y salientes.
- Identificar la conexión correspondiente.
- Consultar el estado de la conversación.
- Identificar si la conversación está bajo control humano o automatizado.
- Enviar respuestas manuales.
- Visualizar errores y estados relevantes de despacho.
- Acceder a las acciones de intervención humana.

La interfaz deberá utilizar datos reales y respetar los permisos existentes.

Los evaluadores no deberán acceder a conversaciones privadas de Onflowlabs.

### RF-11 — Control humano

**Prioridad: P0**

El personal autorizado deberá poder intervenir en las conversaciones.

El sistema deberá admitir:

- Takeover: transferencia del control al personal.
- Respuesta manual desde el CRM.
- Suspensión de nuevas operaciones automatizadas cuando corresponda.
- Supresión de respuestas pendientes según las políticas existentes.
- Handback: devolución del control al agente.

La transferencia del control deberá respetar los contratos de Mensajería, las admisiones de operaciones y las garantías de concurrencia existentes.

No se admitirán nuevas mutaciones automáticas durante el control humano. Una operación previamente admitida puede terminar o recuperarse con su autoridad y garantías originales. No se recuperan respuestas suprimidas al devolver el control ni se pueden retirar despachos ya entregados al proveedor. El takeover desde CRM no sustituye la detección de intervención humana nativa.

### RF-12 — Avisos internos

**Prioridad: P0**

Las operaciones comerciales relevantes ejecutadas mediante el agente deberán generar los avisos internos exigidos por las especificaciones existentes.

El sistema deberá:

- Publicar resultados comerciales durables.
- Generar avisos de forma idempotente.
- Persistir los avisos correspondientes.
- Permitir su consulta desde el CRM.
- Presentar la información necesaria para identificar la operación.
- Respetar el aislamiento entre negocios.

Cada confirmación, cancelación o reprogramación automática exitosa genera exactamente un aviso interno recuperable, aunque el despacho de WhatsApp falle o sea suprimido. No se genera tal aviso por adquirir un HOLD, por una operación fallida o por una acción manual; la acción manual confirma visualmente.

Los avisos no deberán depender exclusivamente de checkpoints de LangGraph ni de eventos efímeros en memoria.

### RF-13 — Despliegue productivo

**Prioridad: P0**

Agendoxa deberá poder desplegarse y mantenerse de forma segura en la infraestructura existente.

El despliegue deberá contemplar:

- Construcción reproducible.
- Gestión segura de secretos.
- Verificación de configuración.
- Detención efectiva de escritores cuando corresponda.
- Backups consistentes.
- Aplicación segura de migraciones.
- Verificación de disponibilidad de servicios.
- Smoke tests.
- Procedimiento de rollback.
- Restauración comprobada.
- Registro de resultados del despliegue.

La API, PostgreSQL, los workers y WAHA deberán operar conforme a la configuración autorizada.

Los servicios internos no deberán quedar expuestos públicamente de manera innecesaria.

Para Devlights, Nahuel opera incidentes manualmente. El mínimo incluye logs y consulta manual, health checks y estado de contenedores, HTTPS y secretos, permisos y aislamiento, auditoría crítica, procedimiento manual de eliminación y retención documentada, límites de Groq, fallos de WAHA/modelo y pausa manual del agente. Se exige detener y verificar escritores antes del backup de corte y las migraciones. Reusar los scripts existentes para un backup consistente y comprimido de PostgreSQL antes del despliegue y uno diario por cron, en almacenamiento privado del VPS con retención de siete días, comprobación de errores y permisos, restauración aislada y rollback básico. **RPO objetivo: 24 h; RTO objetivo: 2 h** para fallos cubiertos por backups locales; si el ensayo no los alcanza, informar la causa y la corrección mínima. No incorporar S3, servicios externos de backup, Sentry, Grafana, alertas automáticas, dashboards, alta disponibilidad ni infraestructura adicional.

## 7. Requerimientos no funcionales

| ID | Requerimiento | Prioridad |
|---|---|---|
| RNF-01 | Aislamiento multi-tenant | P0 |
| RNF-02 | Autenticación y autorización | P0 |
| RNF-03 | Persistencia durable | P0 |
| RNF-04 | Idempotencia de operaciones | P0 |
| RNF-05 | Consistencia transaccional | P0 |
| RNF-06 | Protección de secretos | P0 |
| RNF-07 | Ausencia de mocks en producción | P0 |
| RNF-08 | Recuperación ante fallos | P0 |
| RNF-09 | Observabilidad operativa | P0 |
| RNF-10 | Auditoría de operaciones críticas | P0 |
| RNF-11 | Privacidad de datos personales | P0 |
| RNF-12 | Mantenibilidad y modularidad | P0 |
| RNF-13 | Rendimiento conversacional conforme a las specs vigentes | P0 |
| RNF-14 | Compatibilidad con futuros tenants | P0 |

Los umbrales cuantitativos y mecanismos técnicos deberán conservar los criterios previamente establecidos por el proyecto o definirse explícitamente en las especificaciones de integración.

## 8. Arquitectura y restricciones técnicas

Se conservará la arquitectura existente de Agendoxa:

- Monorepo.
- Frontend Next.js.
- Backend NestJS.
- PostgreSQL.
- Drizzle ORM.
- LangGraph.
- Groq.
- WAHA/GOWS.
- pg-boss.
- Monolito modular con arquitectura hexagonal pragmática.
- Contratos compartidos y límites de propiedad por módulo.

### 8.1. Flujo principal

Cliente por WhatsApp → WAHA/GOWS → Mensajería → LangGraph/Groq → herramientas de dominio → PostgreSQL → CRM y avisos internos.

### 8.2. Restricciones

- No duplicar fuentes canónicas de información.
- No acceder directamente a la base de datos desde el frontend.
- No romper los límites entre módulos.
- No introducir dependencias circulares.
- No incorporar lógica comercial en el adaptador WAHA.
- No convertir LangGraph en el propietario de las operaciones comerciales.
- No introducir lógica específica de Onflowlabs en el núcleo del producto.
- No utilizar mocks ni modelos simulados en ejecución productiva.
- No modificar contratos o ADRs aceptados sin seguir el proceso de gobernanza.
- No exponer secretos, credenciales privadas ni conversaciones comerciales a evaluadores.
- No habilitar operaciones reales antes de satisfacer las compuertas de aceptación correspondientes.

Los dobles de prueba podrán conservarse para las suites automatizadas y los entornos aislados correspondientes.

## 9. Decisiones aprobadas

| ID | Decisión |
|---|---|
| D1 | Utilizar Onflowlabs como primer negocio operativo real, sin tenant demostrativo adicional. |
| D2 | Utilizar Groq como proveedor inicial de IA para Onflowlabs. |
| D3 | Utilizar el WhatsApp real de Onflowlabs mediante WAHA/GOWS. |
| D4A | Conservar los dobles de prueba y prohibir su utilización en producción. |
| D5A | Aprovisionar datos sintéticos persistidos mediante un mecanismo idempotente. |
| D6A | Implementar mediante un único worktree con entregas incrementales. |
| D7A | Permitir validaciones aisladas y habilitar mutaciones productivas únicamente tras cerrar bloqueos y aprobar F7. |
| D8A | Completar primero los carriles de Nahuel y Nuria; asumir posteriormente los pendientes de Agus y Gonza. |
| D9 | Groq autorizado para conversaciones reales de Onflowlabs, con controles productivos y checkpoints durables (RF-07/08). |
| D10 | Un único tenant productivo y una sola instalación de evaluación; datos sintéticos persistentes con garantías de RF-04. |
| D11 | F7 local con servicios reales y participación manual de Nahuel; después integración, promoción y comprobación productiva separada (§11). |
| D12 | Matriz mínima por canal; reprogramación CRM condicionada, walk-ins y finanzas diferidos. |
| D13 | Mínimo operativo para Devlights, recuperación básica medida y operación manual por Nahuel (RF-13). |
| D14 | Nahuel asume los cuatro carriles en dos etapas y un worktree aislado, con entregas incrementales y gobernanza vigente (§11). |
| D15 | Nahuel y un evaluador con rol personalizado; acceso amplio sujeto a las prohibiciones de RF-04. Dataset sintético, idempotente, sin envíos ficticios ni ocupación futura artificial. |
| D16 | Reusar exactamente el modelo Groq configurado y previamente validado; verificar disponibilidad, límites y tratamiento de datos, sin nueva selección. |
| D17 | El WhatsApp personal de Nahuel será emisor de prueba, separado del número de Onflowlabs vinculado a WAHA/GOWS. Coordinar las intervenciones manuales y evitar sesiones local/productiva que procesen simultáneamente los mismos mensajes. Backup local según RF-13. |
| D18A | Reprogramación CRM únicamente si el reuso permite un cambio pequeño, sin bloquear el camino crítico. Reprogramación WhatsApp sigue siendo obligatoria. |

## 10. Fuera del alcance

Las siguientes funcionalidades quedan expresamente excluidas de este incremento:

- Caja y cierres de caja.
- Pagos.
- Señas.
- Comprobantes de pago.
- Lista de espera.
- Recordatorios automáticos.
- Automatización adicional del consentimiento.
- Mercado Pago.
- POS comercial.
- Reserva pública desde la web.
- Meta Cloud API.
- YCloud.
- Nuevos proveedores de mensajería.
- Interfaz integral de auditoría e incidentes.
- Flujos específicos de walk-ins.
- Nueva interfaz de reprogramación desde el CRM si no supera la evaluación de reuso y esfuerzo de D12.

Su exclusión no implica eliminar implementaciones existentes ni abandonar el roadmap correspondiente.

Los requisitos esenciales de privacidad, consentimiento cuando corresponda, seguridad y auditoría continuarán siendo obligatorios.

## 11. Estrategia de implementación

### Etapa 1 — Plataforma, agente y configuración administrativa

Responsable: Nahuel.

Comprende los carriles originalmente asignados a Nahuel y Nuria.

Entregables:

1. Aprovisionamiento de Onflowlabs.
2. Dataset sintético de evaluación.
3. Configuración real de WhatsApp.
4. Integración de WAHA/GOWS.
5. Configuración real de Groq.
6. Runtime durable de LangGraph.
7. Compuertas de activación del agente.
8. Corrección de infraestructura y despliegue.
9. Validaciones aisladas del circuito disponible.

La finalización de esta etapa no autoriza la habilitación comercial de las mutaciones conversacionales.

### Etapa 2 — Integración operativa y comercial

Responsable: Nahuel, asumiendo los pendientes originalmente correspondientes a Agus y Gonza.

Entregables:

1. Resultados comerciales durables de reservas.
2. Integración de avisos internos.
3. Bandeja real de conversaciones.
4. Envío manual de mensajes.
5. Takeover y handback.
6. Visualización de avisos en CRM.
7. Validación de las integraciones pendientes.
8. Ejecución de F7 sobre el candidato final.

### Después de las dos etapas — Promoción y activación

Responsable: Nahuel.

Secuencia D11:

1. Completar implementación y validaciones automatizadas en la rama de tarea.
2. Ejecutar F7 completa **solo en local**, con PostgreSQL, WAHA/GOWS, WhatsApp, Groq y LangGraph reales. Nahuel coordina la vinculación de Onflowlabs, escanea el QR y envía desde su WhatsApp personal. No ejecutar sesiones locales y productivas que procesen los mismos mensajes simultáneamente.
3. Integrar el candidato validado a `develop` mediante PR y revisión.
4. Promover directamente `develop` → `staging` mediante PR, revisión y checks obligatorios, sin desplegar infraestructura adicional ni repetir F7 íntegra.
5. Promover directamente `staging` → `main` mediante PR, revisión propia y checks obligatorios.
6. Desplegar con las funciones de evaluación y mutaciones externas cerradas por defecto.
7. Nahuel realiza la comprobación manual productiva autorizada y registra el resultado.
8. Activar operativamente la evaluación solo después de la comprobación y autorización.

Si cambia código, imagen o configuración relevante respecto de la evidencia, registrar la diferencia y repetir las verificaciones afectadas antes de avanzar. El smoke productivo no reemplaza F7; F7 local no valida secretos, borde ni datos del VPS.

### 11.1. Organización del repositorio

Se utilizará un worktree aislado creado desde el estado actualizado de develop.

Rama propuesta:

`feat/functional-pilot-integration`

El trabajo deberá organizarse mediante:

- Especificaciones aprobadas.
- ExecPlan actualizado.
- Entregas incrementales.
- Commits coherentes.
- Pruebas por entrega.
- Evidencia reproducible.
- PRs revisables.
- Cumplimiento de las reglas del repositorio.

Un único worktree no implica concentrar obligatoriamente toda la implementación en un único PR.

No deberán realizarse modificaciones directas sobre develop o main.

## 12. Criterios de aceptación del producto

El incremento se considerará funcional cuando se cumplan todos los criterios P0 siguientes.

### CA-01 — Acceso y CRM

- [ ] La landing institucional está desplegada.
- [ ] El acceso al CRM funciona.
- [ ] Onflowlabs se encuentra correctamente aprovisionado.
- [ ] El CRM consume la API real.
- [ ] Los recorridos P0 de la matriz CRM se verifican contra la API real; las escrituras conservan sus resultados tras recarga y reinicio.
- [ ] El dataset de evaluación está disponible.
- [ ] Los evaluadores poseen permisos restringidos.
- [ ] Los datos sintéticos no afectan operaciones reales.

### CA-02 — WhatsApp y mensajería

- [ ] La configuración de WhatsApp utiliza la API real.
- [ ] El administrador puede vincular WhatsApp mediante QR.
- [ ] WAHA opera utilizando GOWS.
- [ ] El sistema recibe mensajes reales.
- [ ] El sistema envía respuestas reales.
- [ ] Los mensajes se persisten correctamente.
- [ ] Los eventos duplicados no generan operaciones duplicadas.
- [ ] Las conversaciones respetan el aislamiento correspondiente.

### CA-03 — Agente conversacional

- [ ] LangGraph utiliza Groq.
- [ ] Los checkpoints son durables.
- [ ] El agente consulta información comercial real.
- [ ] El agente utiliza herramientas reales de dominio.
- [ ] Las configuraciones simuladas quedan bloqueadas en producción.
- [ ] El agente responde correctamente ante errores.
- [ ] Se verifica la recuperación tras un reinicio.
- [ ] Se respetan los criterios de calidad conversacional vigentes.

### CA-04 — Reservas

- [ ] Un cliente puede consultar disponibilidad mediante WhatsApp.
- [ ] El agente puede ofrecer horarios válidos.
- [ ] El cliente puede confirmar una reserva.
- [ ] La reserva se persiste en PostgreSQL.
- [ ] La reserva aparece en el CRM.
- [ ] El cliente puede cancelar una reserva autorizada.
- [ ] El cliente puede reprogramar una reserva autorizada.
- [ ] Una operación fallida no se comunica como exitosa.
- [ ] Una reprogramación fallida conserva el turno original.
- [ ] No se generan reservas duplicadas.

### CA-05 — Avisos

- [ ] Confirmación, cancelación y reprogramación automáticas exitosas generan un aviso cada una; HOLD, fallo y acción manual no generan esos avisos.
- [ ] Los avisos se persisten de manera durable.
- [ ] Los avisos pueden consultarse desde el CRM.
- [ ] No se generan avisos duplicados.
- [ ] El aviso sobrevive a un fallo o supresión de la respuesta por WhatsApp.

### CA-06 — Control humano

- [ ] El personal puede visualizar conversaciones reales.
- [ ] El personal puede responder manualmente.
- [ ] El personal puede tomar el control de una conversación.
- [ ] Se distingue el takeover CRM de la intervención nativa y se prueban ambos.
- [ ] El agente respeta la intervención humana.
- [ ] El personal puede devolverle el control a Doxa.
- [ ] No se producen despachos o mutaciones automatizados no autorizados durante el control humano.
- [ ] Se comprueba recuperación de una operación ya admitida sin duplicación ni reaparición de respuestas suprimidas.

### CA-07 — Seguridad y producción

- [ ] Las suites obligatorias de calidad y pruebas están aprobadas.
- [ ] Las imágenes productivas funcionan.
- [ ] Los permisos y el aislamiento están verificados.
- [ ] No existen mocks activos en los recorridos productivos.
- [ ] Los procedimientos de backup y restauración están validados.
- [ ] Se comprobó el respaldo diario y se midieron RPO/RTO; cualquier desvío se registra para decisión del responsable antes de activar.
- [ ] El despliegue impide migraciones inseguras.
- [ ] Los servicios internos se encuentran protegidos.
- [ ] La configuración productiva está verificada.
- [ ] F7 local está aprobada sobre un candidato trazable y las diferencias relevantes tienen revalidación focalizada.
- [ ] Nahuel aprobó la comprobación manual posterior al despliegue antes de abrir la evaluación.

## 13. Escenario principal de aceptación E2E

El escenario F7 deberá ejecutarse localmente utilizando servicios reales, cuentas autorizadas y datos controlados. Usar marcadores sintéticos y conservar evidencia sanitizada.

1. El administrador inicia sesión en Agendoxa.
2. Accede al CRM de Onflowlabs.
3. Consulta los servicios y horarios disponibles.
4. Vincula la conexión de WhatsApp mediante QR.
5. Comprueba que WAHA se encuentra conectado.
6. Un usuario autorizado envía un mensaje desde otra cuenta de WhatsApp.
7. WAHA entrega el mensaje al backend.
8. Mensajería registra y procesa el evento.
9. LangGraph interpreta la solicitud mediante Groq.
10. Doxa consulta disponibilidad real.
11. Doxa ofrece horarios disponibles.
12. El cliente confirma una opción.
13. El backend registra la reserva.
14. PostgreSQL persiste la operación.
15. Doxa comunica el resultado por WhatsApp.
16. La reserva aparece en la agenda del CRM.
17. Se genera el aviso interno correspondiente.
18. El administrador visualiza la conversación.
19. El administrador toma el control.
20. El administrador responde manualmente.
21. El administrador devuelve el control a Doxa.
22. El cliente solicita una reprogramación; en un caso separado, solicita una cancelación.
23. El sistema ejecuta la operación autorizada.
24. El CRM refleja el nuevo estado.
25. Se reinician los servicios de forma controlada.
26. Los datos y el estado durable permanecen disponibles.

Deberán ejecutarse adicionalmente escenarios negativos de duplicación de eventos, conflictos de disponibilidad, desconexión, fallos de despacho, intervención humana y recuperación.

## 14. Indicadores de éxito

| Indicador | Objetivo |
|---|---|
| Criterios de aceptación P0 | 100% aprobados |
| Bloqueos críticos del piloto | 0 abiertos |
| Mocks activos en producción | 0 |
| Operaciones duplicadas en escenarios de prueba | 0 |
| Violaciones de aislamiento detectadas | 0 |
| Confirmaciones, cancelaciones o reprogramaciones automáticas exitosas sin aviso requerido | 0 |
| Mutaciones no autorizadas durante takeover | 0 |
| Escenario integral de aceptación | PASS |
| Validación F7 | PASS |
| Smoke tests productivos | PASS |

Estos indicadores corresponden al conjunto de escenarios y verificaciones establecidos. No constituyen una garantía absoluta de ausencia de defectos futuros.

## 15. Riesgos y mitigaciones

| Riesgo | Mitigación |
|---|---|
| Restricciones o desconexiones de WhatsApp | Validar WAHA, gestionar fallos y mantener intervención humana. |
| Indisponibilidad de Groq | Gestionar errores y derivar según las políticas vigentes. |
| Pérdida de contexto conversacional | Checkpoints durables en PostgreSQL. |
| Duplicación de reservas | Idempotencia, admisión y transacciones existentes. |
| Confirmaciones sin avisos | Resultados durables y proyección idempotente. |
| Interferencia entre IA y personal | Takeover, handback y compuertas de ejecución. |
| Contaminación por datos sintéticos | Identificación, aislamiento operativo y limpieza controlada. |
| Exposición de datos reales a evaluadores | Permisos mínimos y restricciones de acceso. |
| Migraciones inseguras | Detención verificada, backups y controles de despliegue. |
| Regresiones arquitectónicas | Pruebas, revisión de contratos y gobernanza. |
| Incumplimiento de la fecha comercial | Priorizar P0 y mantener excluidas las funcionalidades diferidas. |

WAHA/GOWS es una integración no oficial con WhatsApp. Su utilización no garantiza la continuidad de la cuenta ni elimina el riesgo de restricciones impuestas por el proveedor.

## 16. Definition of Done

El incremento únicamente podrá declararse terminado cuando:

- Todos los requerimientos P0 estén implementados.
- Los criterios de aceptación estén aprobados.
- Las especificaciones y el ExecPlan reflejen el estado real.
- No existan bloqueos críticos del piloto abiertos.
- Las funcionalidades incluidas utilicen servicios reales.
- Las pruebas correspondientes estén aprobadas.
- F7 haya sido ejecutada satisfactoriamente.
- El candidato haya superado los controles de promoción.
- El despliegue productivo esté validado.
- Onflowlabs pueda operar el circuito completo.
- Los evaluadores puedan utilizar las funcionalidades autorizadas.
- Exista un procedimiento operativo de recuperación.

Un PR mergeado, una compilación exitosa o una suite con mocks no constituirán por sí solos evidencia suficiente de finalización.

## 17. Lanzamiento comercial

Onflowlabs será el primer negocio operativo utilizado para verificar Agendoxa.

Una vez completado y validado el incremento, se podrá iniciar el ofrecimiento comercial a la barbería prevista.

La incorporación de la barbería deberá realizarse mediante el aprovisionamiento de un tenant independiente, con su propia configuración, servicios, recursos, horarios, miembros y conexiones de WhatsApp.

No deberá requerir cambios específicos en el núcleo de Agendoxa.

La fecha objetivo para ofrecer Agendoxa a la barbería es el martes 15 de diciembre de 2026. La prioridad inmediata es la evaluación de Devlights; ofrecer no equivale a activar, incorporar al negocio ni prometer una fecha de operación comercial.

Esta fecha no reemplaza los criterios de aceptación ni autoriza la omisión de controles críticos.

## 18. Especificaciones derivadas

Este PRD deberá materializarse mediante las siguientes especificaciones:

| ID | Especificación |
|---|---|
| SPEC-01 | Aprovisionamiento de Onflowlabs, datos reales y experiencia de evaluación |
| SPEC-02 | Administración real de conexiones de WhatsApp |
| SPEC-03 | Runtime productivo de WAHA/GOWS |
| SPEC-04 | Runtime productivo de LangGraph y Groq |
| SPEC-05 | Infraestructura, seguridad y recuperación |
| SPEC-06 | Resultados comerciales durables y avisos internos |
| SPEC-07 | Bandeja de conversaciones y control humano |
| SPEC-08 | Integración E2E, F7 y promoción productiva |

Las [especificaciones propuestas y la matriz de brechas](../design-docs/functional-pilot-specifications.md) se anclan a una revisión de `origin/develop`; SPEC-01 a SPEC-05 son el primer corte. Las especificaciones deberán reconciliarse con el código existente, los ADRs, los contratos, las product specs, los tickets y los ExecPlans vigentes.

No deberán duplicar ni contradecir decisiones previamente aceptadas.

---

**Resultado esperado:** Agendoxa desplegado, conectado a servicios reales, operando para Onflowlabs y preparado para incorporar su primer cliente comercial dentro del alcance de gestión de turnos sin señas.
