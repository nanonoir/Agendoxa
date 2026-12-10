# PLT-01 · Idempotency-Key en comandos HTTP (#85)

## Objetivo y contexto

Aplicar [API-DM-10](../../design-docs/api-contracts.md#api-dm-10-state-changing-posts-require-an-idempotency-key) en `platform/http` con autoridad real de [IAM-02](../completed/iam-02-tenant-authorization.md), sin reemplazar la autoridad, los errores ni el protocolo del dueño del comando.

## Ejecución y aceptación

1. Persistir scope `(tenant, user, operation, key)`, huella determinista de la entrada vinculada a ruta/target y 24 h de retención. Validar clave única y sintaxis/longitud. No persistir cuerpos crudos; separar una lista permitida de resultados reproducibles de cabeceras y campos no reproducibles. Nunca almacenar ni servir contraseñas, cookies, tokens, `Set-Cookie` o `Authorization`. Autorizar cada intento antes de replay y no revelar claves fuera de su scope.
2. Recomendación para el primer consumidor: rutas POST de Catalog de la composición opt-in, solo para comandos que produzcan el resultado definitivo dentro de la misma unidad de trabajo; no exponer otros POST con mera validación del header. Persistir resultado y efecto en el mismo commit, con envoltura transaccional explícita y sin envolver un caso que ya hace commit en una transacción independiente. Arbitrar la clave sin espera (candidato: lock transaccional de plataforma por clave, antes del guard, sin adquirir filas de negocio ni reservar conexiones adicionales; coordinar la composición con el dueño del runner). Conservar tenant-first entre bloqueos de negocio. Si la huella aún no es visible, reportar en curso; una vez completada, comparar antes de hacer replay. Persistir 4xx definitivos una vez admitida la clave, deshaciendo efectos parciales mediante savepoint o frontera equivalente; no persistir 5xx ni `resource_busy`. Probar diferentes cuerpos, clave ocupada, ausencia/repetición del header, expiración, respuesta perdida y caída entre pasos.
3. Documentar el contrato de adopción en la guía backend y registrar la resolución de API-Q-06 que corresponda (D4). No migrar silenciosamente rutas de respuesta compuesta después del commit ni duplicar recuperación de AGT-02. `POST /session` y `POST /session/revoke-others` quedan excluidos; no aplicar la infraestructura a GET, PUT, PATCH o DELETE.

## Progreso, validación y resultado

D4A aprobado: [almacenamiento común en PostgreSQL y replay atómico de resultados formados antes del commit](../../design-docs/api-contracts.md#api-dm-10-state-changing-posts-require-an-idempotency-key), primero Catalog. Implementación pendiente. Un PR estimado (migración, infraestructura y un consumidor existente configurado explícitamente). Validar con dos conexiones y pruebas HTTP contra PostgreSQL: `201`/`204` y problemas reproducibles según la operación, `409 idempotency_key_reused`, `409 idempotency_request_in_progress`, retry luego de rollback, efectos no duplicados y ausencia de secretos. Los POST de dueños sin integración real no se cuentan como migrados.
