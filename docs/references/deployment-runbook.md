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

[`configure.sh`](../../infra/production/bin/configure.sh) genera solo los secretos ausentes y renderiza los archivos derivados desde las plantillas [`env/`](../../infra/production/env/). Nunca reemplaza un secreto existente.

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
5. **Desplegar.** `sudo <repository>/infra/production/bin/deploy.sh <sha>` ejecuta, en este orden:
   1. backup protegido (`backup-db.sh`) y verificación con `pg_restore --list`;
   2. detención del API (ventana de migración con un único ejecutor durable);
   3. roles y ACL (`01-roles.sql`), migraciones Drizzle, grants de negocio, `jobs:migrate`, grants de pg-boss y provisión de checkpoints;
   4. arranque de API y web con `--wait` sobre los healthchecks, conector del túnel y smoke interno;
   5. registro en `state/releases.log` (versión, anterior y backup).
6. **Verificar desde afuera.** `infra/production/bin/smoke.sh https://agendoxa.onflowlabs.com` y `sudo infra/production/bin/verify-privileges.sh`.
7. **Medir.** `sudo infra/production/bin/measure.sh` antes y después; comparar consumo y estado de los demás proyectos.

Un fallo antes del arranque deja el API detenido y el backup listo: corregir la causa con el rol adecuado y repetir, o aplicar el rollback. Nunca otorgar DDL al runtime ni desactivar jobs para ocultar un fallo.

## 6. Rollback y recuperación

- **Solo código** (el esquema actual es compatible con la versión anterior; las migraciones aditivas lo son): `git checkout --detach <anterior>` y `sudo infra/production/bin/rollback.sh <anterior>`.
- **Código y datos** (la versión fallida aplicó una migración incompatible): `sudo infra/production/bin/rollback.sh <anterior> --restore <backup>`. Primero toma otro backup del estado actual. Se pierden los datos escritos después del backup elegido: registrar la decisión.
- **Restauración aislada:** `sudo infra/production/bin/restore-db.sh <backup> --confirm` restaura en una base temporal, intercambia los nombres solo si todo salió bien, conserva la base anterior como `agendoxa_before_restore_<timestamp>` y reaplica los ACL de la base. Después: `deploy.sh <sha> --skip-migrations`.

La recuperación se ensayó en el host descartable: backup, cambio posterior, restauración (3,4 s para el volumen de prueba) y rearranque con smoke aprobado; el cambio posterior desapareció y la sesión siguió válida. Los backups periódicos, externos y cifrados, y la automatización de restauraciones, son pendientes de OPS-03.

## 7. Operador, negocio y acceso al CRM

1. `sudo infra/production/bin/install-operator.sh agendoxa-op-<nombre> <operatorId> <clave-publica>` crea la cuenta POSIX nominada (sin contraseña ni acceso a Docker), instala el lanzador y la regla sudo que permite **solo** `/usr/local/sbin/agendoxa-operator-console` sin argumentos, y registra el mapeo en `/etc/agendoxa/operators.json`.
2. `ssh -t agendoxa-op-<nombre>@<host> sudo /usr/local/sbin/agendoxa-operator-console` abre la consola dentro de la imagen de la versión actual, con el UID del operador y la base de usuarios del host, y con la credencial `agendoxa_console` que el operador nunca lee.
3. **Crear negocio** registra el negocio y su primer Admin. Los roles adicionales se crean desde el CRM; **Agregar membresía** vincula cuentas existentes a un rol.
4. Catálogo, horarios y políticas se configuran desde el CRM con la sesión del Admin.

Esta variante usa una regla sudo de un único comando en lugar de una cuenta sin sudo: el operador no obtiene acceso a Docker ni a la credencial de la base.

## 8. Negocio de demostración

