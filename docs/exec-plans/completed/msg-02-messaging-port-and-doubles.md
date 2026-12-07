# MSG-02 — Puerto de mensajería neutral y dobles

**Estado:** Implementado, reconciliado con `origin/develop` (`6d377cd`, incluyendo [MSG-01 #110](https://github.com/nanonoir/Agendoxa/issues/110) / [PR #135](https://github.com/nanonoir/Agendoxa/pull/135) mergeado en `699cea8`) y archivado en `docs/exec-plans/completed/` previo a abrir el PR hacia `develop`. El merge del PR y el cierre de [#111](https://github.com/nanonoir/Agendoxa/issues/111) quedan fuera de este paso hasta autorización y revisión final.

**Issue:** [MSG-02 #111](https://github.com/nanonoir/Agendoxa/issues/111) · **Carril:** B (Mensajería) · **Rama:** `feat/111-messaging-port` · **Base inicial:** `origin/develop` (`875e516`) · **Base reconciliada:** `origin/develop` (`6d377cd4b9c4da71f269146c7d87b4bd3866211a`).

## Objetivo

Definir e implementar el contrato interno neutral al proveedor de mensajería en `apps/api`, acompañado por un doble determinista con registro observable y comportamiento programable, fixtures sintéticos separados por responsabilidad, una suite de conformidad reutilizable por futuros adaptadores y documentación de consumo para `MSG-03` (`#112`, WAHA/GOWS), `MSG-04/05/07` y adaptadores futuros (`MSG-10` `#123` YCloud, `MSG-08` `#124` Meta Cloud API).

### Criterios observables de completitud del incremento local

1. Contratos internos en TypeScript estricto bajo `apps/api/src/modules/messaging/application/ports/` sin dependencias de NestJS, Drizzle, Express, SDKs ni módulos ajenos (`identity`, `bookings`, `notifications`, `agent`).
2. Segregación entre `MessagingTransportPort` (obligatorio para todo adaptador) y `MessagingSessionLifecyclePort` (opcional para proveedores con ciclo de sesión/QR, expresado mediante capacidades declaradas).
3. Frontera tipada entre `verifyWebhookIngress()` (sobre `Uint8Array` crudo, headers y referencia confiable de credenciales, con límite de tamaño previo al parseo y sin confiar en campos del body) y `normalizeEvent()` (función pura, síncrona y determinista sobre entrada autenticada).
4. Identidad externa con ámbito explícito de conexión y teléfono E.164 verificado opcional; preservación separada de dirección, autoría observable, origen técnico y evidencia disponible (incluyendo ecos y origen ambiguo sin clasificación abusiva ni correlación durable).
5. Distinción estricta en envío y recuperación entre `accepted`, `rejected`, `unknown` (sin reenvío implícito) y `FAILED` post-aceptación con `failureEvidence: 'definitive' | 'uncertain'` obligatoria mediante uniones discriminadas; la supresión de respuestas y `NOT-01` quedan fuera del transporte.
6. Doble determinista en `apps/api/test/doubles/`, fixtures separados (autenticación, normalización, identidad/atribución) y suite de conformidad reutilizable en `apps/api/test/conformance/`, excluidos del build de producción (`apps/api/tsconfig.build.json`).
7. Ninguna exportación HTTP del puerto en `@agendoxa/shared`, verificado mediante pruebas automatizadas de fronteras de imports y exports.
8. Guía de consumo en `docs/references/messaging-port-reference.md` diferenciando explícitamente lo que valida la suite común contra el doble de lo que debe calificar `MSG-03` en vivo.
9. Validaciones focalizadas de `@agendoxa/api` en verde, revisión independiente completada, hallazgos corregidos y commits locales atómicos en `feat/111-messaging-port` (sin push, PR, merge ni cierre de `#111`).

## Contexto y fuentes documentales

### Fuentes y jerarquía de autoridad

Es obligatorio distinguir tres niveles documentales durante toda la ejecución y revisión:

1. **`origin/develop` (`875e516b95bd7744a4f501b4ec4645fca8504888`)** — **Fuente vigente y base de implementación** de `feat/111-messaging-port`. Contiene el código actual de `apps/api`, `packages/shared`, `packages/database`, la referencia de módulo (`docs/references/backend-module-reference.md`) y el roadmap (`docs/references/roadmap.md`).
2. **PR #135 de MSG-01 (`origin/docs/110-messaging-adrs`, commit exacto `36a73a3f119cae019aa75bed8d11edfeb712d56e`)** — **Propuesta arquitectónica de referencia, pendiente de ratificación** (voto de nivel 3 pendiente; 0 revisiones registradas al inicio de MSG-02). No se apila en esta rama ni se duplican sus 22 archivos documentales; se consulta bajo demanda en modo de solo lectura. No considerar `ADR-0002` ni `ADR-0003` formalmente aceptados hasta cumplir la gobernanza vigente.
3. **Este ExecPlan (`docs/exec-plans/active/msg-02-messaging-port-and-doubles.md`)** — **Instrucciones y decisiones aprobadas (D1–D5)** por el responsable técnico para este incremento local de MSG-02.

### Reconciliación con MSG-01 y `origin/develop` (`6d377cd`)

Tras la aprobación y merge de [PR #135](https://github.com/nanonoir/Agendoxa/pull/135) en `origin/develop` (`699cea8`, head `36a73a3f119cae019aa75bed8d11edfeb712d56e`), se integró `origin/develop` (`6d377cd`, incluyendo además PR #136 y PR #137 `module-graph.spec.ts`) en `feat/111-messaging-port` sin conflictos:

- **Diff entre `36a73a3` y `origin/develop` (`6d377cd`) en documentación de MSG-01:** 0 cambios en [ADR-0002](../../design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md), [ADR-0003](../../design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md), [CON-03](../../design-docs/integration-contracts.md), [CON-01](../../design-docs/modules.md), [DOM-02](../../design-docs/tenancy.md) y [UC-03](../../product-specs/uc-03/invariants.md). Todos los contratos de MSG-02 ya coincidían exactamente con la versión mergeada, por lo que no se requirieron cambios de código en los puertos, dobles ni suite de conformidad.
- **Compatibilidad con PR #137 (`apps/api/src/module-graph.spec.ts`):** verificada en verde; `messaging` aún no declara `messaging.module.ts` en MSG-02 (quien cree `MessagingModule` en MSG-03/04 deberá registrarlo en `allowedImports`).
- **Nota sobre encabezados de ADR:** `ADR-0002` y `ADR-0003` se mergearon literalmente desde `36a73a3` y conservan su línea `- **Status:** Proposed`; MSG-02 no modifica esos archivos ajenos a su alcance.

### Acceso documental obligatorio de solo lectura para subagentes

Todo subagente delegado (explorador, implementador, reviewer, fix-agent) debe poder consultar bajo demanda la propuesta de MSG-01 sin copiar archivos a `feat/111-messaging-port`, usando objetos Git locales (actualizados mediante `git fetch origin` si fuera necesario):

```powershell
git show 36a73a3:docs/design-docs/decisions/ADR-0002-whatsapp-provider-strategy.md
git show 36a73a3:docs/design-docs/decisions/ADR-0003-whatsapp-connections-and-handoff.md
git show 36a73a3:docs/design-docs/integration-contracts.md
git show 36a73a3:docs/design-docs/api-contracts.md
git show 36a73a3:docs/design-docs/modules.md
git show 36a73a3:docs/design-docs/tenancy.md
git show 36a73a3:docs/product-specs/uc-03/business-rules.md
git show 36a73a3:docs/product-specs/uc-03/invariants.md
git show 36a73a3:docs/exec-plans/completed/msg-01-whatsapp-and-channel-adrs.md
```

También son equivalentes las lecturas con `origin/docs/110-messaging-adrs:<ruta>` mientras apunte a `36a73a3`. Si aparecen nuevos commits en PR #135, debe reevaluarse su impacto y actualizar el SHA registrado aquí.

### Referencias en la base vigente (`origin/develop`)

- [AGENTS.md](../../../AGENTS.md), [CONTRIBUTING.md](../../../CONTRIBUTING.md), [ARCHITECTURE.md](../../../ARCHITECTURE.md), [PLANS.md](../../PLANS.md)
- [Backend module reference](../../references/backend-module-reference.md) y [Roadmap §§4–7](../../references/roadmap.md)
- Contratos y patrones existentes en `apps/api`:
  - `apps/api/src/platform/context/tenant-context.ts` (patrón de brand `unique symbol` + constructor validado)
  - `apps/api/src/platform/transactions/transaction-runner.ts`
  - `apps/api/src/modules/catalog/application/ports/service-catalog-repository.ts` (ubicación de puerto saliente y token `Symbol`)
  - `apps/api/test/doubles/tenant-context.double.ts`, `apps/api/test/doubles/transaction-runner.double.ts`, `apps/api/test/doubles/lane-independence.spec.ts`
  - `apps/api/tsconfig.build.json` y `apps/api/vitest.config.ts`

## Alcance

### Incluido

- Contratos internos neutrales en `apps/api/src/modules/messaging/application/ports/`:
  - `messaging-transport.port.ts` (`MessagingTransportPort`, tipos de autenticación de webhook, normalización, identidad externa con ámbito explícito y teléfono verificado opcional, dirección/autoría/evidencia, multimedia requerida `image`/`pdf`, envío con correlación, recuperación de estado con evidencia explícita de fallo, errores de integración, capacidades declaradas y token `MESSAGING_TRANSPORT_PORT`).
  - `messaging-session-lifecycle.port.ts` (`MessagingSessionLifecyclePort`, operaciones de instancia/conexión/QR, estados observables y token `MESSAGING_SESSION_LIFECYCLE_PORT`).
  - `index.ts` (barrel del directorio de puertos internos).
- Doble determinista en `apps/api/test/doubles/messaging-transport.double.ts` (con soporte opcional configurable de `MessagingSessionLifecyclePort` para probar proveedores con y sin gestión QR) y pruebas unitarias en `apps/api/test/doubles/messaging-transport.double.spec.ts`.
- Fixtures sintéticos separados en `apps/api/test/conformance/messaging-transport.fixtures.ts` (capas diferenciadas de autenticación, normalización e identidad/atribución).
- Suite de conformidad reutilizable en `apps/api/test/conformance/messaging-transport.conformance.ts`, ejecución contra el doble y pruebas de fronteras de imports/exports en `apps/api/test/conformance/messaging-transport.conformance.spec.ts`.
- Documentación de consumo en `docs/references/messaging-port-reference.md`.

### Excluido explícitamente

- Adaptador real WAHA/GOWS (`MSG-03`), calificación en vivo de GOWS y detección nativa humana real.
- Endpoints HTTP, controladores NestJS, `MessagingModule`, HMAC criptográfico real y validación TLS/red privada.
- Persistencia de conexiones, lógica real de QR (`MSG-04`), conversaciones, mensajes o migraciones.
- Colas de trabajos / `pg-boss` (`JOB-01`), procesamiento durable, deduplicación durable, correlación durable de salientes, ordenamiento por conversación (`MSG-05/07`).
- Handoff operativo, política de ambigüedad activa, supresión efectiva de respuestas.
- Runtime LangGraph (`AGT-01/02`), avisos internos de CRM (`NOT-01`), Meta Cloud API (`MSG-08`), YCloud (`MSG-10`), Coexistence, plantillas o ventanas de 24h.
- Nuevas dependencias npm, infraestructura, contenedores, cuentas reales, cambios en `@agendoxa/shared`, o cambios en archivos de PR #135 o del carril de Identidad (`#82`).

### Dependencias y compuertas pendientes

- **Reconciliación post-voto de MSG-01 (`#110` / PR `#135`):** antes de integrar `feat/111-messaging-port` a `develop` o cerrar `#111`, todo contrato dependiente de MSG-01 debe contrastarse contra la versión ratificada de `ADR-0002`, `ADR-0003` y `CON-03`.
- **Calificación en vivo (`INT-Q-05` / `MSG-03`):** la conformidad contra el doble no certifica WAHA/GOWS, HMAC real, resolución `@lid`, detección humana nativa (requisito de piloto comercial), skew de relojes ni mapeo real de acks `FAILED`.

## Decisiones aprobadas (D1–D5)

| ID | Decisión aprobada | Reglas y garantías vinculantes |
|---|---|---|
| **D1** | **Alternativa A — Segregación de interfaces** | Separar `MessagingTransportPort` (núcleo obligatorio: `verifyWebhookIngress`, `normalizeEvent`, `sendText`, `readMessageMedia`, `recoverStatus` + `capabilities`) de `MessagingSessionLifecyclePort` (opcional: `ensureInstance`, `readConnection`, `readQr`, presente solo cuando `capabilities.sessionLifecycle === 'qr_managed'`). No crear módulos, servicios ni infraestructura adicional; no obligar a futuros adaptadores YCloud/Meta a implementar operaciones QR ficticias. |
| **D2** | **Alternativa A — Normalización pura y síncrona** | `normalizeEvent()` es pura, síncrona y determinista, sin BD ni I/O. No incluir `knownOutboundProviderMessageIds` sin una necesidad técnica concreta (no se incluye). Preservar de forma diferenciada dirección (`INBOUND`/`OUTBOUND`), autoría observable (`CUSTOMER`/`AI`/`HUMAN`/`AMBIGUOUS`/`UNRESOLVED`), origen técnico (`providerTechnicalOrigin`) y evidencia observable (`authorshipEvidence`), sin clasificar automáticamente un mensaje saliente por API como `AI` ni un saliente genérico como `HUMAN`, y sin confundir ecos propios con intervención humana nativa. Correlación durable y handoff quedan en `MSG-05/07`. |
| **D3** | **Alternativa A — Evidencia explícita de fallos** | `SendOutcome` distingue estrictamente `accepted` (no implica entrega), `rejected` (evidencia de no aceptación) y `unknown` (incertidumbre con `correlationRef`, sin reenvío implícito). `DeliveryUpdate` y `RecoverStatusResult` usan uniones discriminadas donde `state: 'FAILED'` exige `failureEvidence: 'definitive' | 'uncertain'`. Timeout, desconexión o respuesta inclasificable no se tratan como rechazo definitivo. La supresión de respuestas y `NOT-01` quedan fuera del transporte. |
| **D4** | **Alternativa A — Autenticación dentro del puerto** | Incluir `verifyWebhookIngress()` en `MessagingTransportPort`, separado de `normalizeEvent()`. Opera sobre `rawBody: Uint8Array`, `headers` y una referencia confiable de credenciales (`credentialRef`) más la asignación confiable de conexión (`assignment`), validando `maxBodyBytes` antes de autenticar/parsear, sin copias innecesarias de `rawBody`, parseando JSON una sola vez y emitiendo `AuthenticatedWebhookIngress` (con marca `unique symbol`) para dificultar por tipos el salto de la frontera. Nunca confiar en `tenantId`, `phone`, `apiKey` u otros campos del body. En MSG-02 la autenticación es simulada y no prueba HMAC criptográfico real (delegado a MSG-03). |
| **D5** | **Alternativa A — Rama independiente desde `origin/develop`** | Trabajar exclusivamente en `feat/111-messaging-port` nacida de `origin/develop` (`875e516`), sin apilar ni copiar los archivos de PR #135. Consultar MSG-01 (`36a73a3`) en modo solo lectura vía `git show` y reconciliar antes de integrar o cerrar `#111`. |

### Decisiones pendientes (fuera del cierre local de MSG-02)

- Ratificación formal (voto de nivel 3) de `ADR-0002` y `ADR-0003` en `#110` / PR `#135`.
- Calificación técnica en vivo de WAHA/GOWS y política de ambigüedad/detección nativa en `MSG-03` (`INT-Q-05`).
- Diseño de admisión/despacho, correlación durable de salientes y batching en `MSG-05/07` (`INT-Q-03`).

## Plan de ejecución

1. **Incremento 1 — Verificación de refs, rama local y ExecPlan:** verificar `origin/develop` (`875e516`), `origin/docs/110-messaging-adrs` (`36a73a3`) y worktrees; crear `feat/111-messaging-port`; registrar este ExecPlan.
2. **Incremento 2 — Contratos internos neutrales:** implementar `messaging-transport.port.ts`, `messaging-session-lifecycle.port.ts` e `index.ts` en `apps/api/src/modules/messaging/application/ports/` en TypeScript estricto puro.
3. **Incremento 3 — Doble determinista y pruebas unitarias:** implementar `apps/api/test/doubles/messaging-transport.double.ts` y `apps/api/test/doubles/messaging-transport.double.spec.ts`.
4. **Incremento 4 — Fixtures separados y suite de conformidad reutilizable:** implementar `apps/api/test/conformance/messaging-transport.fixtures.ts`, `messaging-transport.conformance.ts` y `messaging-transport.conformance.spec.ts` (incluyendo pruebas de fronteras de imports/exports).
5. **Incremento 5 — Documentación de consumo y límites:** crear `docs/references/messaging-port-reference.md` para `MSG-03`, `MSG-04/05/07`, `MSG-10` y `MSG-08`, separando garantías del doble vs calificación en vivo.
6. **Incremento 6 — Validación focalizada, revisión independiente, correcciones y commits locales:** ejecutar lint, typecheck, tests, build, verificación de exclusión de `dist/`, format check y `git diff --check`; lanzar revisión independiente con acceso a MSG-01 (`36a73a3`); corregir hallazgos; actualizar este ExecPlan y crear commits locales atómicos con `Refs #111`.

## Progreso

- [x] Incremento 1 — Verificación de refs (`origin/develop` = `875e516`, `origin/docs/110-messaging-adrs` = `36a73a3`), creación de `feat/111-messaging-port` y registro del ExecPlan.
- [x] Incremento 2 — Contratos internos neutrales en `apps/api/src/modules/messaging/application/ports/`.
- [x] Incremento 3 — Doble determinista y pruebas unitarias en `apps/api/test/doubles/`.
- [x] Incremento 4 — Fixtures separados, suite de conformidad reutilizable (perfiles `qr_managed` y `provider_managed`) y pruebas de fronteras en `apps/api/test/conformance/`.
- [x] Incremento 5 — Documentación de consumo en `docs/references/messaging-port-reference.md`.
- [x] Incremento 6 — Validaciones focalizadas en verde, revisión independiente (`PASS` tras corregir los 5 hallazgos iniciales y la nota de `MSG-08`), actualización del ExecPlan y commits locales atómicos.
- [x] Reconciliación con `origin/develop` (`6d377cd`, incluyendo MSG-01 mergeado en `699cea8`), revalidación focalizada (incluyendo `src/module-graph.spec.ts`) y archivo de este ExecPlan en `docs/exec-plans/completed/`.
- [ ] Revisión del PR, merge a `develop` y cierre de `#111` (tracked en GitHub Issue/PR; no ejecutados en esta entrega).

## Validación

Validación focalizada ejecutada en `@agendoxa/api` tras la reconciliación con `origin/develop` (`6d377cd`):

| Comando | Resultado observado |
|---|---|
| `pnpm --filter @agendoxa/api lint` | Exit 0 (`oxlint --type-aware --deny-warnings src/ test/`: 0 warnings, 0 errors en 50 archivos) |
| `pnpm --filter @agendoxa/api typecheck` | Exit 0 (`tsc --noEmit`: sin errores) |
| `pnpm --filter @agendoxa/api test src/module-graph.spec.ts test/doubles/messaging-transport.double.spec.ts test/conformance/messaging-transport.conformance.spec.ts` | Exit 0 (3 archivos descubiertos y ejecutados, **65 tests en verde**: 8 en `module-graph.spec.ts`, 9 en `double.spec.ts` y 48 en `conformance.spec.ts`) |
| `pnpm --filter @agendoxa/api build` + inspección de `apps/api/dist/` | Exit 0 (`nest build`; de `messaging` solo `dist/modules/messaging/application/ports/*`; **0** archivos de `double`/`conformance`/`fixture`/`spec` en `dist/`) |
| `pnpm format:check` | Exit 0 (`prettier --check .`: todos los archivos verificados con formato válido) |
| `git diff --check origin/develop..HEAD` | Exit 0 (sin errores de espacios ni fin de línea) |

### No ejecutado (fuera de alcance de MSG-02)

- Pruebas contra WAHA/GOWS en vivo, HMAC criptográfico real, resolución `@lid`, detección humana nativa real, skew de relojes, acks reales `FAILED`, PostgreSQL/Docker o cuentas WhatsApp reales (compuertas en vivo de `MSG-03` / `INT-Q-05`).
- Suites completas de monorepo, E2E HTTP o integración de base de datos (no corresponde a un PR a `develop` según `AGENTS.md`).

### Revisión independiente

- Primera pasada: `FAIL` por 3 hallazgos mayores (reusabilidad de capacidades opcionales y strings `detail` acoplados en la suite de conformidad; 8 bloques `if` no acotados que podían pasar en silencio con `event.kind` incorrecto; ausencia de aislamiento de media entre conexiones/tenants y casos borde en la suite común) y 2 menores (scoping parcial por `tenantId`/`connectionId` y validación de `maxBodyBytes`/`direction` en dobles; validación de `retired.connectionId`, `failureCode?: never` en variantes no fallidas y regex de imports de efecto lateral).
- Segunda pasada (tras aplicar todas las correcciones y añadir la nota de webhooks agrupados para `MSG-08`): **`PASS`** sin hallazgos materiales pendientes.
- Reconciliación con `origin/develop` (`6d377cd` / PR #135 merge `699cea8`): sin cambios materiales de código/contratos respecto a `36a73a3`, por lo que no se repitió la revisión independiente completa conforme a autorización explícita.

## Resultado final de implementación

Implementación y reconciliación de MSG-02 (`#111`) completadas en `feat/111-messaging-port` sobre `origin/develop` (`6d377cd`):

- **Entregado:** contratos internos neutrales (`MessagingTransportPort` + `MessagingSessionLifecyclePort` segregados con tokens `Symbol`), dobles deterministas con registro observable y aislamiento por `(tenantId, connectionId, providerInstanceKey)`, fixtures sintéticos en tres capas (autenticación, identidad/atribución, normalización/transporte), suite de conformidad reutilizable validada contra perfiles `qr_managed` y `provider_managed`, pruebas de fronteras arquitectónicas, guía de consumo (`docs/references/messaging-port-reference.md`) y archivo de este ExecPlan en `docs/exec-plans/completed/msg-02-messaging-port-and-doubles.md`.
- **Pendiente post-PR:** revisión del PR en GitHub, merge a `develop` y cierre formal de `#111` (no autorizados en esta entrega).
