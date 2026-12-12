# Preparar y verificar la consola de operador

Usá esta guía primero en una instancia descartable. La consola de IAM-01 no abre puertos y no se ejecuta como `root`. La prueba local del CLI no certifica la configuración SSH ni los permisos efectivos de un piloto.

## Preparación por Plataforma/DBA

1. **Prepará el artefacto.** En el mismo sistema POSIX de destino, usá Node 24 y pnpm 12.16.1, instalá con lockfile congelado y compilá shared, database y API. Instalá el artefacto y el lanzador en rutas protegidas contra escritura del operador. No reutilices binarios nativos de Windows. Las migraciones las aplica otro principal: antes de `0013_users-email-case-insensitive`, el DBA comprueba las colisiones bajo `lower(email COLLATE "C")` sin publicar direcciones. Si encuentra alguna, frena la actualización hasta resolver la identidad de cada cuenta; no las fusiones automáticamente.
2. **Asigná cuentas nominadas.** Una cuenta POSIX no privilegiada por persona, con su clave pública individual, sin sudo ni credenciales compartidas. Verificá la clave del host por un canal confiable. Permití el terminal interactivo, pero no forwarding ni captura de las pulsaciones del terminal. Verificá que la cuenta efectiva y real coincidan.
3. **Instalá el mapa.** Confirmá el nombre y UID en el host. Escribí un archivo regular `/etc/agendoxa/operators.json` propiedad de `root`, legible por las cuentas autorizadas y sin escritura de grupo u otros. Todos los directorios desde `/` deben ser reales, de `root` y sin escritura de grupo u otros. Comprobá que las ACL tampoco permitan escritura. No uses enlaces. Formato con datos de ejemplo:

   ```json
   {"operators":[{"account":"alice","uid":1001,"operatorId":"op-alice-0001"}]}
   ```

   No reutilices un `operatorId` para otra persona. Para revocar acceso, retirá su clave SSH y su mapeo, terminá las sesiones de operador ya iniciadas y revocá o rotá la credencial que esa persona podía usar.
4. **Provisioná la base.** Usá un principal de consola distinto del migrador, del API y de la purga. Partí sin privilegios heredados; habilitá conexión a esa única base y los permisos estrictamente necesarios para los comandos siguientes. No otorgues propiedad, DDL, superusuario, roles de administración ni acceso a otras bases o tablas. El DBA comprueba en PG18 descartable las operaciones y los permisos efectivos antes de trasladar los grants al piloto.

   | Tabla | Acceso que necesita la consola |
   |---|---|
   | `users` | Leer para lookup/lock, insertar altas, actualizar solo credencial, estado y timestamp. |
   | `tenants` | Leer e insertar durante bootstrap y tomar el lock del guard. |
   | `availability_calendars` | Insertar solo `tenant_id` y `scope` para crear el calendario base durante el alta. |
   | `roles`, `tenant_memberships` | Leer roles y membresías, insertar la primera afiliación y las vinculaciones. |
   | `user_sessions` | Leer lo necesario para revocar; actualizar únicamente la marca de revocación. No conceder acceso a secretos de sesión. |
   | `audit_events`, `instance_audit_events` | Insertar eventos estructurados; no actualizar, borrar ni truncar. El verificador de aceptación utiliza una credencial de auditoría distinta. |

   Los locks de fila también requieren permiso de actualización en alguna columna de la tabla bloqueada. No abras `UPDATE` sobre toda la tabla para conseguirlo. Inyectá `DATABASE_URL` desde el gestor de secretos o lanzador administrado para el proceso; no la pongas en Git, argumentos, historial, `AcceptEnv` de SSH ni logs. La credencial de la consola permite las escrituras indicadas: el mapa del CLI **no** impide que quien pueda leer esa credencial use la base directamente. Limitá el acceso al host, al lanzador y a la credencial según ese riesgo.

## Smoke con datos sintéticos

Desde un terminal local, conectate a la cuenta nominada con `ssh -t alice@host-del-piloto` después de verificar el host. En el directorio protegido y con el entorno provisionado, ejecutá `pnpm --filter @agendoxa/api operator:console`.

- La cuenta mapeada ve el menú; una cuenta no mapeada, `root` o una invocación sin TTY debe fallar antes de conectar. Probá cancelar y confirmá que el TTY vuelve a su estado normal.
- Sobre cuentas de prueba, verificá el alta con el primer ADMIN y un calendario `TENANT` vacío. Repetir el alta con el mismo slug conserva el calendario original. Probá también el alta y la vinculación de usuario, el reset, la revocación y la desactivación global. La contraseña no debe verse en el terminal. El reset y la revocación no crean sesiones.
- Con un verificador de solo lectura, comprobá la atribución del operador, el tenant cuando corresponda y que no se registren contraseñas ni tokens. Verificá que intentar dejar un negocio sin su último ADMIN no aplica la acción.
- Registrá fecha, versión, entorno, resultado y responsable; nunca copies credenciales, datos personales o transcripciones de TTY. El piloto no se habilita con solo la evidencia del pseudo-TTY local.
