# Tenant de demostración

`pnpm db:demo-tenant` completa un negocio **ya existente** con datos sintéticos persistidos en PostgreSQL, para que un evaluador recorra el CRM (Inicio, Agenda, Reservas, Clientes y Configuración) sin pantallas vacías y pueda crear y modificar reservas reales. No crea el negocio, no crea credenciales y no produce efectos externos.

Código: [`packages/database/scripts/demo-tenant.ts`](../../packages/database/scripts/demo-tenant.ts) (CLI y guardas) y [`demo-tenant-provision.ts`](../../packages/database/scripts/demo-tenant-provision.ts) (dataset y escritura). Prueba: [`test/demo-tenant.integration-spec.ts`](../../packages/database/test/demo-tenant.integration-spec.ts).

## Precondiciones

1. Base migrada (`pnpm db:migrate`): el script necesita el catálogo de permisos y el esquema actuales.
2. El negocio existe y tiene su primer Admin. Se crea con la [consola de operador](operator-console-runbook.md), opción **2 Create business**. El alta deja el negocio, su rol ADMIN, la membresía del Admin y un calendario `TENANT` vacío. El script no crea usuarios con contraseña.
3. El negocio está vacío de configuración propia. El script se niega a mezclar sus horarios con los de otro calendario base y exige una política de negocio sin seña.

### Crear el negocio en local

La consola rechaza Windows y exige una cuenta POSIX nominada, un mapa `/etc/agendoxa/operators.json` propiedad de `root` y un TTY real. Desde Linux o macOS, con la API compilada, seguí el [runbook](operator-console-runbook.md) y ejecutá `pnpm --filter @agendoxa/api operator:console`. Respondé, por ejemplo: nombre `Barbería La Esquina`, slug `barberia-demo`, zona `America/Argentina/Buenos_Aires`, moneda `ARS`, Admin nuevo. La contraseña se escribe oculta y no se guarda en ningún archivo del repositorio.

Desde Windows sirve un contenedor Linux descartable (`node:24-bookworm`) con una copia del repositorio, `pnpm install --frozen-lockfile`, la compilación de shared, database y API, una cuenta no privilegiada mapeada en `/etc/agendoxa/operators.json` y `DATABASE_URL` apuntando a `host.docker.internal`. Ejecutá la consola con `docker exec -it --user <cuenta>`. Esa prueba local no certifica la configuración del piloto.

## Comando

Desde la raíz, con `DATABASE_URL` de la base local (lo toma de `.env`):

```bash
DEMO_TENANT_SLUG=barberia-demo DEMO_SEED_CONFIRM=barberia-demo pnpm db:demo-tenant
```

