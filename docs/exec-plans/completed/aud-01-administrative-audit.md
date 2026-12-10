# AUD-01 · Auditoría administrativa (#87)

## Objetivo y contexto

Construir el puerto append-only y persistencia del `AuditEvent` conceptual del [ERD](../../design-docs/erd.md#auditevent), que no tiene tabla física en el baseline. Registrar acciones administrativas y resolver [TEN-Q2](../../design-docs/tenancy.md#10-open-questions). El incidente de login es otro registro (BR-IAM-12); no crear pantallas ni endpoints de consulta.

Este plan cierra el **tercer PR (PR3)** de AUD-01 en la rama `feat/87-administrative-audit`: migración y esquema `0012`, infraestructura `platform/audit`, composición explícita del `LoginIncidentSink` y el primer consumidor real de dueño (Catalog: cambio de precio de lista en `PATCH`). **No cierra el issue [#87](https://github.com/nanonoir/Agendoxa/issues/87)**; las acciones de IAM-01 y el resto de dueños de BR-AUD-01 pendientes del siguiente cuadro, consulta HTTP de auditoría y activación por defecto en `AppModule` quedan fuera de este corte.

## Ejecución y aceptación

1. Concretar representación de operador y acciones globales (D2). Mantener tenant obligatorio en eventos operativos y, para miembros, FK compuesta del mismo tenant y conservación histórica. Para acciones de personal en un tenant, apuntar a su membresía, no a un usuario global. Emisor y target se obtienen del comando autorizado, no de un payload arbitrario. Guardar acción, tipo de actor, ID opaco, tenant cuando aplique, tipo/ID de objeto y fecha, con campos adicionales solo si son finitos y justificados. No copiar cuerpos, `credential_ref`, emails, tokens, cookies o texto libre con datos innecesarios. Registrar TEN-Q2 en DOM-02 y reconciliar el ERD sin cambiar la política de retención de datos.
2. Adapter escribe con la misma transacción del comando. Las operaciones tenant reciben `TransactionScope`; para operador incorporar una frontera interna de unidad de trabajo explícita, reutilizando el executor de IAM-03 sin commits independientes ni reflexión sobre el pool. Probar fallos a ambos lados del append y aislamiento, incluidos targets y membresías de otro tenant.
3. Conectar `LoginIncidentSink` en la composición explícita con persistencia separada, clave única por episodio, referencia interna al usuario y metadatos mínimos, una escritura asíncrona acotada sin alterar respuestas ni pausas y diagnósticos saneados. Probar deduplicación, fallo de almacén y resultado público equivalente para cuenta conocida/desconocida. La proyección interna exige Admin y ambas membresías activas al leer; la pantalla y su exposición HTTP quedan fuera.
4. IAM-01 conecta altas, roles/membresías y comandos de operador. Inventariar hooks de precio, restricciones, takeover/devolución, IA global y DAT-01 en sus dueños; solo contar acciones integradas y probadas con el dueño real. Aplicar la misma transacción también a rollback y reintento.

## Progreso, validación y resultado

**D2A** aprobado: actor `OPERATOR` explícito para acciones de tenant y registro de instancia separado para acciones globales; [TEN-Q2 canónica](../../design-docs/tenancy.md#10-open-questions).

`feat/87-administrative-audit` parte de `ba8dd08`.

**Implementer (infra y composición):** entregó `0009_administrative-audit`, adaptadores de auditoría e incidentes de login y composición explícita; reportó lint, tipos, formato focalizado, `db:check` y builds de `shared`/`database`/API correctos. No se expusieron consultas HTTP ni se cambió `AppModule`.

**Primera revisión independiente:** PostgreSQL `18.7`, builds y upgrade poblado `0008` → `0009` correctos. Detectó dos correcciones antes de aceptar el incremento: 2 pruebas aún contaban 19 tablas en vez de 22, y el JSON genérico de detalle dejaba una vía para conservar datos sensibles de forma inmutable.

**Fix:** se eliminó el detalle genérico del contrato y de la migración local; tablas `audit_events` e `instance_audit_events` solo admiten campos estructurados (sin columna `details` flexible).

**Catalog (primer dueño real):** `PATCH` de servicio admin escribe un evento de auditoría **solo** cuando cambia el precio de lista, dentro de la misma transacción del comando, con membresía actuante real en el flujo probado (la autorización de esa prueba específica puede usar un doble donde el corte lo documenta). No cubre el precio acordado de una reserva.

**Revisión independiente final (PR3):** **PASS** tras el arreglo de conteo de tablas y la eliminación del detalle genérico. Entorno Node `24.23.0`, PostgreSQL `18.7` aislado — **17** pruebas unitarias focalizadas, **25** de integración API en PostgreSQL, **92** en `packages/database`; upgrade poblado `0008` → `0009`; builds de `shared`/`database`/API y `db:check` correctos (validaciones de build anteriores ya habían pasado). Sonda de caso de autoridad real en Catalog: Admin activo permite el cambio auditado; staff denegado; servicio de otro tenant inalcanzable y sin filas de auditoría; fallo inducido del insert de auditoría provoca rollback y el precio de lista permanece sin cambio.

No se actualizó GitHub, no se cerró el issue #87 ni se autorizó publicación con este cierre de plan. Los enlaces entrantes de coordinación los actualiza el orquestador.

### Matriz de acciones #87 (corte PR3 y carryover)

| Acción de #87 | Dueño | Estado en PR3 |
|---|---|---|
| Alta, cambios de membresía y acciones del operador | IAM-01 #30 | **Pendiente** — puerto disponible; adopción en los incrementos IAM-01 PR4–PR6. El seam opcional de reset/desactivación **no** cuenta como acción ya auditada. |
| Precio de lista del servicio | Catalog #88 | **Integrado** — composición privada Catalog admin; probado con transacción y conexiones reales. |
| Precio acordado de reserva | RES / dueño de reserva | **Pendiente** — fuera del alcance de Catalog listado. |
| Aplicar o quitar restricciones | CLI-01 #96 | **Pendiente** — falta el escritor del dueño y su prueba conjunta. |
| Toma/devolución y cambio de IA global | Mensajería | **Pendiente** — falta el escritor del dueño y su prueba conjunta. |
| Eliminación de datos | DAT-01 #131 | **Pendiente** — falta el procedimiento ejecutable del dueño y su prueba conjunta. |

## Implementation Outcome

### Implemented

- Esquema y migración `0012_administrative-audit` (generada como `0009` y regenerada, con el mismo SQL, tras integrar `develop`; la evidencia fechada de este plan la nombra `0009`): `audit_events` (tenant), `instance_audit_events` (operador global), enums de actor/canal, triggers append-only y restricciones sin payload libre.
- Módulo `platform/audit` (`AuditTrail`, escritura en `TransactionScope`, pruebas de contrato).
- Frontera de operador reutilizando el executor transaccional de IAM-03 sin commits independientes.
- `LoginIncidentSink` cableado en composición explícita de Identity: persistencia separada, deduplicación por episodio, escritura acotada fuera de la ruta de respuesta; sin endpoint HTTP de consulta ni vista frontend en este PR.
- Primer consumidor de dueño: Catalog admin — evento al cambiar precio de lista en `PATCH`, mismo commit que la mutación.
- Suites de integración PostgreSQL para append, aislamiento entre tenants, rechazo de inserts con payload flexible, operador global y composición con fallo de auditoría.

### Deviations from Design

Ninguna respecto al alcance acordado de PR3. Se eliminó respecto al borrador revisado cualquier vía de `details` JSON genérico: alineado con el corte del ERD que limita la persistencia a atribución estructurada.

### Validation

| Fase | Entorno | Evidencia |
|---|---|---|
| Implementer | Node 24 | lint, typecheck, format focalizado, build `shared`/`database`/API, `db:check`; composición explícita sin `AppModule` por defecto |
| Fix | PostgreSQL | 92 integración `packages/database` tras retirar detalle genérico |
| Revisión independiente final (PR3) | Node `24.23.0`, PG `18.7` | **PASS** — 17 unitarias focalizadas, 25 integración API PG, 92 PG database; `0008`→`0009` poblado; sonda Catalog con Admin/staff/tenant ajeno y rollback por fallo de audit |

Atomicidad: fallo tras la mutación de negocio y antes o durante el append revierte el comando completo; precio de lista sin cambio cuando el trigger de fallo de auditoría está activo.

### Follow-up

- **IAM-01 (PR4-PR6):** las altas, membresías y acciones globales de operador se conectaron y aceptaron localmente en los [cortes de IAM-01](iam-01-operator-and-memberships.md). Esto no sustituye la adopción de los demás dueños.
- Integrar auditoría en CLI-01 (restricciones), Mensajería (takeover/devolución e IA global) y DAT-01 cuando existan escritores ejecutables y pruebas conjuntas con el dueño.
- Precio acordado de reserva y demás acciones de BR-AUD-01 en sus módulos dueños.
- Consulta HTTP / proyección de incidentes de login para Admin: frontend y contrato de lectura fuera de PR3.
- Activación por composición explícita o `AppModule` solo cuando el carril lo autorice.
- Cerrar el issue **#87** cuando el alcance total del ticket (matriz completa y criterios de producto) esté entregado y aceptado; **PR3 = infraestructura y adopción Catalog de precio de lista, no cierre de #87**.