Completa un negocio de demo con datos sintéticos ([detalle](demo-tenant.md#producción)). Se ejecuta **solo con la aprobación de Nahuel**, registrada en el issue o PR correspondiente, y **nunca sobre La Cortada** ni sobre otro negocio con clientes reales.

1. **Precondiciones.** La versión actual está desplegada y sana, y el negocio de demo existe. Se crea con la consola de operador (sección 7, **Crear negocio**), con un slug propio, por ejemplo `barberia-demo`, y sin configurar horarios ni una política con seña.
2. **Ejecutar.** `sudo infra/production/bin/demo-tenant.sh <slug>` desde una terminal interactiva. Para una edición nueva: `sudo DEMO_SEED_EDITION=2 infra/production/bin/demo-tenant.sh <slug>`. Pide escribir el slug otra vez, toma el backup `pre-demo-<slug>`, ejecuta `ops/demo-tenant.mjs` de la versión actual con `agendoxa_runtime` sin detener la API y registra el resultado en `state/releases.log`.
3. **Verificar.**
   - La salida informa cuántas reservas creó u omitió y si el bloqueo de capacitación quedó vigente.
   - `tail -n 1 state/releases.log` muestra `result=ok`.
   - `infra/production/bin/smoke.sh https://agendoxa.onflowlabs.com` pasa.
   - Con el Admin del demo, Inicio, Agenda, Reservas y Clientes muestran datos.
   - Con el Admin de otro negocio, nada del demo es visible.
   - Una segunda ejecución de la misma edición informa `0 new bookings`.
4. **Revertir.**
   - Un fallo revierte la transacción: no queda nada escrito.
   - Si el resultado no sirve: `sudo infra/production/bin/restore-db.sh <backup pre-demo-<slug>> --confirm` y después `deploy.sh <sha actual> --skip-migrations` (sección 6). Se pierde lo escrito por **todos** los negocios después del backup: registrar la decisión.

## 9. Capacidades y activación

| Capacidad | Estado en esta entrega | Mecanismo |
|---|---|---|
| Sitio público y perfil de negocio | Habilitado | Siempre montado |
| CRM web: inicio de sesión, perfil del negocio, roles, permisos y membresías | Habilitado | `IDENTITY_HTTP_ENABLED=true`, perfil de cookie `https` y origen exacto |
| API privado del CRM: catálogo, calendarios, políticas, agenda, reservas, clientes y mensajería | Habilitado en el API | Mismas sesiones; las pantallas web de estas secciones todavía funcionan solo contra mocks y responden 404 con el API real ([TD-08](../exec-plans/tech-debt-tracker.md)) |
| Jobs durables (pg-boss) | Habilitado | `JOBS_ENABLED=true` tras `jobs:migrate` y grants |
| Mensajería WhatsApp/WAHA (operación humana) | Preparada; sin números vinculados | Variables `WAHA_*`. La pantalla de WhatsApp del CRM todavía no usa el API real: la vinculación se hace con la sesión del Admin vía `POST /api/v1/tenants/{tenantId}/channel-connections` y `.../{connectionId}/qr` |
| Agente conversacional | **Deshabilitado** | El proveedor de producción resuelve a `disabled` (`AGENT_OPENAI_PAID_ENABLED=false`, sin clave), y la IA del negocio (`tenants.ai_enabled`) está apagada por defecto. Las conexiones nuevas nacen con su propia IA encendida, pero no actúa mientras el negocio o el proveedor estén apagados |

El agente sigue deshabilitado hasta cumplir sus condiciones de activación: el checklist manual de WhatsApp de AGT-04 está abierto y el cambio del grafo de #280 requiere repetir las evaluaciones reales afectadas. Para activarlo hace falta una decisión explícita: clave de OpenAI, `AGENT_OPENAI_PAID_ENABLED=true` y las banderas del negocio y la conexión.

## 10. Comprobaciones de seguridad operativa

- `smoke.sh`: HTTPS y redirección, HSTS, ruteo, respuestas privadas `no-store`, ausencia de caché en el borde, webhook bloqueado, `/health` no público y rechazo de orígenes cruzados.
- `measure.sh`: sockets que escuchan fuera de loopback (solo SSH y el servidor web preexistente), consumo y salud de todos los contenedores del host.
- `verify-privileges.sh`: mínimo privilegio efectivo de cada rol.
- Rotación de logs de Docker en todos los servicios de Agendoxa.

Las alertas, el monitoreo integral y los procedimientos completos de incidentes son pendientes de OPS-03.
