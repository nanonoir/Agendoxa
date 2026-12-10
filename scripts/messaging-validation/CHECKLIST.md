# Checklist Único de Validación Manual Final · Carril de Mensajería (MSG-03 a MSG-07)

> **Propósito:** Ejecutar en **una sola sesión controlada** todas las pruebas reales que requieren tu intervención física (escaneo de QR, envíos desde el teléfono de prueba / WhatsApp Web y verificación visual) sin repetir pruebas ya acreditadas ni usar números de clientes reales.
>
> **Regla de seguridad:** Usá **únicamente** teléfonos/cuentas de prueba propios. No habilites operaciones comerciales ni promuevas `capabilities.nativeHumanDetection` hasta aprobar **Q4** con evidencia sanitizada.

---

## 1. Preparación en un solo comando

Desde la raíz del repositorio (`C:\Users\Nahuel\orca\workspaces\Agendoxa\messaging`):

```powershell
.\scripts\messaging-validation\start-validation-env.ps1
```

*(Si el contenedor `agendoxa-waha-qual-waha-qual-1` ya está levantado con una clave previa, pasá `-WahaApiKey "<tu-clave-local>"`.)*

El script realiza automáticamente:
1. Levanta PostgreSQL 18 (`pnpm db:up`), compila el monorepo y aplica migraciones Drizzle + `pg-boss`.
2. Verifica/inicia WAHA `2026.11.1` / `GOWS` en `127.0.0.1:3100` (red privada, nunca público).
3. Siembra el tenant de prueba no comercial `agendoxa-validacion-piloto`, 2 recursos, usuarios Admin/Operador y sesión CRM local en `.runtime/session.json` (ignorado por Git).
4. Inicia la API + Worker `pg-boss` (`JOBS_ENABLED=true`) en `http://127.0.0.1:3001` y verifica `/health`.
5. Abre el **Harness Local de Validación** en **`http://127.0.0.1:3200`** con captura sanitizada de evidencia (cero PII, cero teléfonos, cero secretos).

---

## 2. Pruebas YA acreditadas (NO repetir)

Estas pruebas ya pasaron con evidencia real o automatizada y **no necesitan repetirse**:
- **MSG-03 en vivo (checkpoint previo):** **Q1** (imagen/digest `2026.11.1` + `GOWS`), **Q2** (HMAC-SHA512), **Q3** (`@lid` preservado), **Q5** (timestamps UTC, skew +186 ms), **Q6** (acks `2`/`3`), **Q7 pre-reinicio** (`recoverStatus` 200 OK), **Q8** (ack tardío `2` tras `READ` no degrada), **Q11 llamadas API** (`applied` en `@lid`).
- **Automatizadas (874+ pruebas en verde):** Conformidad MSG-02, adaptador WAHA + regresiones del normalizador (`fromMe:false + source:"app"`, `fromMe:true + to:null`), persistencia PostgreSQL 18 + migración `0009_messaging-core.sql` (sobre `0008_booking-policy-deposit-rule.sql`), cifrado AES-256-GCM, aislamiento multitenant + RBAC, webhook HMAC raw-body, debouncing 5s + `pg-boss`, correlación `api_echo`, recuperación `UNKNOWN` sin reenvíos ciegos, paginación keyset, controles independientes ADR-0003, supresión definitiva, recuperación de comandos admitidos `AGT-02` y wiring completo de `MessagingAgentWorkflowModule`.

---

## 3. Checklist Manual Ordenado (Sesión Única)

Para cada paso, registrá el resultado en la sección **3. Captura Automatizada y Sanitizada de Evidencia** del Harness (`http://127.0.0.1:3200`) indicando el **ID de paso**, resultado (`PASS`/`FAIL`/`BLOCKED`) y nota breve sin PII.

### Fase A · Conexión Real, QR y Enlaces Públicos (MSG-04 / WEB-01)

