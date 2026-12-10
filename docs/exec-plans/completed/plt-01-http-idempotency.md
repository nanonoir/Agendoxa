# PLT-01 · Idempotency-Key en comandos HTTP (#85)

## Objetivo y contexto

Aplicar [API-DM-10](../../design-docs/api-contracts.md#api-dm-10-state-changing-posts-require-an-idempotency-key) en `platform/http` con autoridad real de [IAM-02](iam-02-tenant-authorization.md), sin reemplazar la autoridad, los errores ni el protocolo del dueño del comando.

Este plan cierra el **segundo PR (PR2)** de PLT-01 en la rama `feat/85-http-idempotency`: almacén de plataforma en PostgreSQL, infraestructura HTTP reutilizable y dos POST de Catalog admin adoptados en composición explícita. No cierra el issue [#85](https://github.com/nanonoir/Agendoxa/issues/85); la adopción en otros consumidores con respuesta post-commit y la activación por defecto en `AppModule` quedan fuera de este corte.

## Ejecución y aceptación

1. Persistir scope `(tenant, user, operation, key)`, huella determinista de la entrada vinculada a ruta/target y 24 h de retención. Validar clave única y sintaxis/longitud. No persistir cuerpos crudos; separar una lista permitida de resultados reproducibles de cabeceras y campos no reproducibles. Nunca almacenar ni servir contraseñas, cookies, tokens, `Set-Cookie` o `Authorization`. Autorizar cada intento antes de replay y no revelar claves fuera de su scope.
2. Recomendación para el primer consumidor: rutas POST de Catalog de la composición opt-in, solo para comandos que produzcan el resultado definitivo dentro de la misma unidad de trabajo; no exponer otros POST con mera validación del header. Persistir resultado y efecto en el mismo commit, con envoltura transaccional explícita y sin envolver un caso que ya hace commit en una transacción independiente. Arbitrar la clave sin espera (candidato: lock transaccional de plataforma por clave, antes del guard, sin adquirir filas de negocio ni reservar conexiones adicionales; coordinar la composición con el dueño del runner). Conservar tenant-first entre bloqueos de negocio. Si la huella aún no es visible, reportar en curso; una vez completada, comparar antes de hacer replay. Persistir 4xx definitivos una vez admitida la clave, deshaciendo efectos parciales mediante savepoint o frontera equivalente; no persistir 5xx ni `resource_busy`. Probar diferentes cuerpos, clave ocupada, ausencia/repetición del header, expiración, respuesta perdida y caída entre pasos.
3. Documentar el contrato de adopción en la guía backend y registrar la resolución de API-Q-06 que corresponda (D4). No migrar silenciosamente rutas de respuesta compuesta después del commit ni duplicar recuperación de AGT-02. `POST /session` y `POST /session/revoke-others` quedan excluidos; no aplicar la infraestructura a GET, PUT, PATCH o DELETE.

## Progreso, validación y resultado

**D4A** aprobado: [almacenamiento común en PostgreSQL y replay atómico de resultados formados antes del commit](../../design-docs/api-contracts.md#api-dm-10-state-changing-posts-require-an-idempotency-key), primero Catalog. Migración `0011_http-idempotency` (generada como `0008` y regenerada, con el mismo SQL, tras integrar `develop`; la evidencia fechada de este plan la nombra `0008`), módulo `platform/http/idempotency`, extensión del runner transaccional y primer consumidor en Catalog (`POST /tenants/{tenantId}/services` y `/resources`).

`feat/85-http-idempotency` parte de `83784fc`.

**Implementer:** Node 24 — 237 pruebas unitarias API, 12 E2E, 41 integración PostgreSQL API, 92 integración `packages/database`; `pnpm format:check`, lint, typecheck, build de `shared`/`database`/API y `pnpm db:check` correctos. Composición explícita contra PostgreSQL real (sin registrar idempotencia ni Catalog privado en `AppModule` por defecto). Dos POST de Catalog cableados con `httpIdempotencyProvider` junto al servicio admin.

**Revisión independiente (PR2):** **PASS**. PostgreSQL 18, Node 24 — 60 unitarias enfocadas, 11 en `http-idempotency.integration-spec.ts`, 17 de composición, 10 del runner transaccional en PostgreSQL, 92 en base de datos; upgrades `0007` → `0008` en base fresca y poblada; build de `shared`/`database`/API, lint API y `db:check` correctos. Composición demostrada con dos conexiones HTTP reales sobre los dos POST de Catalog. Deshacer efectos parciales: prueba con comando sintético en la suite de idempotencia; los flujos reales de Catalog verifican efectos no duplicados y replay de `201`/`4xx` permitidos sin secretos en almacén. Retry tras rollback transaccional acordado.

No se actualizó GitHub, no se cerró el issue #85 ni se autorizó publicación con este cierre de plan. Los enlaces entrantes de coordinación los actualiza el orquestador.

## Implementation Outcome

### Implemented

- Tabla de plataforma `http_idempotency_records` (migración `0011_http-idempotency`) con scope `(tenant, user, operation, key)`, huella, retención 24 h y resultado en lista permitida; sin persistir cuerpos ni credenciales.
- Infraestructura `platform/http/idempotency` (`HttpIdempotency.execute`, locks `pg_try_advisory_xact_lock`, admit hook en `runInTenant`, savepoint para `4xx` definitivos, sin persistir `5xx` ni `resource_busy`).
- Contrato de adopción documentado en [guía backend](../../references/backend-module-reference.md#7-http-conventions) (POST idempotentes).
- Primer consumidor: Catalog admin — creación de servicio y recurso con resultado y efecto en el mismo commit.
- Composición de integración explícita (PostgreSQL real, IAM-02 + PLT-01); `AppModule` sin activación por defecto de estos POST.

### Deviations from Design

Ninguna respecto al alcance acordado de PR2. La decisión **D4A** / **API-Q-06** queda reflejada en diseño: almacén común en PostgreSQL y replay atómico solo donde la respuesta se forma antes del commit. Rutas con `responseComposition` post-commit y otros dueños siguen sin adopción de replay HTTP en este PR.

### Validation

| Fase | Entorno | Evidencia |
|---|---|---|
| Implementer | Node 24 | 237 unitarias API, 12 E2E, 41 PG API, 92 PG database; format, lint, typecheck, build, `db:check` |
| Revisión independiente (PR2) | PG 18, Node 24 | **PASS** — 60 unitarias; 11 idempotency PG + 17 composición + 10 runner PG; 92 PG database; `0007`→`0008` fresca y poblada; build shared/database/API, lint API, `db:check` |

Rollback / no duplicación: suite dedicada con comando sintético para savepoint y rollback; Catalog real para replay y ausencia de efectos duplicados.

### Follow-up

- Adoptar PLT-01 en otros consumidores solo donde el comando entrega la respuesta definitiva en la misma transacción; dueños con lectura compuesta después del commit deben coordinar recuperación sin promesa de replay HTTP ([API-Q-06](../../design-docs/api-contracts.md#13-decisions-and-open-questions)).
- Registrar consumidores adicionales en composición explícita o en `AppModule` cuando el carril lo autorice; no contar POST con solo validación de header como migrados.
- Retención física: ver [TD-09](../tech-debt-tracker.md) (sustitución perezosa al reutilizar clave expirada; filas de claves nunca reutilizadas permanecen hasta limpieza acotada coordinada; sin job genérico en este PR).
- Cerrar el issue #85 cuando el alcance total del ticket esté entregado y aceptado; este plan no equivale a cierre de issue.