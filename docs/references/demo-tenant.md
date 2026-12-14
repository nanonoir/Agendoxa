# Tenant de demostración (dataset de Onflowlabs)

`pnpm db:demo-tenant` completa un negocio **ya existente** con el dataset de Onflowlabs, persistido en PostgreSQL, para que un evaluador recorra el CRM (Inicio, Agenda, Reservas, Clientes y Configuración) sin pantallas vacías y pueda crear y modificar reservas reales. No crea el negocio ni a su dueño (el Admin sale de la consola de operador) y no produce efectos externos. Crea las cuentas **Staff** y **Evaluador**, con la contraseña que recibe por entorno ([cuentas](#cuentas)).

Código: [`packages/database/src/demo-tenant.ts`](../../packages/database/src/demo-tenant.ts) (dataset y escritura) y [`demo-tenant-command.ts`](../../packages/database/src/demo-tenant-command.ts) (guardas y resumen), exportados por `@agendoxa/database`. Los usan el comando local [`scripts/demo-tenant.ts`](../../packages/database/scripts/demo-tenant.ts) y el ejecutor de producción [`ops/demo-tenant.mjs`](../../infra/production/runtime/demo-tenant.mjs) (ver [producción](#producción)). Prueba: [`test/demo-tenant.integration-spec.ts`](../../packages/database/test/demo-tenant.integration-spec.ts).

## Precondiciones

1. Base migrada (`pnpm db:migrate`): el script necesita el catálogo de permisos y el esquema actuales.
2. El negocio existe y tiene su primer Admin. Se crea con la [consola de operador](operator-console-runbook.md), opción **2 Create business**. El alta deja el negocio, su rol ADMIN, la membresía del Admin y un calendario `TENANT` vacío. El dueño (`nahuel@onflowlabs.com`) es ese Admin: se crea con la consola, con una contraseña ingresada ahí; el script no lo crea ni lo toca.
3. Por defecto, el calendario base debe estar vacío o tener los mismos horarios que el dataset, y la política del negocio no debe exigir seña. Con `DEMO_ADOPT_CONFIG=true`, la ejecución puede [reemplazar los horarios base y quitar la seña](#adoptar-la-configuración) en lugar de rechazar la configuración.

### Crear el negocio en local

La consola rechaza Windows y exige una cuenta POSIX nominada, un mapa `/etc/agendoxa/operators.json` propiedad de `root` y un TTY real. Desde Linux o macOS, con la API compilada, seguí el [runbook](operator-console-runbook.md) y ejecutá `pnpm --filter @agendoxa/api operator:console`. Respondé, por ejemplo: nombre `Onflowlabs`, slug `onflowlabs`, zona `America/Argentina/Buenos_Aires`, moneda `ARS`, Admin nuevo. La contraseña se escribe oculta y no se guarda en ningún archivo del repositorio.

Desde Windows sirve un contenedor Linux descartable (`node:24-bookworm`) con una copia del repositorio, `pnpm install --frozen-lockfile`, la compilación de shared, database y API, una cuenta no privilegiada mapeada en `/etc/agendoxa/operators.json` y `DATABASE_URL` apuntando a `host.docker.internal`. Ejecutá la consola con `docker exec -it --user <cuenta>`. Esa prueba local no certifica la configuración del piloto.

## Comando

Desde la raíz, con `DATABASE_URL` de la base local (lo toma de `.env`):

```bash
DEMO_TENANT_SLUG=onflowlabs DEMO_SEED_CONFIRM=onflowlabs \
  DEMO_STAFF_PASSWORD='<contraseña del staff>' \
  DEMO_EVALUATOR_PASSWORD='<contraseña del evaluador>' \
  pnpm db:demo-tenant
```

| Variable | Obligatoria | Uso |
|---|---|---|
| `DATABASE_URL` | Sí | Base destino. Nunca se imprime. |
| `DEMO_TENANT_SLUG` | Sí | Slug del negocio de demo. |
| `DEMO_SEED_CONFIRM` | Sí | Debe repetir exactamente el slug; sin eso no se conecta. |
| `DEMO_SEED_EDITION` | No (`1`) | Lote de reservas; ver [actualización](#actualización). |
| `DEMO_STAFF_PASSWORD` | No | Contraseña de `staff@onflowlabs.com`. Nunca se imprime. |
| `DEMO_EVALUATOR_PASSWORD` | No (sí en producción) | Contraseña de `evaluador@devlights.com` (la pública del [README](../../README.md#mvp-en-producción) durante la evaluación MVP). La credencial se alinea con este valor ([cuentas](#cuentas)). Nunca se imprime. |
| `DEMO_ADOPT_CONFIG` | No (`false`) | Con `true`, reemplaza horarios base distintos y quita la seña ([adoptar la configuración](#adoptar-la-configuración)). |
| `DEMO_SEED_DRY_RUN` | No (`false`) | Con `true`, hace todo bajo el mismo bloqueo, informa el resultado y revierte: no escribe nada. |

`DEMO_ADOPT_CONFIG` y `DEMO_SEED_DRY_RUN` aceptan solo `true` o `false`; otro valor se rechaza, para que un ensayo mal escrito no escriba.

Una contraseña pesa como máximo 72 bytes UTF-8 (el límite de bcrypt y del ingreso de la API); si lo supera, el comando se niega y no escribe nada.

La salida informa solo el slug, la edición, la fecha de referencia, el estado de cada credencial (`set`, `kept`, `aligned`, `unchanged` o `not set`), qué pasó con los horarios base y la seña, qué membresías de evaluadores anteriores desactivó, qué permisos agregó al rol Evaluador, cuántas reservas creó, cuántas omitió y por qué (horario ocupado, bloqueo vigente o servicio o recurso desactivado), y si el bloqueo de capacitación de esa edición quedó vigente o retirado.

## Qué crea

Todo con `tenant_id` del negocio, salvo los dos usuarios de las cuentas, que son globales por diseño (`staff@onflowlabs.com` y `evaluador@devlights.com`).

| Dato | Contenido |
|---|---|
| Perfil | Completa la descripción (`branding`, «Onflowlabs — Mantené tu negocio en corriente.») solo si está vacía. No cambia el nombre, slug, zona ni moneda. |
| Recursos | Nahuel, Agustín, Nuria y Gonzalo (`PROFESSIONAL`), con `preference_order` 1 a 4. |
| Servicios | Diagnóstico inicial (45 min), Asesoría de solución (30), Reunión de mejora o nuevo alcance (45) y Revisión de propuesta (30), todos sin cargo (precio `0.00`). |
| Compatibilidad | Nahuel hace todo; Agustín y Nuria hacen diagnóstico, asesoría y revisión; Gonzalo hace asesoría, mejora y revisión. |
| Horarios | Calendario base: lunes a viernes 9–18; sábado 9–13; domingo cerrado. Gonzalo tiene su calendario: martes a jueves 9–18. |
| Excepción | Bloqueo “Capacitación del equipo” en las últimas horas de dentro de dos días (15–18 un día hábil, 11–13 el sábado), en el calendario base. Si ese rango ya tiene reservas vigentes, queda registrado como retirado (ver [actualización](#actualización)). |
| Política | Negocio sin seña, aviso de cancelación de 120 minutos, anticipación mínima de 30 minutos, sin recordatorios ni tope de reservas futuras. La asignación queda en el valor por defecto del negocio (`PREFERENCE_ORDER`, CAT-03). |
| Cuentas | `staff@onflowlabs.com` (rol **Staff**: agenda, crear, cancelar, reprogramar, registrar resultado y clientes) y `evaluador@devlights.com` (rol **Evaluador**: todos los permisos delegables del catálogo, D15/D19). Ver [cuentas](#cuentas). |
| Clientes | 24 dueños de pymes ficticios, con teléfono del rango reservado +1 202 555 0100–0123. Preferencia de recordatorio sin definir. |
| Reservas | Entre 30 y 50, desde seis días antes hasta cinco después, en estados confirmada, completada, ausente y cancelada. |

No siembra conversaciones, avisos internos, pagos, restricciones ni turnos `HOLD`.

### Invariantes de reservas

Cada reserva reproduce lo que escribe la API ([`create-prepared-crm-booking`](../../apps/api/src/workflows/application/use-cases/create-prepared-crm-booking.ts), [repositorios de resultado y cancelación](../../apps/api/src/modules/bookings/adapters/out/persistence/)):

- Origen `CRM`, autor la membresía de Staff, precio acordado igual al del servicio, `required_deposit` nulo (la seña se lee `NOT_REQUIRED`), aviso y modo de cobro copiados de la política y del negocio.
- Un único claim `BOOKING` sobre un recurso compatible, dentro de las ventanas efectivas del recurso (su calendario reemplaza al base y los bloqueos del negocio también lo afectan), alineado a la grilla de 15 minutos y sin solaparse con otra reserva vigente.
- Historial: `CREATED` hacia `CONFIRMED`. Un resultado agrega `OUTCOME_RECORDED` diez minutos después del fin y cierra el claim con ese estado. Al registrarse después del fin, no queda `PRIVATE_REMAINDER`. Una cancelación agrega `CANCELLED` por pedido del cliente, antes del aviso, y cierra el claim con `CUSTOMER_REQUEST`.
- Nada ocurre después de la ejecución: las de hoy que todavía no terminaron quedan confirmadas, igual que la última de ayer. El CRM la muestra pendiente de cerrar.

PostgreSQL vuelve a comprobar en la misma transacción la exclusión de ocupación, los claims cerrados de reservas canceladas, el historial de solo agregado y las FK del mismo negocio.

## Idempotencia y seguridad

- Identificadores UUID v5 derivados de un namespace fijo, del id del negocio y de una clave estable. La repetición omite filas existentes por sus IDs o valida que la cuenta y el rol sean compatibles antes de reutilizarlos.
- Una sola transacción, con el mismo bloqueo del negocio que usa la API (`FOR NO KEY UPDATE`). También bloquea los usuarios globales existentes mientras verifica sus membresías. Si algo falla, no queda nada escrito.
- No usa `TRUNCATE` ni DDL, y no borra cuentas, membresías, reservas ni historial. Fuera de lo que crea, solo puede: completar la descripción vacía del negocio, completar la credencial vacía de las cuentas, alinear la del evaluador y revocar sus sesiones si se reemplaza, desactivar la membresía de un evaluador anterior, agregar al rol Evaluador existente los permisos delegables que le falten y, con `DEMO_ADOPT_CONFIG=true`, reemplazar las reglas semanales del calendario base (borrándolas y volviéndolas a insertar, como el CRM) y quitar la seña de la política.
- Rechaza sin escribir si falta el negocio, el catálogo de permisos o el calendario base; si, sin `DEMO_ADOPT_CONFIG=true`, el calendario base tiene horarios distintos o la política exige seña; si hay un conflicto de cuentas o roles (ver [cuentas](#cuentas)); o si una contraseña supera los 72 bytes. Horarios idénticos a los del dataset no se tocan ni se rechazan, aunque el CRM los haya guardado con otros IDs.

## Cuentas

| Cuenta | Rol | Contraseña |
|---|---|---|
| `nahuel@onflowlabs.com` | Admin | La del alta con la consola. El script no la crea ni la toca. |
| `staff@onflowlabs.com` | Staff | `DEMO_STAFF_PASSWORD` |
| `evaluador@devlights.com` | Evaluador | `DEMO_EVALUATOR_PASSWORD` |

- **Hash.** bcrypt con costo 12, el de la API (`BcryptPasswordHasher` y `identity-runtime-config`), guardado en `users.credential_ref`. Se calcula antes de abrir la transacción. La contraseña no se escribe en ningún archivo, no se registra ni aparece en el resumen o en los errores.
- **Sin variable.** La cuenta se crea igual, sin credencial: no puede iniciar sesión. Los datos y la autoría de las reservas (membresía Staff) no cambian. Una ejecución posterior con la variable completa esa credencial vacía.
- **Usuario existente.** Se reconoce por correo, sin distinguir mayúsculas. Antes de completar una credencial vacía o reutilizar una membresía, el script aborta si el usuario está deshabilitado, si tiene cualquier membresía en otro negocio o si su membresía local está inactiva o apunta a un rol distinto del esperado (por ejemplo, Admin). No reasigna membresías. La credencial del staff no se sobrescribe (`kept`; para rotarla se usa la consola de operador) y la del dueño no se toca.
- **Alineación del Evaluador.** Después de pasar las guardas, la credencial se alinea con `DEMO_EVALUATOR_PASSWORD` (D-E: es pública por D-B). Si la reemplaza (`aligned`), la misma transacción revoca las sesiones que el evaluador aún no tenía revocadas, como en un restablecimiento por operador. Si ya coincide (`unchanged`) o la ejecución es un ensayo, las sesiones se conservan.
- **Rol existente.** Se rechaza un rol inactivo, de sistema o protegido, un ID reservado para el seed que ya tenga otro nombre, o permisos que el seed no espera. Un rol homónimo con otro ID solo se reutiliza si no tiene otros miembros (no cuentan las membresías de evaluadores anteriores que este script deja desactivadas). Si al rol **Evaluador** le faltan permisos delegables, el script los agrega y los informa (también en el ensayo); el rol Staff hecho a mano debe coincidir exactamente. Al rol con ID determinista se le pueden agregar permisos faltantes solo si no tiene otros miembros. Nunca se quitan permisos; si hay un conflicto, se revierte toda la ejecución.
- **Permisos del Evaluador.** Se leen del catálogo (`is_delegable`), no de una lista fija, como el rol de la evaluación. Si el rol ya tiene un permiso no delegable, se rechaza la ejecución. Quedan fuera los permisos solo Admin (roles, eliminación del negocio, ciclo de vida de conexiones de WhatsApp; ver D15 en [functional-pilot-specifications](../design-docs/functional-pilot-specifications.md)).
- **Evaluadores anteriores (D-E).** Antes de revisar las cuentas, desactiva en el negocio provisionado, y solo en él, la membresía de los correos de `LEGACY_EVALUATOR_EMAILS` (hoy `evaluador@onflowlabs.com`). No toca membresías de Admin, de sistema o protegidas (se informan), ni otros negocios, y no borra la cuenta ni su credencial. Es idempotente. No deja evento de auditoría: queda en la salida y en `releases.log`.

### Adoptar la configuración

`DEMO_ADOPT_CONFIG=true` (D-A: todavía no hay clientes reales) cambia la configuración propia del negocio en lugar de rechazarla:

- si las reglas semanales del calendario base difieren del dataset, las reemplaza todas (`replaced`);
- si la política del negocio exige seña, la deja en `DISABLED` sin monto (`disabled`) y conserva el resto.

Los calendarios por recurso, las excepciones y las políticas por servicio o recurso no se tocan. Sin la variable, ambos casos siguen rechazando.


### Ejecutarlo otra vez

Las fechas se calculan en la zona horaria del negocio respecto de la primera ejecución de cada edición. Esa fecha de referencia queda en la excepción de capacitación de la edición (id determinista `e<edición>:exception:training`), que siempre empieza dos días después: la fecha local de su inicio menos dos días es la referencia. La fila existe aunque el bloqueo no se haya aplicado, porque entonces se guarda ya retirada (`removed_at` y `removed_by_membership_id` de Staff, en la misma inserción); la API ignora las excepciones retiradas tanto en los listados del CRM como en la disponibilidad, así que solo sirve de registro. Correrlo de nuevo, el mismo día o cualquier otro, recalcula el mismo plan y no crea ni modifica nada: ni clientes ni reservas. La prueba de integración lo verifica comparando la cantidad de filas de todas las tablas y el contenido de las reservas.

Por eso los datos envejecen. Una semana después, el “hoy” de la demo queda vacío y las reservas confirmadas de entonces aparecen pendientes de cerrar.

### Actualización

Para poblar de nuevo los días alrededor de hoy, ejecutá una edición nueva:

```bash
DEMO_TENANT_SLUG=onflowlabs DEMO_SEED_CONFIRM=onflowlabs DEMO_SEED_EDITION=2 pnpm db:demo-tenant
```

Agrega un lote nuevo de reservas y su bloqueo, con fechas relativas al día de esa ejecución. El catálogo, los horarios, el personal y los clientes no cambian (salvo la alineación de la contraseña del evaluador). Respeta lo que ya hay en el negocio, de ediciones anteriores o del evaluador:

- **Bloqueo de la edición.** Se aplica solo si ninguna reserva vigente (que no esté cancelada ni vencida) cae en su rango, en cualquier recurso, porque un bloqueo del calendario base cierra a todos. Si alguna cae, no se aplica: se guarda retirado, solo como registro de la fecha de referencia, y la salida lo informa como `withdrawn`.
- **Reservas omitidas.** Cada reserva del plan se omite y se cuenta si:
  - el servicio o el recurso está desactivado (`is_active = false`);
  - cae en un bloqueo vigente (`BLOCK` sin `removed_at`) del calendario base o del calendario propio de su recurso, incluidos los de ediciones anteriores y los que agregue el equipo;
  - el recurso ya tiene una reserva vigente en ese horario.

Correr otra vez la misma edición no crea nada: las reservas ya creadas se saltean por su id, y las omitidas se vuelven a evaluar contra el mismo estado. Solo se crearían si después se libera su horario o se reactiva su catálogo, y siempre dentro del mismo plan.

### Limpieza

El esquema prohíbe borrar reservas, claims e historial, así que no hay una limpieza destructiva.

#### Salida antes de abrir a clientes (D-A)

Durante la evaluación MVP el dataset se aplica sobre el negocio real de Onflowlabs (decisión del 2026-12-14): todavía no hay clientes reales ni WhatsApp abierto a clientes. Antes de abrirlo es obligatorio:

1. Cancelar por la API las reservas ficticias futuras: las de los IDs deterministas del dataset (UUID v5 de `<tenant>:e<edición>:booking:…`) y los clientes del rango +1 202 555 01xx.
2. Retirar los bloqueos de capacitación (`e<edición>:exception:training`) que sigan vigentes.
3. No volver a correr el script sobre este negocio: además de sumar reservas, volvería a alinear la contraseña pública del evaluador.
4. Rotar o dar de baja `evaluador@devlights.com` y `staff@onflowlabs.com` (D-B, en el [README](../../README.md#mvp-en-producción)).

El historial ficticio permanece: el esquema prohíbe borrarlo. Para un negocio de demo aparte, usá un negocio dedicado y retirá desde el CRM o la consola las membresías y los servicios o recursos que correspondan.

## Efectos externos

Revisado en el código actual:

- **Jobs (`pg-boss`).** Solo procesan acciones encoladas explícitamente. Los vencimientos de HOLD se encolan al crear un HOLD; no hay un barrido de la tabla `bookings`. El único reconciliador periódico es el de mensajería y lee despachos, lotes, traspasos y conversaciones, tablas que el script no toca. El script no inserta trabajos ni HOLDs.
- **Recordatorios.** `reminder_lead` existe en la política, pero ningún proceso envía recordatorios. La política del demo lo deja vacío y los clientes quedan con preferencia sin definir.
- **Avisos internos y operaciones conversacionales.** Se proyectan desde `booking_operation_results`, que el script no escribe.
- **Pagos, webhooks, WhatsApp e IA.** No se insertan conexiones, mensajes, seña ni pagos. La IA del negocio queda como estaba (apagada por defecto).

La verificación local confirmó `0` HOLDs, operaciones, avisos, despachos y conversaciones después de correr el script.

## Verificación

1. `pnpm db:test:up`, crear una base vacía y migrarla.
2. Crear el negocio de demo y uno ajeno con la consola de operador.
3. Ejecutar el comando dos veces y contar las filas de cada tabla, en total y por negocio. La segunda ejecución informa `0 new bookings` y todas las cantidades coinciden.
4. Levantar la API (`IDENTITY_HTTP_ENABLED=true`) y la web sin mocks contra esa base. Con el Admin del negocio, recorrer Inicio, Agenda, Reservas, Clientes y Configuración, y crear un turno en un hueco libre. El turno nuevo aparece en la agenda y en el historial del cliente.
5. Con el Admin del otro negocio, `/crm/<id del demo>` no muestra datos y la API responde `404` a reservas, clientes y una reserva del demo, también pedida bajo su propio negocio.
6. `pnpm --filter @agendoxa/database test:integration` cubre la idempotencia, el aislamiento, las invariantes y las negativas. También cubre ediciones nuevas uno, dos y tres días después de la primera (la de dos días corre mientras el bloqueo de la primera está vigente) y bloqueos agregados por el equipo, y comprueba en los dos sentidos que ninguna reserva vigente queda en un bloqueo vigente ni al revés. Además verifica que no se reserven servicios ni recursos desactivados.

## Producción

Se ejecuta **solo con la aprobación de Nahuel** y **nunca sobre La Cortada** ni sobre otro negocio con clientes reales. El procedimiento operativo está en el [runbook de despliegue](deployment-runbook.md#8-negocio-de-demostración).

### Cómo corre

La imagen de la API trae solo código compilado, sin `tsx` ni `packages/database/scripts`. Por eso la provisión vive en `packages/database/src` y la imagen incluye [`infra/production/runtime/demo-tenant.mjs`](../../infra/production/runtime/demo-tenant.mjs), copiado a `apps/api/ops/demo-tenant.mjs` con el mismo mecanismo que `ops/db-migrate.mjs`. Aplica las mismas guardas y escribe el mismo resumen que `pnpm db:demo-tenant`.

Un solo comando desde la raíz del repositorio en el host, con la release que incluya este cambio ya desplegada:

```bash
sudo DEMO_ADOPT_CONFIG=true infra/production/bin/demo-tenant.sh onflowlabs
```

Pide el slug, la contraseña del evaluador y la del staff (sin eco; vacía para no fijarla) y hace el resto. `DEMO_ADOPT_CONFIG=true` solo hace falta si el negocio tiene otros horarios o exige seña. Para ensayar sin escribir: `sudo DEMO_SEED_DRY_RUN=true infra/production/bin/demo-tenant.sh onflowlabs`.

El lanzador [`infra/production/bin/demo-tenant.sh <slug>`](../../infra/production/bin/demo-tenant.sh):

1. Exige root, el slug como único argumento y una terminal interactiva, y pide escribir el slug otra vez. No lee `DEMO_SEED_CONFIRM` del entorno: la confirmación es lo que se escribe en la terminal.
2. Acepta `DEMO_SEED_EDITION` (entero positivo, `1` por defecto), `DEMO_ADOPT_CONFIG` y `DEMO_SEED_DRY_RUN`. Rechaza una release cuyo ejecutor no tenga ensayo.
3. Lee `DEMO_EVALUATOR_PASSWORD` (obligatoria) y `DEMO_STAFF_PASSWORD` del entorno o las pide sin eco. Llegan al contenedor por nombre, nunca como argumento.
4. Toma `backup-db.sh pre-demo-<slug>` y aborta, sin escribir nada, si el backup falla.
5. Ejecuta `node ops/demo-tenant.mjs` como ensayo en la imagen de la versión actual (`state/current-release`) con `run_api_tool`: solo lectura, `cap-drop ALL`, `no-new-privileges` y la red de la base. Si el ensayo se niega, muestra la razón y termina sin escribir.
6. Ejecuta la provisión real. **No detiene la API**: toma el mismo bloqueo del negocio y escribe en una sola transacción.
7. Verifica contra la API en marcha (`http://api:3001`, con el `IDENTITY_PUBLIC_ORIGIN` de `api.env`): el evaluador ingresa por `POST /api/v1/session`, su contexto en el negocio tiene el rol «Evaluador» y exactamente los permisos delegables, y cierra la sesión. Si falla, los datos ya quedaron escritos: el comando termina con error y lo registra.
8. Usa la credencial de `database-runtime.env` y rechaza el archivo si no es `agendoxa_runtime`. Nunca usa la del migrador.
9. Agrega a `state/releases.log` una línea `demo-tenant` con fecha, release, slug, edición, `adopt`, directorio del backup, resultado, `verify` y el resumen, sin contraseñas ni URLs de base.

### Credencial

`agendoxa_runtime` ya tiene lo que la provisión necesita, sin grants nuevos. [`10-app-grants.sql`](../../infra/production/sql/10-app-grants.sql) le da `SELECT, INSERT, UPDATE, DELETE` sobre todas las tablas de `public` y [`90-verify-privileges.sql`](../../infra/production/sql/90-verify-privileges.sql) lo comprueba. Esto incluye el bloqueo `FOR NO KEY UPDATE` de `tenants` y el `UPDATE` de `user_sessions` al revocar sesiones. No necesita DDL ni `TRUNCATE`. Los límites del rol (`statement_timeout` de 30 s e `idle_in_transaction_session_timeout` de 60 s) alcanzan: cada sentencia es acotada y la transacción no queda inactiva.

Ese permiso es más amplio de lo necesario ([TD-13](../exec-plans/tech-debt-tracker.md)). Un rol `agendoxa_demo_seed` limitado a esas tablas sería más estricto, pero requiere un grant nuevo y no se agregó.

### Recuperación

Si la ejecución falla, la transacción revierte y no queda nada escrito. Si terminó pero el resultado no sirve, restaurá el backup `pre-demo-<slug>` con `restore-db.sh` y `deploy.sh <sha> --skip-migrations`, como después de una migración. Se pierde lo escrito después del backup en **todos** los negocios de la instancia: registrá la decisión. El esquema no permite borrar reservas, así que no hay otra forma de deshacerlo (ver [limpieza](#limpieza)).

### Decisiones pendientes de Nahuel

Implementado con los valores por defecto de la propuesta:

- el demo vive en la misma instancia que los negocios reales, como un negocio aparte (salvo la ventana D-A sobre Onflowlabs); el aislamiento lo da `tenant_id`, y los dos usuarios de las cuentas son globales;
- usa la credencial `agendoxa_runtime`, no un rol dedicado;
- el lanzador es solo para root, no se expone a las cuentas de operador.
