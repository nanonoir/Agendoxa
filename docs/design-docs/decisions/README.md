# Architecture Decision Records (ADR)

> Convenciones aceptadas con DOC-03 ([Issue #20](https://github.com/nanonoir/Agendoxa/issues/20)). Los niveles, la coordinación, la regla de acuerdo y la constancia de aceptación están en la [gobernanza](../governance.md).

Un ADR registra una decisión arquitectónica significativa, su fundamento y sus consecuencias. No es un plan de implementación, una especificación de producto ni un resumen de PR.

## Cuándo crear un ADR

- **Decisiones globales** (nivel 3), salvo correcciones urgentes, cuyo ADR se registra después según la gobernanza.
- **Decisiones transversales** de nivel 2 que fijan un precedente para varios módulos o documentos, como la estrategia de evolución de contratos o un protocolo entre dueños.
- **Modificaciones significativas** de una decisión ya aceptada, sea un ADR o un registro `*-DM-*`.

No hace falta un ADR para cambios internos, correcciones locales, cambios compatibles rutinarios ni decisiones propias de un único documento de diseño. Estas últimas siguen como registros `MOD-DM-*`, `API-DM-*` o `INT-DM-*` en su documento. Los registros existentes no se trasladan ni se duplican: se enlazan respetando su estado. No se crean ADRs retroactivos sin evidencia ni se convierten propuestas antiguas en decisiones aceptadas.

## Formato y ubicación

- Copiar [template.md](template.md) en esta carpeta con el nombre `ADR-NNNN-short-title.md`: número consecutivo de cuatro dígitos y slug en inglés (por ejemplo, `ADR-0001-contract-versioning.md`, que es solo un ejemplo).
- Redactar los ADRs en inglés.
- Contexto, problema, decisión, alternativas y consecuencias son obligatorios; validación, transición y relaciones se completan cuando corresponda. Idealmente, una o dos páginas y una sola decisión por ADR.
- Si dos ramas toman el mismo número, se renumera la que se integra después. Los números integrados no se reutilizan.

## Estados

| Estado | Significado |
| --- | --- |
| `Proposed` | En discusión. Puede integrarse, pero no es un acuerdo vigente ni autoriza a implementar la decisión |
| `Accepted` | Obtuvo el acuerdo que exige su nivel. Puede estar pendiente de implementación |
| `Rejected` | Se decidió no adoptarla; registrar el motivo |
| `Superseded` | Un ADR `Accepted` posterior la reemplaza total o parcialmente; enlazar el sucesor e indicar qué sigue vigente |
| `Obsolete` | Dejó de aplicar sin sucesor (por ejemplo, se retiró el componente); registrar el motivo |

Propuesta, aceptación e implementación son hechos distintos. La implementación se sigue en el Issue/PR y se refleja en [ARCHITECTURE.md](../../../ARCHITECTURE.md), no con un estado del ADR.

## Ciclo de vida

1. El autor crea el ADR como `Proposed`, preferentemente temprano, en un draft PR o junto con el cambio.
2. El equipo lo revisa según la [gobernanza](../governance.md): coordinación con los afectados en nivel 2, regla de votos en nivel 3.
3. Obtenido el acuerdo, el estado pasa a `Accepted` y se completa el campo *Agreement* con los participantes, la fecha y el enlace a la constancia. Si el cambio es exclusivamente editorial y refleja fielmente el acuerdo, no requiere una nueva revisión.
4. Para reconsiderar una decisión aceptada ante fundamentos o evidencia nuevos, se crea otro ADR que la referencia. La anterior pasa a `Superseded` cuando el sucesor es `Accepted`, o a `Obsolete` si deja de aplicar sin reemplazo.

Una propuesta rechazada puede quedar solo en el PR o Issue cerrado; si se integra, se marca `Rejected`. El fundamento histórico no se borra ni se reescribe: solo se actualizan el estado, los enlaces y las correcciones editoriales.

## Índice

Agregar cada ADR integrado en orden numérico, con enlace, estado y sucesor si corresponde, en el mismo PR que lo agrega o cambia su estado.

| ADR | Título | Estado | Reemplazado por |
| --- | --- | --- | --- |
| [ADR-0001](./ADR-0001-crm-session-security.md) | CRM session security policy | Proposed | — |
| [ADR-0002](./ADR-0002-whatsapp-provider-strategy.md) | Use WAHA behind a provider-neutral messaging boundary | Accepted | — |
| [ADR-0003](./ADR-0003-whatsapp-connections-and-handoff.md) | Isolate WhatsApp connections and separate handoff from business execution | Accepted | — |
| [ADR-0004](./ADR-0004-drizzle-orm-in-api-adapters.md) | Import Drizzle operators from `drizzle-orm` in API adapters | Proposed | — |
| [ADR-0005](./ADR-0005-adopt-pg-boss-for-durable-jobs.md) | Adopt pg-boss for durable jobs | Accepted | - |
| [ADR-0006](./ADR-0006-cloudflare-tunnel-edge.md) | Serve Agendoxa through a dedicated Cloudflare Tunnel with same-origin routing | Proposed | - |
| [ADR-0007](./ADR-0007-waha-reply-pacing-and-restriction.md) | Isolate reply pacing and restriction detection behind a provider-neutral boundary | Accepted | - |