| # | Paso | Acción manual en el Harness (`127.0.0.1:3200`) / Teléfono | Resultado esperado |
|---|---|---|---|
| **M-01** | Alta + QR real | Crear conexión `"Recepción Prueba"` con tu número de prueba en formato E.164 -> clic en **QR** -> escanear QR desde WhatsApp de prueba (`Dispositivos vinculados`). | Estado transiciona `AWAITING_QR` -> `CONNECTED`. `Links Públicos (WEB-01)` muestra exactamente 1 link `https://wa.me/<digitos>` (`scope: "GENERAL"`). |

### Fase B · Calificación Viva Pendiente de MSG-03 (Gates Q4, Q9, Q11)

| # | Paso | Acción manual | Resultado esperado |
|---|---|---|---|
| **M-02** | **Q4 (Gate obligatorio de piloto)** | Intercambiar **>= 20 turnos alternados** entre otro número de prueba (cliente), respuestas nativas desde el **teléfono vinculado**, respuestas nativas desde **WhatsApp Web** y respuestas enviadas desde el **Harness CRM (`Enviar manual`)**. | En el historial: mensajes del cliente = `CUSTOMER`; respuestas del CRM = `HUMAN / crm_manual` (nunca confundidas con intervención nativa); respuestas nativas teléfono + WhatsApp Web = señal reproducible observada (distinguida de `api_echo`). Capturar evidencia sanitizada como `Q4`. |
| **M-03** | **Q9 (Multimedia real)** | Enviar desde el número cliente de prueba **1 imagen JPEG/PNG** y **1 archivo PDF** reales (y opcionalmente 1 archivo > límite configurado). | Ambos mensajes persisten con `contentKind: IMAGE` / `PDF` y `declaredMimeType` exacto; descarga acotada exitosa sin fugas de credenciales. Capturar evidencia `Q9`. |
| **M-04** | **Q11 (Visual / Push)** | Observar en el teléfono vinculado y en el teléfono cliente si las operaciones de presencia/lectura alteran el estado visual (tilde azul, escribiendo) o suprimen notificaciones push del teléfono vinculado. | Comportamiento visual y de notificaciones documentado en la nota sanitizada `Q11`. |

### Fase C · Procesamiento Durable, IA y Controles ADR-0003 en Vivo (MSG-05, MSG-06, MSG-07)

| # | Paso | Acción manual | Resultado esperado |
|---|---|---|---|
| **M-05** | **Agrupación 5s + Respuesta IA** | Asegurar `IA Global ON`, conexión activa y conversación en modo `AI` (`Handback a IA`). Enviar **2 mensajes seguidos en < 3 segundos** desde el cliente de prueba y esperar 6-8 segundos. | Ambos mensajes se agrupan en **1 solo lote** tras 5s de silencio; se dispara **1 sola respuesta automática IA**; los estados avanzan monotónicamente (`ACCEPTED` -> `DELIVERED` -> `READ`). |
| **M-06** | **Takeover temporal (15m) + Handback** | Hacer clic en **Takeover 15m** -> enviar mensaje desde cliente de prueba -> esperar 8s -> hacer clic en **Handback a IA**. | Durante takeover la IA **no responde**; al hacer **Handback a IA**, los mensajes recibidos durante el takeover **nunca** se responden retroactivamente (supresión permanente ADR-0003). |
| **M-07** | **Takeover indefinido + IA Global OFF + Pausa** | Probar **Takeover Indefinido**, luego **IA Global OFF** / **ON** y **Pausar** / **Reanudar** conexión enviando un mensaje de prueba en cada estado. | `IA Global ON` no levanta takeovers activos ni conexiones pausadas; en conexión `PAUSED` el mensaje entrante se guarda en historial pero la IA no responde y el link desaparece de `Links Públicos (WEB-01)`. |
| **M-08** | **Q7 / Q8 / Q10 Post-reinicio WAHA** | Ejecutar `docker restart agendoxa-waha-qual-waha-qual-1`, esperar 15s, refrescar Harness y enviar 1 mensaje de prueba. | La sesión reconecta sin re-escanear QR; `session.status` refleja transición y recuperación; no se duplican mensajes ni se reenvían mensajes ya aceptados. Capturar evidencia `Q7-Q8-Q10-POST-RESTART`. |
| **M-09** | **Retiro de conexión** | Hacer clic en **Retirar** en la conexión de prueba. | `lifecycle: RETIRED`, desaparece de `WEB-01`, historial preservado y el número queda liberado. |

