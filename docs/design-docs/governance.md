# DOC-03 — Gobernanza arquitectónica

> **Estado:** aceptada el 8 de diciembre de 2026 ([Issue #20](https://github.com/nanonoir/Agendoxa/issues/20)). No modifica la arquitectura, no ratifica diseños pendientes ni configura protecciones de ramas.
>
> **Acuerdo:** dos de cuatro votos favorables a la adopción general de DOC-03: [Nuria (@Nuriaa05), 30 de noviembre de 2026](https://github.com/nanonoir/Agendoxa/pull/38#pullrequestreview-6121624030) y [Nahuel (@nanonoir, autor), 8 de diciembre de 2026](https://github.com/nanonoir/Agendoxa/pull/38#issuecomment-7534089092). La constancia corresponde al texto integrado por el [PR #38](https://github.com/nanonoir/Agendoxa/pull/38), no a las votaciones puntuales de MSG-01 o JOB-01.
>
> **Ubicación:** el Issue nombra `docs/architecture/`, carpeta que el repositorio no usa. Como CON-01 y CON-02 ([API-DM-17](api-contracts.md#api-dm-17-the-openapi-file-lives-in-the-design-catalog-until-code-exists)), este documento y los [ADRs](decisions/README.md) viven en el catálogo de diseño `docs/design-docs/`.

## Propósito y alcance

Evolucionar la arquitectura de Agendoxa con autonomía y revisión proporcional al impacto. Toda decisión responde a una necesidad concreta; ninguna decisión anterior bloquea una mejora si sus fundamentos ya no se sostienen.

Este documento es la fuente canónica de los niveles de decisión, la coordinación de cambios compartidos, los criterios para revisarlos, la resolución de desacuerdos y el uso de ADRs. Complementa el flujo general de [CONTRIBUTING](../../CONTRIBUTING.md) (ramas, PRs, una aprobación mínima y Definition of Done) sin repetirlo. Los límites de módulos siguen en [CON-01](modules.md), los contratos en [CON-02](api-contracts.md) y [CON-03](integration-contracts.md), y el comportamiento de producto en el [catálogo de producto](../product-specs/index.md).

## 1. Niveles de decisión

Se clasifica un cambio por su efecto, no por la carpeta que modifica. Si corresponde a más de un nivel, se aplica el mayor.

| Nivel | Alcance | Coordinación | Registro |
| --- | --- | --- | --- |
| 1. Interno | Organización del código, algoritmos, refactorizaciones locales, abstracciones, pruebas y herramientas propias de un módulo o workspace, sin alterar contratos, invariantes ni convenciones compartidas | Decide el responsable de la tarea; revisión habitual del PR | Issue/PR si es útil; sin ADR |
| 2. Compartido | Contratos HTTP, entre módulos, de eventos o jobs; dependencias entre módulos; esquema y migraciones; tipos, configuración o tooling compartidos; protocolos transaccionales de impacto acotado | Comunicar el impacto y coordinar con los afectados; resolver sus impactos bloqueantes antes de integrar; revisión habitual | Issue/PR; ADR si fija un precedente transversal o modifica una decisión aceptada |
| 3. Global | Arquitectura general, incorporación o reemplazo de componentes del stack, estrategia multi-tenant, infraestructura o servicios nuevos, seguridad transversal, invariantes o protocolos globales | Comunicar al equipo y aprobar según [§6](#6-acuerdos-y-desacuerdos) | ADR |

### Criterios de clasificación

- **Dependencias:** se clasifican por impacto real, compatibilidad y alcance. Una librería usada dentro de un workspace sin efecto en otros es nivel 1. Es nivel 2 si cambia contratos, build o configuración que comparten otros workspaces, y nivel 3 si incorpora o reemplaza un componente del stack. Un cambio en el lockfile o una actualización major no son, por sí solos, una decisión compartida o global.
- **Migraciones:** toda migración se comunica en el PR. Se coordina con los consumidores de las tablas afectadas según sus riesgos (backfill, bloqueos, integridad, orden de despliegue). Es nivel 3 si modifica una invariante arquitectónica, como el aislamiento tenant, las referencias del mismo tenant o la exclusión de ocupación.
- **Protocolos transaccionales:** un ajuste acotado a un coordinador, sin cambiar las reglas comunes, es nivel 2. Un cambio en el protocolo común de [MOD-DM-08](modules.md#mod-dm-08-the-initiating-use-case-owns-the-transaction) o en invariantes globales es nivel 3.
- **Contratos:** se aplican las reglas de evolución de [API-DM-16](api-contracts.md#api-dm-16-contracts-evolve-additively-within-v1), incluidos los enums, y las de versionado de CON-03. Además se verifica la compatibilidad real de los consumidores existentes.

### Ejemplos en Agendoxa

| Cambio | Nivel |
| --- | --- |
| Reorganizar el adaptador Drizzle de `catalog` sin cambiar su puerto ni la respuesta | 1 |
| Agregar una librería usada solo dentro de `apps/web` | 1 |
| Actualizar un major sin cambios en contratos ni en configuración compartida | 1 |
| Agregar un campo opcional a la respuesta de servicios públicos (OpenAPI, `packages/shared` y web) | 2 |
| Agregar a una tabla de `catalog` una columna que otro módulo consume | 2 |
| Cambiar el orden de bloqueo de un coordinador de `workflows` dentro del protocolo de MOD-DM-08 | 2 |
| Activar RLS o cambiar la estrategia de aislamiento de tenants | 3 |
| Incorporar la cola durable o separar el worker | 3 |
| Reemplazar el proveedor de WhatsApp | 3 |
| Cambiar el protocolo común de MOD-DM-08 o la garantía de ocupación de `SlotClaim` | 3 |

### Autonomía y correcciones urgentes

Ningún nivel exige autorización previa para investigar, experimentar o implementar una propuesta en una rama propia. Para cambios arquitectónicos significativos se recomienda, sin exigirlo, abrir temprano un draft PR o un ADR `Proposed` para recibir observaciones antes de invertir mucho trabajo.

Una corrección urgente de seguridad o integridad puede integrarse con la revisión habitual y las validaciones necesarias, sin esperar el procedimiento de nivel 3. Después se comunica al equipo y, si la corrección fija una decisión arquitectónica, se registra su ADR.

## 2. Ownership y responsabilidades

La **propiedad funcional** (qué módulo es dueño de cada dato, operación y contrato) es la de [CON-01, §2–§4](modules.md#2-module-catalog); este documento no la redefine. La **responsabilidad humana** es temporal y nace de las tareas del backlog: quien tiene asignado el Issue es responsable mientras dura esa tarea. No hay propietarios humanos permanentes ni exclusivos de módulos o componentes, y cualquier integrante puede modificar cualquier módulo respetando la propiedad funcional y coordinando los impactos.

- **Responsable de la tarea:** clasifica el cambio, comunica sus impactos, implementa, valida, actualiza la documentación afectada y solicita revisión.
- **Afectados:** responsables de Issues o PRs abiertos sobre el módulo dueño o sus consumidores, identificados a partir de CON-01. Aportan contexto, revisan la compatibilidad y señalan impactos bloqueantes.
- **Revisor:** cualquier otro integrante, según CONTRIBUTING. Comprueba corrección, límites, riesgos y evidencia, y distingue bloqueantes de sugerencias.

Si un cambio compartido no tiene afectados identificables, basta con comunicar su impacto en el PR y continuar con la revisión habitual.

## 3. Superficies compartidas

| Superficie | Ejemplos | A quién afecta |
| --- | --- | --- |
| Contratos HTTP | `packages/shared/`, `api-contracts.md`, `api-contracts.openapi.yaml` | API y consumidores web |
| Contratos internos | Superficies `contracts/` de módulos, coordinadores `workflows`, eventos y puertos compartidos | Dueños y consumidores |
| Persistencia | `packages/database/`, esquema, migraciones, restricciones e índices | Dueños de los datos y módulos que los consumen |
| Plataforma | `apps/api/src/platform/`, composición NestJS, contexto tenant/actor, errores, autorización y transacciones | Módulos que la usan |
| Integraciones | `integration-contracts.md`, puertos de proveedores, payloads de jobs y webhooks | Dueños de la capacidad, consumidores y adaptadores |
| Tooling e infraestructura | Manifiestos, `pnpm-workspace.yaml`, `turbo.json`, `.env.example`, `infra/`, `.github/workflows/` | Workspaces afectados o todo el equipo |
| Documentación canónica | MVP, UC-03, ERD, tenancy, arquitectura actual y objetivo, contratos | Responsables de las decisiones afectadas |

La tabla incluye superficies previstas que todavía no existen. Modificar un archivo compartido exige evaluar su impacto, no necesariamente un ADR.

## 4. Proponer, revisar e integrar

Además del flujo de CONTRIBUTING:

1. **Clasificar** el nivel e identificar los módulos, consumidores y afectados.
2. **Comunicar** en el Issue, el PR o el canal habitual: a los afectados en nivel 2 y a todo el equipo en nivel 3. Las decisiones tomadas fuera de GitHub se resumen allí.
3. **Proponer** en el PR, con la sección *Impacto compartido* de la [plantilla](../../.github/PULL_REQUEST_TEMPLATE.md): nivel, ADR si corresponde, y los criterios pertinentes de [§5](#5-criterios-de-revisión-de-cambios-compartidos). Se enlazan los contratos y ADRs modificados, sin copiarlos.
4. **Integrar** en nivel 1 y 2 con la revisión habitual y los impactos bloqueantes resueltos; en nivel 3, con el acuerdo de [§6](#6-acuerdos-y-desacuerdos) registrado en GitHub.
5. **Actualizar** las fuentes canónicas y los consumidores afectados en el mismo PR o en entregas compatibles y vinculadas.

## 5. Criterios de revisión de cambios compartidos

Se aplican los criterios pertinentes:

- **Necesidad y simplicidad:** problema concreto, beneficio y motivo por el que no alcanza una alternativa más simple ni el estado actual.
- **Límites y dependencias:** dueño de cada dato y operación, consumidores, superficie pública y ausencia de ciclos de imports o DI, según CON-01.
- **Compatibilidad:** entradas, salidas, errores, semántica y datos persistidos según las reglas de evolución de CON-02 y CON-03, verificada con los consumidores reales. Si se rompe un contrato, se acuerda la transición y sus pruebas.
- **Persistencia:** migraciones versionadas sin reescribir las aplicadas; backfill, bloqueos, concurrencia, integridad y recuperación. Una reversión no pierde datos sin un plan explícito.
- **Seguridad:** aislamiento tenant, autorización, privacidad, secretos y alcance de las herramientas del agente. La integridad referencial no equivale a autorización ni a RLS.
- **Esfuerzo y riesgo:** complejidad, mantenimiento, operación, costo, dependencia del proveedor y reversibilidad.
- **Evidencia:** validación proporcional al riesgo según [AGENTS.md](../../AGENTS.md#focused-validation), con lo no verificado declarado.

## 6. Acuerdos y desacuerdos

Se prioriza el consenso mediante discusión técnica fundamentada en el Issue o el PR, sobre criterios verificables y no sobre preferencias.

- **Nivel 1:** el responsable elige entre alternativas válidas.
- **Nivel 2:** se resuelve con los afectados. Si no hay acuerdo, se decide con la regla de nivel 3.
- **Nivel 3:** se aprueba con los votos favorables explícitos de un mínimo del 50 % de los integrantes activos, redondeado hacia arriba e incluido el voto del autor. Con los cuatro integrantes actuales alcanzan dos votos, el del autor y el de otro integrante: no se requiere unanimidad ni mayoría absoluta, y un empate de dos contra dos no impide la aprobación. Cuenta como voto la aprobación del PR o un comentario explícito en GitHub; el silencio no es un voto favorable.
- **Plazo:** los desacuerdos se resuelven dentro de las 24 horas desde la comunicación de la propuesta. Si alguien objeta, se discute buscando consenso durante ese plazo; al vencer, decide la regla de votos. Sin objeciones, se integra al alcanzar el umbral.
- **Registro:** el PR o Issue deja constancia de participantes, votos y fecha; el ADR enlaza esa constancia.
- **Sin vetos:** no hay árbitros, arquitectos permanentes ni integrantes con poder de veto.

Un **defecto objetivo** no se vota. Lo es un problema de seguridad, integridad, cumplimiento de requisitos o contratos acordados, respaldado con evidencia concreta (requisito, invariante, contrato o prueba). Debe corregirse antes de integrar; sin esa evidencia, se trata como desacuerdo técnico.

Una decisión aceptada puede reconsiderarse cuando aparecen fundamentos o evidencia nuevos, mediante una nueva propuesta con el mismo procedimiento. Los desacuerdos sobre comportamiento de producto se elevan al responsable de producto y se registran en las especificaciones correspondientes; una decisión técnica no redefine el alcance de producto.

## 7. Registro y mantenimiento

- **Registros por documento y ADRs:** los registros `MOD-DM-*`, `API-DM-*` e `INT-DM-*` siguen siendo la fuente de las decisiones propias de su documento. Un ADR registra decisiones transversales o modificaciones significativas de decisiones ya aceptadas. Formato, estados y ciclo de vida: [convenciones de ADR](decisions/README.md).
- **Diseños en revisión:** cuando el equipo revise CON-01, CON-02, CON-03, DOM-01 o DOM-02, o una de sus decisiones, se aplica este procedimiento según el nivel. DOC-03 no los ratifica.
- **Fuentes:** cada PR que cambia una decisión actualiza su fuente canónica y enlaza el ADR si existe. Las especificaciones conservan las reglas de producto; CON-01/02/03, los límites y contratos; [ARCHITECTURE.md](../../ARCHITECTURE.md), la implementación real; el ADR, el porqué. Propuesta, aceptación e implementación son hechos distintos.
- **Cambios a esta gobernanza:** son nivel 3.
