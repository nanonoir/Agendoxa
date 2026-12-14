# Landing institucional de Agendoxa

## Objetivo

Reemplazar la portada inicial de `/` por la landing institucional y preparar los accesos a CRM y WhatsApp, apagados de forma independiente por defecto. Preservar las demás rutas.

## Contexto y alcance

El [PRD](../../references/agendoxa-landing.md) define identidad, contenido y comportamiento. La entrega es únicamente web y documentación; la habilitación de demos, Devlights, RBAC, WAHA y las pruebas reales pertenecen a Nahuel. No se cambian API, base de datos ni infraestructura.

## Ejecución

1. Reconciliar el PRD con las decisiones de publicación, mismo negocio, reservas reales y operación manual.
2. Implementar la página y sus interacciones con estilos encapsulados; no exponer acceso ni credenciales si falta autorización/configuración.
3. Verificar estados de acceso, diseños responsive, ambos temas, teclado y movimiento reducido. Validar `/login`, fichas públicas y protección de rutas privadas sin iniciar sesión en producción.
4. Revisión independiente, cierre del plan y PR a `develop`. Promociones y despliegue siguen el runbook y requieren revisión del equipo.

## Decisiones y progreso

- Rama basada en `origin/develop`, en un worktree separado para preservar los cambios locales del usuario.
- CTA CRM reutiliza `/login`; WhatsApp se construye solo con destino público configurado y validado. Los controles de publicación no son medidas de autenticación.
- La landing institucional está implementada en `/`. Hero y navbar conducen primero al aviso de demostración; los CTA reales a `/login` y `wa.me` solo se habilitan mediante flags independientes.
- Doxa oficial usa asset WebP con fondo opaco enmarcado. No se eliminó el fondo porque hacerlo degradaría la calidad visual.
- Se incluyó una captura auténtica de la UI local del CRM con datos ficticios. Las poses cambian según rubro; la secuencia narrativa se reproduce manualmente y no cambia la pose durante su reproducción (hallazgo menor, reviewer PASS WITH FINDINGS).
- La revisión independiente aprobó con hallazgo menor. La revisión no convierte los pasos de activación, promoción o despliegue en completados.

## Validación

- Lint, typecheck (incluyendo la generación de tipos del build) y build web pasaron.
- Smoke sobre build con Chromium local/mock: cuatro combinaciones de flags y número inválido; confirmado que credenciales/número no se renderizan cuando los accesos están apagados.
- Muestras en anchos 320, 390, 768, 1024 y 1440 en ambos temas, sin desbordes; también teclado en selector, reduced motion, `/login` y ficha demo con respuesta 200, redirección de `/crm/*` sin sesión, y robots/sitemap/social con respuesta 200.
- Smoke reproducible en Chromium local sobre build y mock, con reduced motion y red sin throttling: LCP 36–52 ms y CLS 0.000 en seis muestras. Son mediciones locales, no de campo, y no deben extrapolarse; INP no se midió. Harness fuera del repo: `C:\Users\Nahuel\AppData\Local\Temp\opencode\agendoxa-landing-smoke.cjs`.
- Verificación manual de contraste de tokens: texto dorado claro 5.93:1, neutro claro 7.57:1, dorado oscuro 8.92:1, neutro oscuro 8.99:1, tinta sobre botón dorado 9.45:1; foco claro 7.18:1 y oscuro 8.07:1.
- Evidencia visual en `C:\Users\Nahuel\AppData\Local\Temp\opencode\agendoxa-landing-evidence`.
- No se verificaron activación, login real, WAHA, backend, SQL ni VPS: están explícitamente fuera de esta implementación.

## Implementación Outcome

### Implementado

Landing institucional en `/` con Doxa oficial, captura local real del CRM con datos ficticios, selección de rubro, secuencia narrativa manual, aviso previo a los accesos y CTA protegidos por flags independientes. Se preservaron rutas existentes y se documentaron referencias a FusionDevs y activación en el PRD.

### Desviations from Design

- Doxa aparece en WebP con fondo opaco enmarcado, no transparente: quitar el fondo degradaba la calidad del asset disponible.
- La pose no cambia durante la reproducción de la secuencia narrativa. Es el hallazgo menor señalado por la revisión, que resultó PASS WITH FINDINGS.
- Los valores LCP/CLS son únicamente de laboratorio local bajo las condiciones indicadas; no representan campo. INP sigue sin medir.

### Validation

Lint, typecheck/build y los smoke checks locales descritos arriba pasaron. Reviewer: PASS WITH FINDINGS por el cambio de pose durante secuencia. No hubo validación de experiencias reales ni de VPS.

### Follow-up

- La activación manual de los flags queda pendiente de verificación de Nahuel; no se probaron login real, WAHA, backend, SQL ni infraestructura.
- Entrega pendiente de PR, revisión humana y promociones/despliegue según el flujo vigente. No tratar estos pasos como hechos.
- El código supera el presupuesto de 600 del flujo asistido. Se requiere excepción explícita para el único PR aprobado por el PRD, o dividir la entrega sin reabrir decisiones de producto.