---

## 4. Matriz Consolidada de Estado de Pruebas

| Área / Prueba | Estado | Evidencia / Fuente |
|---|---|---|
| MSG-02 Contratos & Conformidad (53 + 23 tests) | **APROBADA (Automatizada)** | `test/conformance/messaging-transport*.spec.ts` |
| MSG-03 Normalizador WAHA/GOWS (incl. 2 defectos live corregidos) | **APROBADA (Automatizada)** | `test/messaging/waha-event-normalizer.spec.ts` + `qual-events.jsonl` |
| MSG-03 Live Q1, Q2, Q3, Q5, Q6, Q7 pre-reinicio, Q8, Q11 API | **APROBADA (En vivo previa)** | `docs/exec-plans/active/msg-03-waha-gows-adapter-and-qualification.md` |
| MSG-04 Persistencia 8 tablas, unicidad, cifrado, RBAC, WEB-01 | **APROBADA (Automatizada PG18)** | `packages/database/test/messaging.integration-spec.ts` + `test/messaging-connections.integration-spec.ts` |
| MSG-05 Webhook HMAC raw-body, dedupe, 5s `pg-boss`, echo, recovery | **APROBADA (Automatizada PG18+pg-boss)** | `test/messaging-durable-intake.integration-spec.ts` |
| MSG-06 Conversaciones, historial cursor, envío manual `Idempotency-Key` | **APROBADA (Automatizada PG18)** | `test/messaging-conversations.integration-spec.ts` |
| MSG-07 Controles IA/handoff ADR-0003, supresión, AGT-02, LangGraph wiring | **APROBADA (Automatizada PG18+pg-boss)** | `test/messaging-handoff-agent.integration-spec.ts` + `test/messaging-review-regressions.integration-spec.ts` |
| MSG-03 **Q4** (31 turnos alternados: 0% ambigüedad, 0% FP, 0% FN), **Q9** (2 JPEG + 1 PDF + `maxBytes`), **Q11** (visual/push sin interferencia WAHA), **Q7/Q8/Q10** post-reinicio (`14s`, `READ`, 0 dup.) | **APROBADA (En vivo 2026-12-09)** | Evidencia sanitizada `.runtime/evidence-report.md` y [waha-gows-qualification-report.md](../../docs/references/waha-gows-qualification-report.md) |
| MSG-04..07 QR físico (`M-01`) + flujo real punta a punta WhatsApp <-> API <-> Harness (`M-05..M-09`) | **APROBADA (En vivo 2026-12-09)** | Pasos **M-01** a **M-09** (`9/9 PASS`, 38 mensajes preservados tras retiro) |
| Integración con módulos aún no implementados en `develop` (`IAM-02`, `CLI-01`, `AUD-01`, LLM real `AGT-03`) | **BLOQUEADA POR DEPENDENCIAS EXTERNAS** | Puertos reales implementados y listos para conectar; adaptadores temporales documentados en informe final |
| Promoción de `capabilities.nativeHumanDetection` a `'qualified'` | **APROBADA (2026-12-09)** | Promovida tras Q4 `PASS` (31/31) y aprobación expresa del usuario (activación comercial sigue deshabilitada por fuera de alcance) |

---

## 5. Limpieza Segura y Desvinculación Obligatoria

Al finalizar la sesión manual:
1. Detené el Harness con `Ctrl+C`.
2. Ejecutá la limpieza segura (agregá `-PurgeWahaVolume` para borrar también el volumen de sesión de WAHA):
   ```powershell
   .\scripts\messaging-validation\cleanup-validation-env.ps1 -PurgeWahaVolume
   ```
3. **En el teléfono de prueba:** abrí WhatsApp -> **Dispositivos vinculados** -> seleccioná la sesión de prueba WAHA/GOWS -> **Cerrar sesión**.
4. Conservá únicamente los archivos sanitizados generados en `scripts/messaging-validation/.runtime/evidence-sanitized.jsonl` y `evidence-report.md` (nunca los commitees sin revisar que tengan cero PII).