| Variable | Obligatoria | Uso |
|---|---|---|
| `DATABASE_URL` | Sí | Base destino. Nunca se imprime. |
| `DEMO_TENANT_SLUG` | Sí | Slug del negocio de demo. |
| `DEMO_SEED_CONFIRM` | Sí | Debe repetir exactamente el slug; sin eso no se conecta. |
| `DEMO_SEED_EDITION` | No (`1`) | Lote de reservas; ver [actualización](#actualización). |

La salida informa solo el slug, la edición, la fecha de referencia, cuántas reservas creó, cuántas omitió y por qué (horario ocupado, bloqueo vigente o servicio o recurso desactivado), y si el bloqueo de capacitación de esa edición quedó vigente o retirado.

## Qué crea

Todo con `tenant_id` del negocio de demo, salvo los dos usuarios de ejemplo, que son globales por diseño y tienen el correo `<rol>@<slug>.demo.example.com`.

| Dato | Contenido |
|---|---|
| Perfil | Completa la descripción (`branding`) solo si está vacía. No cambia el nombre, slug, zona ni moneda. |
| Recursos | Martín, Lucía y Diego (`PROFESSIONAL`), con `preference_order` 1, 2 y 3. |
| Servicios | Corte clásico (30 min), Corte y barba (45), Perfilado de barba (30), Corte infantil (30) y Color y corte (90), con precio. |
| Compatibilidad | Martín hace todo; Lucía no hace barba; Diego no hace color ni corte infantil. |
| Horarios | Calendario base: lunes a viernes 9–13 y 14–20; sábado 9–14; domingo 10–14. Diego tiene su calendario: martes a viernes 10–14 y 15–19, sábado 10–14. |
| Excepción | Bloqueo “Capacitación del equipo” la tarde de dentro de dos días, en el calendario base. Si ese rango ya tiene reservas vigentes, queda registrado como retirado (ver [actualización](#actualización)). |
| Política | Negocio sin seña, aviso de cancelación de 120 minutos, anticipación mínima de 30 minutos, sin recordatorios ni tope de reservas futuras. La asignación queda en el valor por defecto del negocio (`PREFERENCE_ORDER`, CAT-03). |
| Personal | Sofía Ruiz (rol Recepción: agenda, crear, cancelar, reprogramar, registrar resultado y clientes) y Martín Paz (rol Barbero: agenda y registrar resultado). Sin credencial: no pueden iniciar sesión. |
| Clientes | 24 con teléfono del rango ficticio reservado +1 202 555 0100–0123. Preferencia de recordatorio sin definir. |
| Reservas | Entre 30 y 50, desde seis días antes hasta cinco después, en estados confirmada, completada, ausente y cancelada. |

No siembra conversaciones, avisos internos, pagos, restricciones ni turnos `HOLD`.

### Invariantes de reservas

Cada reserva reproduce lo que escribe la API ([`create-prepared-crm-booking`](../../apps/api/src/workflows/application/use-cases/create-prepared-crm-booking.ts), [repositorios de resultado y cancelación](../../apps/api/src/modules/bookings/adapters/out/persistence/)):

- Origen `CRM`, autor la membresía de Recepción, precio acordado igual al del servicio, `required_deposit` nulo (la seña se lee `NOT_REQUIRED`), aviso y modo de cobro copiados de la política y del negocio.
- Un único claim `BOOKING` sobre un recurso compatible, dentro de las ventanas efectivas del recurso (su calendario reemplaza al base y los bloqueos del negocio también lo afectan), alineado a la grilla de 15 minutos y sin solaparse con otra reserva vigente.
- Historial: `CREATED` hacia `CONFIRMED`. Un resultado agrega `OUTCOME_RECORDED` diez minutos después del fin y cierra el claim con ese estado. Al registrarse después del fin, no queda `PRIVATE_REMAINDER`. Una cancelación agrega `CANCELLED` por pedido del cliente, antes del aviso, y cierra el claim con `CUSTOMER_REQUEST`.
- Nada ocurre después de la ejecución: las de hoy que todavía no terminaron quedan confirmadas, igual que la última de ayer. El CRM la muestra pendiente de cerrar.

PostgreSQL vuelve a comprobar en la misma transacción la exclusión de ocupación, los claims cerrados de reservas canceladas, el historial de solo agregado y las FK del mismo negocio.

## Idempotencia y seguridad

- Identificadores UUID v5 derivados de un namespace fijo, del id del negocio y de una clave estable. Las inserciones usan `ON CONFLICT DO NOTHING`. Ninguna fila de otro negocio puede compartir esos IDs.
- Una sola transacción, con el mismo bloqueo del negocio que usa la API (`FOR NO KEY UPDATE`). Si algo falla, no queda nada escrito.
- No usa `TRUNCATE`, `DELETE` ni DDL. La única actualización completa la descripción vacía del negocio.
- Rechaza sin escribir si falta el negocio, el catálogo de permisos o el calendario base; si el calendario base ya tiene horarios ajenos; si la política exige seña, o si el correo o el nombre de rol de ejemplo ya están en uso.

### Ejecutarlo otra vez

Las fechas se calculan en la zona horaria del negocio respecto de la primera ejecución de cada edición. Esa fecha de referencia queda en la excepción de capacitación de la edición (id determinista `e<edición>:exception:training`), que siempre empieza dos días después: la fecha local de su inicio menos dos días es la referencia. La fila existe aunque el bloqueo no se haya aplicado, porque entonces se guarda ya retirada (`removed_at` y `removed_by_membership_id` de Recepción, en la misma inserción); la API ignora las excepciones retiradas tanto en los listados del CRM como en la disponibilidad, así que solo sirve de registro. Correrlo de nuevo, el mismo día o cualquier otro, recalcula el mismo plan y no crea ni modifica nada: ni clientes ni reservas. La prueba de integración lo verifica comparando la cantidad de filas de todas las tablas y el contenido de las reservas.

Por eso los datos envejecen. Una semana después, el “hoy” de la demo queda vacío y las reservas confirmadas de entonces aparecen pendientes de cerrar.

### Actualización

Para poblar de nuevo los días alrededor de hoy, ejecutá una edición nueva:

```bash
DEMO_TENANT_SLUG=barberia-demo DEMO_SEED_CONFIRM=barberia-demo DEMO_SEED_EDITION=2 pnpm db:demo-tenant
```

Agrega un lote nuevo de reservas y su bloqueo, con fechas relativas al día de esa ejecución. El catálogo, los horarios, el personal y los clientes no cambian. Respeta lo que ya hay en el negocio, de ediciones anteriores o del evaluador:

- **Bloqueo de la edición.** Se aplica solo si ninguna reserva vigente (que no esté cancelada ni vencida) cae en su rango, en cualquier recurso, porque un bloqueo del calendario base cierra a todos. Si alguna cae, no se aplica: se guarda retirado, solo como registro de la fecha de referencia, y la salida lo informa como `withdrawn`.
- **Reservas omitidas.** Cada reserva del plan se omite y se cuenta si:
  - el servicio o el recurso está desactivado (`is_active = false`);
  - cae en un bloqueo vigente (`BLOCK` sin `removed_at`) del calendario base o del calendario propio de su recurso, incluidos los de ediciones anteriores y los que agregue el equipo;
  - el recurso ya tiene una reserva vigente en ese horario.

Correr otra vez la misma edición no crea nada: las reservas ya creadas se saltean por su id, y las omitidas se vuelven a evaluar contra el mismo estado. Solo se crearían si después se libera su horario o se reactiva su catálogo, y siempre dentro del mismo plan.

### Limpieza

El esquema prohíbe borrar reservas, claims e historial, así que no hay una limpieza destructiva. Usá un negocio dedicado a la demo. Para retirarlo, desactivá desde el CRM o la consola las membresías y los servicios o recursos que correspondan. Si hace falta liberar horarios futuros, cancelá esas reservas con la API: solo las del negocio de demo, identificadas por su `tenant_id`.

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

## Producción (propuesta para aprobar)

**No implementado en este cambio.** Requiere la aprobación de Nahuel.

### Cómo se migra hoy

`infra/production/bin/deploy.sh <sha>` toma un backup protegido con `backup-db.sh pre-<sha>` (`pg_dump` en formato custom más roles, directorio de root con `SHA256SUMS`), detiene la API y ejecuta `node ops/db-migrate.mjs` dentro de la imagen de la API mediante `run_api_tool`. Ese contenedor usa sistema de archivos de solo lectura, `cap-drop ALL` y la red de la base, con la credencial del migrador de `drizzle.env`. Después reaplica los grants. La imagen trae código compilado y no incluye `tsx` ni `packages/database/scripts`.

### Propuesta

1. **Artefacto.** Compilar la provisión dentro del paquete (`src/demo-tenant.ts`, exportado) y agregar `infra/production/runtime/demo-tenant.mjs`, copiado a `apps/api/ops/` como `db-migrate.mjs`. Así corre en la imagen sin herramientas de desarrollo.
2. **Credencial.** No usar el migrador, que es dueño del esquema y puede hacer DDL. El script solo necesita `SELECT`, `INSERT` y un `UPDATE` de `tenants`, que ya tiene `agendoxa_runtime`. Alternativa más estricta: un rol `agendoxa_demo_seed` con esos permisos sobre las tablas listadas en [qué crea](#qué-crea).
3. **Lanzador.** `infra/production/bin/demo-tenant.sh <slug>`, solo para root, que:
   - exige el slug como argumento y pide escribirlo de nuevo en un TTY, en lugar de leer `DEMO_SEED_CONFIRM` del entorno;
   - toma `backup-db.sh "pre-demo-<slug>"` y aborta si falla;
   - ejecuta `run_api_tool --env-file <runtime.env> -e DEMO_TENANT_SLUG -e DEMO_SEED_CONFIRM <imagen actual> node ops/demo-tenant.mjs`, sin detener la API, porque el bloqueo del negocio serializa las escrituras;
   - registra fecha, release, slug, backup y resultado en `releases.log`, sin credenciales.
4. **Orden.** Crear el negocio con la consola, correr el lanzador, verificar con `smoke.sh` y una sesión del Admin del demo. Si algo sale mal, la transacción ya revirtió. Si el resultado no sirve, `restore-db.sh` con el backup tomado, aplicando el mismo criterio que para una migración.
5. **Pendiente de decidir.** Si el demo vive en la misma instancia que negocios reales: el aislamiento lo da `tenant_id`, y los dos usuarios de ejemplo son globales.
