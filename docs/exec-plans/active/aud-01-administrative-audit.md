# AUD-01 · Auditoría administrativa (#87)

## Objetivo y contexto

Construir el puerto append-only y persistencia del `AuditEvent` conceptual del [ERD](../../design-docs/erd.md#auditevent), que no tiene tabla física en el baseline. Registrar acciones administrativas y resolver [TEN-Q2](../../design-docs/tenancy.md#10-open-questions). El incidente de login es otro registro (BR-IAM-12); no crear pantallas ni endpoints de consulta.

## Ejecución y aceptación

1. Concretar representación de operador y acciones globales (D2). Mantener tenant obligatorio en eventos operativos y, para miembros, FK compuesta del mismo tenant y conservación histórica. Para acciones de personal en un tenant, apuntar a su membresía, no a un usuario global. Emisor y target se obtienen del comando autorizado, no de un payload arbitrario. Guardar acción, tipo de actor, ID opaco, tenant cuando aplique, tipo/ID de objeto y fecha, con campos adicionales solo si son finitos y justificados. No copiar cuerpos, `credential_ref`, emails, tokens, cookies o texto libre con datos innecesarios. Registrar TEN-Q2 en DOM-02 y reconciliar el ERD sin cambiar la política de retención de datos.
2. Adapter escribe con la misma transacción del comando. Las operaciones tenant reciben `TransactionScope`; para operador incorporar una frontera interna de unidad de trabajo explícita, reutilizando el executor de IAM-03 sin commits independientes ni reflexión sobre el pool. Probar fallos a ambos lados del append y aislamiento, incluidos targets y membresías de otro tenant.
3. Conectar `LoginIncidentSink` en la composición explícita con persistencia separada, clave única por episodio, referencia interna al usuario y metadatos mínimos, una escritura asíncrona acotada sin alterar respuestas ni pausas y diagnósticos saneados. Probar deduplicación, fallo de almacén y resultado público equivalente para cuenta conocida/desconocida. La proyección interna exige Admin y ambas membresías activas al leer; la pantalla y su exposición HTTP quedan fuera.
4. IAM-01 conecta altas, roles/membresías y comandos de operador. Inventariar hooks de precio, restricciones, takeover/devolución, IA global y DAT-01 en sus dueños; solo contar acciones integradas y probadas con el dueño real. Aplicar la misma transacción también a rollback y reintento.

## Progreso, validación y resultado

D2A aprobado: actor `OPERATOR` explícito para acciones de tenant y registro de instancia separado para acciones globales; [TEN-Q2 canónica](../../design-docs/tenancy.md#10-open-questions). Implementación pendiente; un PR de infraestructura y composición si cabe. Validación contra PostgreSQL con fallos inducidos, atribución, rollback y redacción; [matriz común](identity-lane-coordination.md#validación). No cerrar #87 por disponer de una tabla y un consumidor: restantes acciones reales deben quedar listadas con sus dependencias.
