# IAM-01 · Alta del primer Admin, membresías y operador (#30)

## Objetivo y contexto

Alta y administración del piloto conforme a G-5 y [diseño IAM-03](../../design-docs/iam-03-authentication.md): operador local acreditado, recuperación por operador, desactivación global solo por operador, sin invitaciones, sin HTTP público de instancia y sin trabajo de IAM-04/05. Consume [IAM-02](iam-02-tenant-authorization.md) y [AUD-01](aud-01-administrative-audit.md).

## Ejecución y aceptación

1. Crear negocio, rol de sistema ADMIN y primera membresía activa con su auditoría en una transacción de bootstrap; no intentar adquirir el guard de un tenant que aún no existe. No enlazar o resetear implícitamente una cuenta preexistente por coincidencia de email. Aplicar una política de canonicalización compartida (D3); revisar seed, unicidad y datos representativos sin exponer PII o hashes. Reusar bcrypt acotado y el límite de 72 bytes, escribir el formato admitido en `credential_ref`; no convertir valores desconocidos ni truncar la contraseña.
2. Implementar comandos de membresía: atribución histórica intacta, recursos del mismo tenant, permisos reales y check dentro del guard. Bloquear primero tenant(es) en orden estable, luego usuarios en orden estable, después filas de membresía/rol o sesión según el comando. Contar como Admin elegible solo membresía activa, rol de sistema ADMIN y usuario activo; `0004` no sustituye este último filtro. Mantener los triggers existentes; clasificar conflictos/rollback y volver a evaluar la operación completa si corresponde reintentar.
3. Adaptar reset y desactivación reusando sus operaciones; para revocación total sin cambio de contraseña reutilizar el predicado de sesiones vivas y la primitiva interna de revocación, sin reutilizar `revoke-others` ni falsear un reset. Extender la frontera transaccional solo lo necesario para que el audit append sea atómico. Documentar en DOM-02 la TEN-Q1 ya decidida por G-5. Desactivación global conserva lectura de tenants, locks ordenados y revalidación del conjunto tras bloquear usuario; sesión global nunca toma lock de tenant después del usuario. Revisar el caso de reset/revocación para no introducir ese orden inverso mediante FKs de auditoría.
4. Comando local interactivo con identidad nominada verificable, allowlist/configuración de instancia, confirmaciones y captura oculta que falla cerrada sin TTY. No aceptar principal o contraseña por argumentos, ni guardarlos en historial o logs. Adaptador delgado sobre los mismos casos de uso; sin un servicio persistente nuevo.

## Progreso, validación y resultado

Plan pendiente. Cortes estimados: bootstrap/altas; membresía protegida; composición de operador y credenciales/global. Cada corte incluye sus pruebas y auditoría cuando escribe. Verificar rollback del alta, dos últimos Admin con conexiones independientes, carreras de desactivación con afiliaciones y login/reset/revocar, operación sobre dos negocios y preservación del historial. Usar [matriz común](identity-lane-coordination.md#validación). La prueba operativa local y el despliegue con identidad nominada son evidencias distintas.
