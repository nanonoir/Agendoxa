# Despliegue, recuperación y operación básica

Procedimiento manual y reproducible para instalar y actualizar Agendoxa en un VPS con Docker Compose (OPS-01 [#126](https://github.com/nanonoir/Agendoxa/issues/126), OPS-02 [#127](https://github.com/nanonoir/Agendoxa/issues/127) y el alcance parcial de OPS-03 [#128](https://github.com/nanonoir/Agendoxa/issues/128)). El borde de red sigue el [ADR-0006](../design-docs/decisions/ADR-0006-cloudflare-tunnel-edge.md) (`Proposed`). Un smoke test satisfactorio no reemplaza la validación integral de OPS-04 ni habilita un piloto comercial.

Todos los artefactos están en [`infra/production/`](../../infra/production/). Ningún archivo versionado contiene secretos.

## 1. Topología

| Servicio | Imagen | Redes | Exposición |
|---|---|---|---|
| `postgres` | `postgres:18-alpine` | `database` (interna) | Ninguna |
| `api` (NestJS) | `agendoxa-api:<sha>` | `database`, `edge`, `messaging` | Solo por el túnel (`/api/*`) |
| `web` (Next.js standalone) | `agendoxa-web:<sha>` | `edge` | Solo por el túnel (resto de rutas) |
| `cloudflared` | `cloudflare/cloudflared` fijada por digest | `edge` | Conexión saliente a Cloudflare |
| `waha` (proyecto aparte) | `devlikeapro/waha` GOWS fijada por digest | `messaging` | Ninguna |

- Mismo origen: `https://agendoxa.onflowlabs.com/api/*` → `agendoxa-api:3001`; todo lo demás → `agendoxa-web:3000` ([`cloudflared/config.yml`](../../infra/production/cloudflared/config.yml)). `/api/v1/webhooks/*` responde 404 en el borde: WAHA llama al API por la red privada `messaging` (`http://agendoxa-api:3001/api/v1/webhooks/waha/<connectionId>`). `/health` no es público.
- Ningún servicio publica puertos en el host. El API y la web corren con usuario no root, sistema de archivos de solo lectura, `cap_drop: ALL`, `no-new-privileges`, límites de memoria/CPU/PIDs y logs `json-file` rotados (3 × 10 MiB).
- Las reglas del subdominio en Cloudflare están versionadas en [`cloudflare/rules.json`](../../infra/production/cloudflare/rules.json): sin caché salvo `/_next/static/*`, HSTS y cabeceras de seguridad, TLS estricto y límite por IP para `POST /api/v1/session`. [`apply-cloudflare-rules.sh`](../../infra/production/bin/apply-cloudflare-rules.sh) solo reemplaza las reglas con `ref` `agendoxa-*`.

## 2. Rutas en el host

| Ruta | Contenido |
|---|---|
| `/srv/onflowlabs/apps/agendoxa/repository` | Clon de solo lectura (deploy key), en `detached HEAD` en la versión desplegada |
| `/srv/onflowlabs/apps/agendoxa/backups` | Backups protegidos (`0700`, root) |
| `/srv/onflowlabs/apps/agendoxa/state` | `current-release` y `releases.log` |
| `/etc/onflowlabs/apps/agendoxa` | Secretos y archivos de entorno (`0700`/`0600`, root) |
| `/etc/agendoxa/operators.json` | Mapa de operadores de la consola (root, sin escritura de grupo/otros) |

## 3. Credenciales y privilegios

[`configure.sh`](../../infra/production/bin/configure.sh) genera solo los secretos ausentes y renderiza los archivos derivados desde las plantillas [`env/`](../../infra/production/env/). Conserva los secretos originales, pero vuelve a escribir los archivos derivados.

**Configuración manual de OpenAI.** Cada ejecución de `configure.sh` regenera `api.env` desde la plantilla versionada. Para el agente, solo toma de `agent.env` los campos `GROQ_API_KEY` y `AGENT_PRODUCTION_TENANT_IDS`. Si OpenAI se configuró a mano en `api.env`, la regeneración pisa esos ajustes. Conservá esa configuración de forma segura y restaurala antes del despliegue.

| Rol | Uso | Privilegios |
|---|---|---|
| `agendoxa_bootstrap` | Dueño del clúster; roles, backups, restauraciones | Superusuario del contenedor; nunca llega a una aplicación |
| `agendoxa_migrator` | Migraciones Drizzle y grants de negocio | Dueño de los objetos de `public` |
| `agendoxa_jobs_migrator` | `jobs:migrate` | Dueño del esquema `pgboss` |
| `agendoxa_agent_migrator` | `agent:provision-checkpoints` | Dueño del esquema `agent_checkpoints` |
| `agendoxa_runtime` | API y `demo-tenant.sh` | DML en tablas de `public` y `pgboss`; sin DDL ni `TRUNCATE` |
| `agendoxa_agent_runtime` | Checkpoints de LangGraph | DML en las tres tablas de checkpoints; sin acceso a negocio |
| `agendoxa_maintenance` | `idempotency:purge` | Columnas acotadas de `http_idempotency_records` |
| `agendoxa_console` | Consola de operador | Tablas/columnas de identidad y auditoría según el [runbook de la consola](operator-console-runbook.md) |

Los grants están en [`sql/`](../../infra/production/sql/) y se reaplican en cada release. [`verify-privileges.sh`](../../infra/production/bin/verify-privileges.sh) imprime los permisos efectivos (incluidos los heredados, de `PUBLIC` y por columna) y falla si alguno no coincide.

## 4. Instalación limpia

1. Preparar Docker y Docker Compose, el clon del repositorio y los directorios de la sección 2.
2. `sudo infra/production/bin/configure.sh` para generar los secretos y los archivos de entorno.
3. Levantar WAHA: `docker compose -p agendoxa-waha-qualification -f infra/production/waha/compose.yml up -d --wait`.
4. Crear el túnel exclusivo con configuración local y guardar sus credenciales en `/etc/onflowlabs/apps/agendoxa/cloudflared/credentials.json` (propietario `65532`, modo `0400`). Crear el CNAME proxied del subdominio hacia `<tunnel-id>.cfargotunnel.com` y aplicar `apply-cloudflare-rules.sh`.
5. Construir, transferir y desplegar la versión según la sección 5. La primera ejecución de `deploy.sh` crea el esquema completo.
6. Programar la purga de idempotencia (TD-09) con `sudo infra/production/bin/install-maintenance-timer.sh`, que crea un timer systemd cada 15 minutos con la credencial `agendoxa_maintenance`.
7. Dar de alta el operador y el negocio (sección 7).

La instalación desde cero (configuración, migraciones, pg-boss, checkpoints, arranque, smoke y permisos) se ensayó en un host descartable aislado; la evidencia está en el [ExecPlan](../exec-plans/active/ops-01-02-deployment.md).

## 5. Release

Solo se despliega una versión aprobada de `main`. Como alternativa de demostración, puede desplegarse una versión aprobada de `staging`, identificada como tal.

1. **Identificar la versión.** `git fetch origin && git rev-parse origin/main`; anotar el SHA completo.
2. **Construir fuera del VPS.** `infra/production/bin/build-release.sh <sha>` construye ambas imágenes desde un `git archive` limpio del commit y las etiqueta y rotula con el SHA. Las bases están fijadas por digest y la instalación usa `--frozen-lockfile`.
3. **Transferir.** `infra/production/bin/transfer-release.sh <sha> deploy@<host> -p <puerto> -i <clave>` transmite las imágenes con `docker save | ssh docker load`, sin registro ni compilación en el VPS.
4. **Posicionar el repositorio.** En el VPS: `git -C <repository> fetch origin && git -C <repository> checkout --detach <sha>`.
5. **Desplegar.** `sudo <repository>/infra/production/bin/deploy.sh <sha>` compara las claves asignadas de `api.env.example` con `api.env`. Si falta alguna, lista solo los nombres y aborta antes de detener el API o aplicar migraciones. Agregá las claves faltantes con los valores correspondientes a ese entorno. El script conserva las asignaciones existentes y permite claves extra, por ejemplo las de OpenAI. Si la validación pasa, el despliegue continúa en este orden.
   1. detención del API y del timer de purga, y verificación de que no queda ninguna sesión de `agendoxa_runtime`, `agendoxa_agent_runtime`, `agendoxa_console` ni `agendoxa_maintenance` (espera hasta 30 s). Si algo no se detiene, o no se puede verificar que se detuvo, **aborta sin backup ni migración** y rearranca la versión anterior;
   2. backup de corte (`backup-db.sh`) y verificación con `pg_restore --list`; si falla, aborta igual que en el paso anterior;
   3. roles y ACL (`01-roles.sql`), migraciones Drizzle, grants de negocio, `jobs:migrate`, grants de pg-boss y provisión de checkpoints;
   4. arranque de API y web con `--wait` sobre los healthchecks, conector del túnel y smoke interno;
   5. registro en `state/releases.log` (versión, anterior y backup).
6. **Verificar desde afuera.** `infra/production/bin/smoke.sh https://agendoxa.onflowlabs.com` y `sudo infra/production/bin/verify-privileges.sh`.
7. **Medir.** `sudo infra/production/bin/measure.sh` antes y después; comparar consumo y estado de los demás proyectos.

Una sesión abierta de la consola de operador bloquea el corte: cerrarla y repetir. Un fallo posterior al backup de corte deja el API detenido, el backup listo y lo indica en el log: corregir la causa con el rol adecuado y repetir, o aplicar el rollback. Nunca otorgar DDL al runtime ni desactivar jobs para ocultar un fallo.

Al cambiar la compuerta de detención del API en `deploy.sh`, ejecutar desde la raíz `bash infra/production/test/deploy-stop-check.sh` (Git Bash o Linux; usa stubs, sin root, Docker ni base). Comprueba que una clave faltante aborta antes del corte, que un `compose ps` fallido o un API en ejecución abortan sin backup ni migración, y que una salida vacía continúa. El CI no la ejecuta.

## 6. Rollback y recuperación

- **Solo código** (el esquema actual es compatible con la versión anterior; las migraciones aditivas lo son): `git checkout --detach <anterior>` y `sudo infra/production/bin/rollback.sh <anterior>`.
- **Código y datos** (la versión fallida aplicó una migración incompatible): `sudo infra/production/bin/rollback.sh <anterior> --restore <backup>`. Primero toma otro backup del estado actual. Se pierden los datos escritos después del backup elegido: registrar la decisión.
- **Restauración aislada:** `sudo infra/production/bin/restore-db.sh <backup> --confirm` restaura en una base temporal, intercambia los nombres solo si todo salió bien, conserva la base anterior como `agendoxa_before_restore_<timestamp>` y reaplica los ACL de la base. Después: `deploy.sh <sha> --skip-migrations`.

- **Ensayo sin impacto:** `sudo infra/production/bin/restore-db.sh <backup> --rehearse` verifica la integridad, restaura en una base aislada `agendoxa_rehearsal_<timestamp>` sin detener nada, muestra testigos (conteos y privilegios del runtime) y la duración, y elimina la base al terminar.
- **Si el intercambio falla a mitad de camino:** como bootstrap sobre `postgres`, renombrar la base sobreviviente (`agendoxa_before_restore_<ts>` o `agendoxa_restore_<ts>`) a `agendoxa`, ejecutar `ALTER DATABASE agendoxa WITH ALLOW_CONNECTIONS true` y reaplicar `01-roles.sql`.

**Respaldo diario (piloto funcional, SPEC-05).** `sudo infra/production/bin/install-backup-timer.sh` instala `agendoxa-backup.timer` (03:30, persistente), que ejecuta `backup-daily.sh`: backup `<ts>-daily` con el mismo `backup-db.sh` (serializado con el de corte), comprobación de permisos `root 0700`/`0600` y de integridad, y eliminación solo de los `*-daily` con más de 7 días; los `pre-<sha>` no se podan. Resultados en `state/backups.log`; fallos en `systemctl status agendoxa-backup.service`. RPO de diseño: hasta 24 h de datos (o desde el último backup de corte) para fallos de base o de datos. El backup vive en el mismo VPS: **no cubre la pérdida del host**.

La recuperación se ensayó en el host descartable: backup, cambio posterior, restauración (3,4 s para el volumen de prueba) y rearranque con smoke aprobado; el cambio posterior desapareció y la sesión siguió válida. Los backups externos y cifrados, y la automatización de restauraciones, son pendientes de OPS-03.

## 7. Operador, negocio y acceso al CRM

1. `sudo infra/production/bin/install-operator.sh agendoxa-op-<nombre> <operatorId> <clave-publica>` crea la cuenta POSIX nominada (sin contraseña ni acceso a Docker), instala el lanzador y la regla sudo que permite **solo** `/usr/local/sbin/agendoxa-operator-console` sin argumentos, y registra el mapeo en `/etc/agendoxa/operators.json`.
2. `ssh -t agendoxa-op-<nombre>@<host> sudo /usr/local/sbin/agendoxa-operator-console` abre la consola dentro de la imagen de la versión actual, con el UID del operador y la base de usuarios del host, y con la credencial `agendoxa_console` que el operador nunca lee.
3. **Crear negocio** registra el negocio y su primer Admin. Los roles adicionales se crean desde el CRM; **Agregar membresía** vincula cuentas existentes a un rol.
4. Catálogo, horarios y políticas se configuran desde el CRM con la sesión del Admin.

Esta variante usa una regla sudo de un único comando en lugar de una cuenta sin sudo: el operador no obtiene acceso a Docker ni a la credencial de la base.

## 8. Negocio de demostración

Completa un negocio de demo con datos sintéticos ([detalle](demo-tenant.md#producción)). Se ejecuta **solo con la aprobación de Nahuel**, registrada en el issue o PR correspondiente, y **nunca sobre La Cortada** ni sobre otro negocio con clientes reales. Para Onflowlabs ver además la sección 8 bis.

1. **Precondiciones.** La versión actual está desplegada y sana, y el negocio de demo existe. Se crea con la consola de operador (sección 7, **Crear negocio**), con un slug propio, por ejemplo `demo-onflowlabs`, y sin configurar horarios ni una política con seña.
2. **Ejecutar.** `sudo infra/production/bin/demo-tenant.sh <slug>` desde una terminal interactiva (con `DEMO_ADOPT_CONFIG=true` si el negocio tiene otros horarios o exige seña; con `DEMO_SEED_DRY_RUN=true` para ensayar; para una edición nueva, `DEMO_SEED_EDITION=2`). Pide el slug y las contraseñas, toma el backup `pre-demo-<slug>`, ensaya, escribe con `agendoxa_runtime` sin detener la API, verifica el ingreso del evaluador y lo registra en `state/releases.log` ([pasos](demo-tenant.md#cómo-corre)).
3. **Verificar.**
   - La salida informa cuántas reservas creó u omitió y si el bloqueo de capacitación quedó vigente.
   - `tail -n 1 state/releases.log` muestra `result=ok verify=ok`.
   - `infra/production/bin/smoke.sh https://agendoxa.onflowlabs.com` pasa.
   - Con el Admin del demo, Inicio, Agenda, Reservas y Clientes muestran datos.
   - Con el Admin de otro negocio, nada del demo es visible.
   - Una segunda ejecución de la misma edición informa `0 new bookings`.
4. **Revertir.**
   - Un fallo revierte la transacción: no queda nada escrito.
   - Si el resultado no sirve: `sudo infra/production/bin/restore-db.sh <backup pre-demo-<slug>> --confirm` y después `deploy.sh <sha actual> --skip-migrations` (sección 6). Se pierde lo escrito por **todos** los negocios después del backup: registrar la decisión.

## 8 bis. Acceso y perfil de evaluación (piloto funcional, SPEC-01)

Para el negocio operativo (Onflowlabs). Durante la evaluación MVP (decisión D-A, 2026-12-14), mientras no haya clientes reales ni WhatsApp abierto a clientes, `demo-tenant.sh onflowlabs` puede completarlo con el [dataset de Onflowlabs](demo-tenant.md), incluidas las cuentas Staff y Evaluador (sección 8, con las contraseñas como indica [cuentas](demo-tenant.md#cuentas)). El dueño `nahuel@onflowlabs.com` es el Admin creado con la consola (sección 7). Antes de abrir a clientes es obligatoria la [salida del dataset](demo-tenant.md#salida-antes-de-abrir-a-clientes-d-a), y después `demo-tenant.sh` no se vuelve a usar sobre este negocio. El perfil de evaluación (paso 4) es la alternativa que no toca la configuración: solo agrega historial ficticio terminado.

Con horarios base distintos o una política con seña, el dataset se niega salvo con `DEMO_ADOPT_CONFIG=true`. También desactiva la membresía del evaluador anterior (`evaluador@onflowlabs.com`) y completa los permisos delegables que falten en el rol «Evaluador», si ningún otro miembro lo usa. El ensayo del lanzador muestra cualquier rechazo antes de escribir.

1. **Cuenta del evaluador.** Con el dataset, la crea `demo-tenant` (correo `evaluador@devlights.com`, rol «Evaluador» con todos los permisos delegables). Sin el dataset, con la consola de operador (sección 7): crear la cuenta con contraseña ingresada en la terminal (nunca en el repositorio, la landing, los logs ni la evidencia). Desde el CRM, el Admin crea el rol personalizado «Evaluador» con los permisos delegables que correspondan y, con la consola, **Agregar membresía** vincula la cuenta a ese rol. La contraseña del evaluador es pública en el README durante la evaluación MVP (D-B); se rota o se da de baja antes de abrir a clientes reales.
2. **Permisos del rol «Evaluador» (aprobado por Nahuel el 2026-12-14):** `messaging.connections.read`, `messaging.conversations.read`, `messaging.conversations.reply`, `messaging.conversations.handoff` y `messaging.ai.manage` (encender y apagar la IA del negocio), además de los permisos de CRM que correspondan. La IA encendida sigue sujeta a las compuertas productivas del agente (sección 9).
3. **Límites garantizados por backend.** Roles y membresías son solo del Admin (`system_key = ADMIN`); `messaging.connections.manage` (alta, edición, pausa, reanudación, retiro, QR, secreto del webhook y controles por conexión) no es delegable (migración `0028`), así que ningún rol personalizado puede retirar, desvincular o revincular WhatsApp. No existe un comando de eliminación del negocio. No se entregan credenciales de operador de plataforma. Evidencia: `apps/api/test/evaluator-access.integration-spec.ts`.
4. **Perfil de evaluación.** `sudo infra/production/bin/evaluation-profile.sh <slug>` (backup `pre-eval-<slug>`, confirmación del slug). Solo agrega 12 clientes ficticios (teléfonos `+1 202 555 0150–0161`) y reservas terminales que terminaron al menos un día antes de su primera ejecución, sobre servicios y recursos activos del propio negocio, salteando horarios ya ocupados. No escribe configuración, ocupación actual o futura, mensajes ni trabajos. Aborta sin escribir si falta el Admin, hay seña en la política del negocio o no hay un servicio activo en un recurso activo. Repetirlo no escribe nada.
5. **Retiro.** Desactivar la membresía del evaluador desde el CRM; el historial y el perfil no se borran (inmutabilidad de reservas y eventos). Cualquier eliminación de datos personales sigue el procedimiento manual de RF-13.

## 9. Capacidades y activación

| Capacidad | Estado en esta entrega | Mecanismo |
|---|---|---|
| Sitio público y perfil de negocio | Habilitado | Siempre montado |
| CRM web: inicio de sesión, perfil del negocio, roles, permisos y membresías | Habilitado | `IDENTITY_HTTP_ENABLED=true`, perfil de cookie `https` y origen exacto |
| API privado del CRM: catálogo, calendarios, políticas, agenda, reservas, clientes y mensajería | Habilitado en el API | Mismas sesiones; las pantallas web de estas secciones todavía funcionan solo contra mocks y responden 404 con el API real ([TD-08](../exec-plans/tech-debt-tracker.md)) |
| Jobs durables (pg-boss) | Habilitado | `JOBS_ENABLED=true` tras `jobs:migrate` y grants |
| Mensajería WhatsApp/WAHA (operación humana) | Preparada; sin números vinculados | Variables `WAHA_*`. La pantalla **Configuración › Conexiones WhatsApp e IA** usa el API real (piloto SPEC-02): alta, edición, pausa, reanudación, retiro y QR solo para el Admin; lectura y la IA del negocio para roles con esos permisos. Retirar no cierra la sesión en el teléfono (se cierra desde *Dispositivos vinculados*). La vinculación real se coordina con Nahuel en una ventana sin otro entorno consumiendo la cuenta |
| Agente conversacional | **Deshabilitado** salvo `agent.env` | Sin `/etc/onflowlabs/apps/agendoxa/agent.env`, `configure.sh` renderiza `AGENT_PROVIDER=fake`, que en producción resuelve a `disabled` (nunca responde con el modelo guionado). Con ese archivo (`root:root 0600`, `GROQ_API_KEY` y `AGENT_PRODUCTION_TENANT_IDS`), Groq `openai/gpt-oss-20b`/`dialogue` atiende **solo** a esos tenants (piloto D9/D16). La IA del negocio (`tenants.ai_enabled`) sigue apagada por defecto. Las conexiones nuevas nacen con su propia IA encendida, pero no actúa mientras el negocio o el proveedor estén apagados |

Groq en producción exige clave, `AGENT_CHECKPOINT_DATABASE_URL` y al menos un tenant autorizado: si falta algo, el API **no arranca** (el smoke del despliegue falla) en lugar de degradar a otro proveedor o a memoria. `AGENT_SYNTHETIC_TENANT_IDS` está prohibido en producción y `AGENT_PRODUCTION_TENANT_IDS` fuera de ella. La activación para la evaluación (D9) es una autorización separada: requiere el agente habilitado en el negocio y la conexión, y la comprobación manual del PRD. OpenAI sigue requiriendo `AGENT_OPENAI_PAID_ENABLED=true` y su clave.

## 10. Comprobaciones de seguridad operativa

- `smoke.sh`: HTTPS y redirección, HSTS, ruteo, respuestas privadas `no-store`, ausencia de caché en el borde, webhook bloqueado, `/health` no público y rechazo de orígenes cruzados.
- `measure.sh`: sockets que escuchan fuera de loopback (solo SSH y el servidor web preexistente), consumo y salud de todos los contenedores del host.
- `verify-privileges.sh`: mínimo privilegio efectivo de cada rol.
- Rotación de logs de Docker en todos los servicios de Agendoxa.

Las alertas, el monitoreo integral y los procedimientos completos de incidentes son pendientes de OPS-03.
