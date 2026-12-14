# Dataset de demo con la temática de Onflowlabs

**Estado:** en ejecución. **Rama:** `feat/onflowlabs-demo-dataset` (desde `origin/develop` `3d24f54`). **Dueño:** Nahuel. Entrega local; publicación a decidir al validar.

## Objetivo

Que los evaluadores de Devlights recorran Agendoxa sobre el negocio real de Onflowlabs con su catálogo real (reuniones comerciales), su equipo y cuentas de acceso, en lugar del dataset de barbería. Completo cuando `pnpm db:demo-tenant` sobre el tenant de Onflowlabs deja el catálogo, horarios, personal, cuentas, clientes y reservas descritos abajo, sigue siendo idempotente y sin efectos externos, y la documentación y el README reflejan las cuentas.

## Contexto

- Dataset: [`packages/database/src/demo-tenant.ts`](../../../packages/database/src/demo-tenant.ts), CLI `scripts/demo-tenant.ts`, prueba `packages/database/test/demo-tenant.integration-spec.ts`, referencia [`docs/references/demo-tenant.md`](../../references/demo-tenant.md).
- [`evaluation-profile.ts`](../../../packages/database/src/evaluation-profile.ts) reutiliza `CUSTOMERS`, `demoId`, `insertBooking`, `occupied`.
- Reglas afectadas: PRD [RF-04 y cuentas](../../references/agendoxa-functional-pilot.md) («No ejecutar el seed general de demo sobre el negocio operativo», contraseña fuera del código) y D15 en [functional-pilot-specifications](../../design-docs/functional-pilot-specifications.md).
- Hash de contraseñas: `BcryptPasswordHasher` (IAM-03, `apps/api/src/modules/identity`).

## Alcance

Incluye:
- Servicios (sin cargo): Diagnóstico inicial 45 min; Asesoría de solución 30; Reunión de mejora o nuevo alcance 45; Revisión de propuesta 30.
- Profesionales (`PROFESSIONAL`): Nahuel (todos), Agustín (diagnóstico, asesoría, revisión), Nuria (diagnóstico, asesoría, revisión), Gonzalo (asesoría, mejora, revisión).
- Horarios base: lunes a viernes 9–18, sábado 9–13. Gonzalo con calendario propio: martes a jueves 9–18.
- Perfil (`branding` solo si vacío): «Onflowlabs — Mantené tu negocio en corriente.»
- Cuentas: dueño `nahuel@onflowlabs.com` = Admin creado con la consola (fuera del script). Staff (rol «Staff») y Evaluador (`evaluador@devlights.com`, rol «Evaluador» con todos los permisos delegables, D15/D19) creados por el dataset, con contraseña tomada de entorno y hasheada con bcrypt.
- Clientes ficticios temáticos (dueños de pymes), mismo rango telefónico reservado; 30–50 reservas en ±6 días.
- README: credenciales públicas del evaluador `evaluador@devlights.com` / `Devlights123!`; unificar `devlights` en todo el repo.
- Ajuste de RF-04/D15 con las decisiones de abajo.
- Sin pasos manuales en producción (D-E): retiro de la membresía del evaluador anterior, alineación de su contraseña, adopción opcional de horarios y seña, ensayo, y lanzador con backup, ensayo, ejecución y verificación del ingreso.

Excluye: `scripts/seed.ts` de desarrollo (`demo-barber`/`demo-club`), fixtures del agente, despliegue y push/PR.

## Plan de ejecución

1. Dataset y cuentas en `demo-tenant.ts` (+ CLI y variables de entorno), conservando idempotencia, transacción única, bloqueo del tenant y negativas.
2. Pruebas de integración actualizadas; verificar `evaluation-profile`.
3. Documentación: `demo-tenant.md`, README raíz y del paquete, `.env.example`, PRD RF-04 y D15, unificación `devlights`.

## Progreso

