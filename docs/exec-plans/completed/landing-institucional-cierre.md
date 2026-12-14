# Cierre de landing institucional

## Objetivo

Completar y validar la landing institucional aprobada, conservando las decisiones visuales acordadas y dejando specs y documentación alineadas con el resultado.

**Criterios de cierre:** completar los pendientes de este plan, ejecutar y registrar las validaciones focalizadas, obtener una review independiente sin problemas críticos pendientes y mantener apagados ambos gates.

## Contexto

Este plan cierra los pendientes posteriores a la implementación inicial documentada en [el plan de landing institucional](landing-institucional.md). La especificación funcional está en el [PRD de Agendoxa Landing](../../references/agendoxa-landing.md). Las decisiones visuales aprobadas son: hero, chat interactivo, GSAP, Doxa en tarjetas, Header A y Footer A. Los dos gates deben permanecer siempre apagados.

## Alcance

Incluye únicamente el cierre de la landing: limpieza de fixtures y SVG, tests focalizados, actualización de specs/documentación/`.env.example`, medición local de LCP en producción, evaluación de los CTAs en mobile y review independiente.

No incluye activar los gates ni reabrir las decisiones visuales ya aprobadas. No se considera terminado hasta resolver los pendientes y documentar sus resultados.

## Plan de ejecución

1. Limpiar fixtures y SVG relacionados con la landing.
2. Añadir o ajustar y ejecutar los tests focalizados pertinentes.
3. Actualizar las specs y documentación pertinentes, además de `.env.example`.
4. Medir el LCP local con la build de producción y registrar el resultado.
5. Evaluar los CTAs en mobile y registrar el resultado y cualquier corrección necesaria.
6. Confirmar que ambos gates siguen apagados.
7. Solicitar una review independiente, resolver los hallazgos relevantes y registrar el resultado.

## Progreso

- **Aprobado:** hero, chat interactivo, GSAP, Doxa en tarjetas, Header A y Footer A.
- **Limpieza completada:** eliminados HTML de revisión, cinco SVG starter sin uso y `recordings/fusiondevs-motion` (excepción autorizada y ejecutada).
- **Especificación y documentación:** actualizadas las referencias, `.env.example` y la spec, incluido el comportamiento de WhatsApp; con WhatsApp habilitado, header, pie y chat enlazan directamente y el aviso permanece solo en la tarjeta.
- **CTA mobile:** se conservaron dos filas por legibilidad; a 390 px el CTA necesita 391 px frente a 343 px disponibles.
- **Gates:** ambos permanecen apagados. El flujo externo no se ejecutó.
- **Review independiente:** PASS, sin hallazgos, tras la decisión expresa sobre el comportamiento directo de WhatsApp.

## Decisiones

- Mantener las decisiones visuales aprobadas sin cambios.
- Ambos gates permanecen apagados en todo momento.
- Mantener el CTA en dos filas en mobile por legibilidad, aunque a 390 px requiera 391 px frente a 343 px disponibles.
- Con WhatsApp habilitado, header, pie y chat llevan directamente al destino; el aviso se conserva solo en la tarjeta.

## Validación

- `pnpm --filter @agendoxa/web exec playwright test --config playwright.landing.config.ts`: 4/4 pasaron contra `localhost:3310`.
- Lint y typecheck web, Prettier focalizado y `git diff --check`: pasaron. Lockfile limpio.
- LCP local con build de producción, Chrome headless, cinco muestras por perfil, sin throttling y caché browser desactivada: mediana de 448 ms en 390×844 DPR 3 y 480 ms en 1440×900 DPR 1; se usó el hero WebP.
- Review independiente final: PASS sin hallazgos.
- Se verificaron los destinos de los enlaces de contexto de este plan: el plan histórico de landing y el PRD existen.

## Implementación Outcome

### Implementado

Completado el cierre de la landing: limpieza de artefactos de revisión y assets sin uso, tests focalizados, referencias y documentación actualizadas, medición local de LCP, evaluación documentada del CTA mobile y comportamiento de WhatsApp reflejado en la spec.

### Desviations from Design

- El CTA mobile conserva dos filas por legibilidad; a 390 px requiere 391 px frente a los 343 px disponibles.
- El flujo externo no se ejecutó y ambos gates se mantuvieron apagados, como se requiere.

### Validation

Playwright focalizado 4/4, lint y typecheck web, Prettier focalizado y `git diff --check` pasaron. LCP local de producción: medianas 448 ms (390×844 DPR 3) y 480 ms (1440×900 DPR 1), cinco muestras por perfil. Review independiente: PASS sin hallazgos. Lockfile limpio.

### Follow-up

Sin deuda nueva registrada. El flujo externo permanece sin ejecutar y los dos gates siguen apagados.
