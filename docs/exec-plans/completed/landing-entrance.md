# Entrada de la landing sin script inline

## Objetivo y alcance

Eliminar el error de consola de React que señala `pendingMotion` en la landing `/`. Conservar la secuencia aprobada, el acceso por teclado y el movimiento reducido; no cambiar accesos, otras rutas ni despliegue.

## Ejecución

1. Pasar la entrada del hero y del encabezado a CSS, con una animación finita y contenido visible sin JavaScript. Retirar el estado transitorio administrado por el script de la página.
2. Conservar las animaciones GSAP ajenas a la entrada y el bloque de datos estructurados.
3. Comprobar consola, entrada, foco y carga sin JavaScript, en desarrollo y en producción local. Comparar LCP con la medición local anterior si se pueden reproducir sus condiciones.

## Decisiones

La entrada está acotada al árbol de la landing. No depende del layout global ni requiere esperar a GSAP para mostrar contenido.

## Progreso y validación

- [x] Implementación y controles focalizados.
- [x] Evidencia de navegación y producción local.
- [ ] Checkpoint visual de entrega: pendiente de revisión/aprobación del usuario; no se considera aprobado.

## Implementation Outcome

### Implemented

La entrada del hero y encabezado pasó a una animación CSS acotada, con contenido visible sin JavaScript. Se retiraron el script y el estado transitorio `pendingMotion`; se conservaron intactos los datos JSON-LD y las animaciones GSAP ajenas a la entrada (GSAP solo dejó de ejecutar la entrada).

### Deviations from Design

Durante la validación se detectó que el nombre de keyframe indirecto mediante variable no resolvía correctamente con el nombre scoped. Se ajustó a `animation-name` directo.

### Validation

- Reviewer: PASS, sin hallazgos materiales.
- Build, lint, typecheck, Prettier y `git diff --check`: OK.
- Dos pruebas focalizadas de Playwright: OK. Chromium 158, desarrollo en 3310 y producción en 3319; carga directa y navegación soft real de App Router desde una ruta inexistente en el mismo documento; sin warnings ni errores de página. También se verificaron foco, reduced motion y carga sin JS.
- LCP observado tras finalizar la entrada y decodificar la imagen, con caché del navegador desactivada y cinco muestras por perfil sin throttling tras calentamiento: 144 ms móvil y 168 ms escritorio. El candidato fue H1; no es comparable con las mediciones previas (448/480 ms con candidato imagen), por el cambio de candidato.

### Follow-up

El checkpoint visual permanece como paso de entrega pendiente del usuario; su aprobación no se afirma. No se registró deuda técnica nueva.