- [x] Rama y worktree `..\Agendoxa-onflow`.
- [x] Paso 1: dataset, cuentas, CLI y ejecutor (`1e4cdf0`); el lanzador de producción reenvía las contraseñas (`6639c1b`).
- [x] Paso 2: pruebas de integración de demo-tenant y evaluation-profile.
- [x] Paso 3: documentación y correo `devlights` (`238e2e6`).
- [x] Correcciones de revisión: validar usuarios globales, membresías y roles antes de establecer credenciales; no ampliar permisos de terceros; precisar la excepción D-A en SPEC-01 sin cambiar el perfil de evaluación.
- [x] D-E: dataset, comando, verificación, lanzador, pruebas y documentación.
- [ ] Revisión de D-E · [ ] Cierre.

Elecciones de implementación:

- Staff: `staff@onflowlabs.com`.
- Sin `DEMO_STAFF_PASSWORD` o `DEMO_EVALUATOR_PASSWORD`: la cuenta se crea sin credencial y una ejecución posterior la completa.
- Usuario existente: se reutiliza por correo solo si pasa las [guardas de cuentas y roles](../../references/demo-tenant.md#cuentas). La credencial del Staff nunca se sobrescribe y la del dueño no se toca. Si la credencial del Evaluador se reemplaza al alinearla con `DEMO_EVALUATOR_PASSWORD`, la misma transacción revoca sus sesiones; si ya coincide, se conservan.
- bcrypt costo 12; más de 72 bytes UTF-8 se rechaza sin escribir.

## Decisiones (Nahuel, 2026-12-14)

- D-A: el dataset de demo se aplica sobre el tenant real de Onflowlabs durante la evaluación MVP: aún no hay clientes reales ni WhatsApp abierto a clientes. Salida obligatoria antes de abrir a clientes: cancelar por API las reservas ficticias futuras (IDs deterministas), retirar bloqueos de capacitación, no correr nuevas ediciones; el historial ficticio permanece (el esquema prohíbe borrarlo).
- D-B: la contraseña del evaluador es pública en el README durante la evaluación MVP; rotación o baja obligatoria antes de abrir a clientes reales. Las contraseñas del dueño y del staff nunca se commitean: se ingresan por entorno/consola.
- D-C: dominio correcto `devlights`.
- D-E: sin pasos manuales. El script desactiva en el negocio provisionado solo la membresía de `evaluador@onflowlabs.com` (nunca Admin o protegida, ni otros negocios, sin borrar); alinea siempre la credencial del evaluador con `DEMO_EVALUATOR_PASSWORD` tras pasar las guardas (reemplaza la regla de no pisarla solo para el evaluador); con `DEMO_ADOPT_CONFIG=true` reemplaza horarios base y quita la seña; `DEMO_SEED_DRY_RUN=true` no escribe; el lanzador verifica el ingreso.
  - Ajuste derivado: la guarda «el rol no tiene otros miembros» no cuenta las membresías de evaluadores anteriores que quedan desactivadas. Las demás guardas no cambian.
  - Ampliación (sin pasos manuales): si al rol «Evaluador» existente le faltan permisos delegables, el script los agrega y los informa, solo si no lo usa nadie más que el evaluador. Se sigue rechazando con permisos no delegables, rol protegido, de sistema o inactivo, u otros miembros (incluidos los desactivados que no sean evaluadores anteriores, porque recuperarían un rol ampliado).

## Validación

Ejecutada el 2026-12-14 en el worktree:

- `pnpm install --frozen-lockfile`: correcto.
- `pnpm --filter @agendoxa/shared build`; database `typecheck`, `lint` y `build`; `pnpm db:check`: correctos.
- Integración PostgreSQL de `demo-tenant` y `evaluation-profile`: 20/20.
- `bash -n infra/production/bin/demo-tenant.sh` (Git Bash) y `git diff --check`: correctos.
- `pnpm format:check`: un aviso en `apps/web/src/components/use-form-validation.ts`, archivo que esta rama no modifica.

Revalidación de las correcciones de revisión (2026-12-14):

- `pnpm --filter @agendoxa/database lint`, `typecheck` y `build`: correctos.
- `pnpm --filter @agendoxa/database test:integration test/demo-tenant.integration-spec.ts test/evaluation-profile.integration-spec.ts`: 30/30 en PostgreSQL de prueba (Docker). Los casos nuevos comparan el contenido de todas las tablas públicas después de cada rechazo.
- Prettier focalizado en los tres archivos TypeScript modificados y `git diff --check`: correctos.

Validación de D-E (2026-12-14):

- `pnpm --filter @agendoxa/database lint`, `typecheck` y `build`; `pnpm db:check`: correctos.
- Integración PostgreSQL de `demo-tenant` y `evaluation-profile`: 39/39. La verificación del ingreso se prueba con un `fetch` simulado.
- `bash -n` de `demo-tenant.sh` y `git diff --check`: correctos. Una copia del lanzador con `docker`, `id`, `install` y el backup simulados recorrió éxito, ensayo rechazado, verificación fallida, release anterior y solo ensayo.
- Ampliación del rol «Evaluador» incompleto: database `lint`, `typecheck` y `build`, `pnpm db:check`, las dos specs de integración (41/41) y `git diff --check`: correctos.
- Corrección de revisión: database `lint`, `typecheck`, `build`, Prettier focalizado y `git diff --check` correctos. `demo-tenant` y `evaluation-profile` (41/41 en PostgreSQL de prueba): reemplazar la credencial revoca las sesiones del Evaluador; el ensayo, una contraseña idéntica y las sesiones ajenas quedan sin cambios.

No comprobado: build de la imagen de producción, ejecución del lanzador, ingreso real por la API con las cuentas creadas y estado del negocio desplegado (horarios, política, cuenta y rol del evaluador ya existentes).

## Resultado final

El trabajo se entrega en dos PR encadenados: PR #318 (`feat/onflowlabs-demo-dataset` ? `develop`, hasta `17aab17`) y PR 2 (esta rama ? `feat/onflowlabs-demo-dataset`). Esta rama incluye D-E y las correcciones de revisi?n hasta `802b651`.

## Implementation Outcome

### Implemented

Dataset tem?tico Onflowlabs, cuentas Staff y Evaluador con guardas; documentaci?n D-A/D-B/D-C; automatizaci?n D-E para retirar la membres?a legacy del evaluador, alinear su contrase?a con revocaci?n de sesiones, adopci?n opcional de configuraci?n, ensayo sin escritura, verificaci?n de acceso y completar permisos delegables faltantes del rol Evaluador bajo guardas.

### Deviations from Design

D-E agreg? automatizaci?n no manual a la entrega inicialmente descrita: retiro seguro de membres?a antigua, alineaci?n de credenciales, adopci?n opcional de horarios/pol?tica y comprobaci?n de ingreso por el lanzador. En revisi?n tambi?n se permiti? completar permisos delegables faltantes ?nicamente para un rol Evaluador no compartido, sin relajar las guardas restantes. La sustituci?n de contrase?a revoca sesiones en la misma transacci?n.

### Validation

Database lint, typecheck, build y `pnpm db:check` pasaron. Las pruebas PostgreSQL `demo-tenant` y `evaluation-profile` pasaron 41/41; API `evaluator-access`, 4/4. Lanzador probado con Docker simulado. PR 1 pas? de FAIL a PASS tras `17aab17`; PR 2 fue PASS WITH FINDINGS y los hallazgos se corrigieron en `802b651`.

No se verificaron build de imagen de producci?n, ejecuci?n real del lanzador ni autenticaci?n real por la API.

### Follow-up

Antes de abrir a clientes reales: ejecutar la salida D-A (cancelar reservas ficticias futuras, retirar bloques de capacitaci?n y detener nuevas ediciones) y rotar o retirar la contrase?a p?blica del evaluador seg?n D-B. Pendiente merge/release y ejecuci?n en el VPS bajo responsabilidad de Nahuel. La desactivaci?n de la membres?a legacy no genera evento de auditor?a; registrar y resolver ese d?ficit antes de depender de la auditor?a para este tipo de cambios.
