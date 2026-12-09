// Local Messaging Validation Harness & Sanitized Evidence Recorder (MSG-03..MSG-07).
// Zero external dependencies (Node 24 built-ins only). Binds strictly to 127.0.0.1:3200.
// Proxies authenticated CRM API calls using local `.runtime/session.json` and records
// zero-PII, SHA-256-redacted JSONL + Markdown evidence snapshots.

import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HARNESS_HOST = "127.0.0.1";
const HARNESS_PORT = Number(process.env.VALIDATION_HARNESS_PORT ?? "3200");
const API_BASE = (
  process.env.VALIDATION_API_URL ?? "http://127.0.0.1:3001"
).replace(/\/+$/, "");
const WAHA_BASE = (
  process.env.WAHA_BASE_URL ?? "http://127.0.0.1:3100"
).replace(/\/+$/, "");
const WAHA_API_KEY = process.env.WAHA_API_KEY ?? "";

const RUNTIME_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  ".runtime",
);
const SESSION_PATH = resolve(RUNTIME_DIR, "session.json");
const EVIDENCE_JSONL = resolve(RUNTIME_DIR, "evidence-sanitized.jsonl");
const EVIDENCE_REPORT = resolve(RUNTIME_DIR, "evidence-report.md");

function loadSession() {
  if (!existsSync(SESSION_PATH)) {
    throw new Error(
      `Missing ${SESSION_PATH}. Run start-validation-env.ps1 first.`,
    );
  }
  return JSON.parse(readFileSync(SESSION_PATH, "utf8"));
}

function hashIdentifier(value) {
  if (!value || typeof value !== "string") return null;
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12)}`;
}

/** Strips phone numbers, JIDs, raw message bodies, QR strings, and tokens before writing evidence. */
function sanitizeSnapshot(raw) {
  const connections = (raw.connections?.items ?? []).map((c) => ({
    id: c.id,
    label: c.label,
    numberHash: hashIdentifier(c.number),
    provider: c.provider,
    scopeKind: c.scope?.kind,
    resourceCount:
      c.scope?.kind === "RESOURCES" ? c.scope.resourceIds.length : 0,
    lifecycle: c.lifecycle,
    status: c.status,
    error: c.error,
    isPublic: c.isPublic,
    aiEnabled: c.aiEnabled,
    handoffPresetMinutes: c.handoffPresetMinutes,
    ambiguitySuspensionEnabled: c.ambiguitySuspensionEnabled,
  }));

  const conversations = (raw.conversations?.items ?? []).map((conv) => ({
    id: conv.id,
    connectionId: conv.connectionId,
    senderHash: hashIdentifier(conv.externalSenderId),
    hasVerifiedPhone: Boolean(conv.verifiedPhoneE164),
    hasCustomerId: Boolean(conv.customerId),
    control: {
      controlMode: conv.control?.controlMode,
      handoffKind: conv.control?.handoffKind,
      hasExpiry: Boolean(conv.control?.handoffExpiresAt),
      ambiguitySuspended: conv.control?.ambiguitySuspended,
      escalationReason: conv.control?.escalationReason,
      controlRevision: conv.control?.controlRevision,
    },
    lastMessageAt: conv.lastMessageAt,
  }));

  const messages = (raw.messages?.items ?? []).map((m) => ({
    id: m.id,
    direction: m.direction,
    authorKind: m.authorKind,
    contentKind: m.contentKind,
    bodyLength: typeof m.body === "string" ? m.body.length : 0,
    declaredMimeType: m.declaredMimeType,
    occurredAt: m.occurredAt,
    delivery: m.delivery
      ? {
          status: m.delivery.status,
          suppressionReason: m.delivery.suppressionReason,
          rejectionCode: m.delivery.rejectionCode,
          needsAttention: m.delivery.needsAttention,
          deliveryContradiction: m.delivery.deliveryContradiction,
        }
      : null,
  }));

  return {
    capturedAt: new Date().toISOString(),
    stepId: raw.stepId ?? "SNAPSHOT",
    verdict: raw.verdict ?? "OBSERVED",
    note: typeof raw.note === "string" ? raw.note.slice(0, 240) : "",
    aiSettings: raw.aiSettings ?? null,
    publicLinksCount: raw.publicLinks?.items?.length ?? 0,
    connections,
    conversations,
    messages,
  };
}

async function callApi(session, role, method, path, body, extraHeaders = {}) {
  const actor = role === "staff" ? session.staff : session.admin;
  const headers = {
    Cookie: `${session.cookieName}=${actor.sessionToken}`,
    Origin: session.allowedOrigin,
    "X-CSRF-Token": actor.csrfToken,
    Accept: "application/json",
    ...extraHeaders,
  };
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: payload,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { rawText: text.slice(0, 200) };
  }
  return { status: response.status, ok: response.ok, body: json };
}

async function checkHealth() {
  const api = await fetch(`${API_BASE}/health`)
    .then(async (r) => ({
      ok: r.ok,
      status: r.status,
      body: await r.json().catch(() => null),
    }))
    .catch((e) => ({ ok: false, error: e.message }));

  const waha = WAHA_API_KEY
    ? await fetch(`${WAHA_BASE}/api/version`, {
        headers: { "X-Api-Key": WAHA_API_KEY },
      })
        .then(async (r) => ({
          ok: r.ok,
          status: r.status,
          body: await r.json().catch(() => null),
        }))
        .catch((e) => ({ ok: false, error: e.message }))
    : { ok: false, error: "WAHA_API_KEY not configured in harness env" };

  return { api, waha, checkedAt: new Date().toISOString() };
}

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolveBody({});
      try {
        resolveBody(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

function renderHtml(session) {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<title>Agendoxa · Harness Local de Validación de Mensajería (MSG-03..MSG-07)</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 0; background: #0f172a; color: #e2e8f0; }
  header { padding: 16px 24px; background: #1e293b; border-bottom: 1px solid #334155; display: flex; justify-content: space-between; align-items: center; }
  main { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; padding: 16px 24px; }
  section { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 16px; }
  h2 { margin-top: 0; font-size: 1rem; color: #38bdf8; }
  button { background: #2563eb; color: #fff; border: 0; border-radius: 6px; padding: 7px 12px; cursor: pointer; margin: 2px; font-size: 0.85rem; }
  button.sec { background: #475569; } button.warn { background: #d97706; } button.danger { background: #dc2626; } button.ok { background: #059669; }
  input, select { background: #0f172a; color: #f8fafc; border: 1px solid #475569; border-radius: 6px; padding: 6px 8px; margin: 2px; }
  pre { background: #020617; padding: 10px; border-radius: 6px; overflow: auto; max-height: 240px; font-size: 0.78rem; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.75rem; background: #334155; margin-right: 6px; }
  .ok-pill { background: #065f46; } .err-pill { background: #991b1b; }
</style>
</head>
<body>
<header>
  <div>
    <strong>Agendoxa · Validación Manual Integral de Mensajería (MSG-03..MSG-07)</strong>
    <div style="font-size:0.8rem;color:#94a3b8">Tenant piloto: ${session.tenantSlug} (${session.tenantId}) · Solo datos de prueba no comerciales</div>
  </div>
  <div id="health">Verificando servicios...</div>
</header>
<main>
  <section>
    <h2>1. Conexiones WhatsApp (MSG-04 / CFG-06) &amp; IA Global (MSG-07)</h2>
    <div style="margin-bottom:8px">
      <button onclick="refreshAll()">↻ Refrescar todo</button>
      <label style="font-size:0.82rem;margin:0 8px"><input id="autoRefresh" type="checkbox" checked /> Auto-refresco 3s</label>
      <button class="ok" onclick="setGlobalAi(true)">IA Global ON</button>
      <button class="warn" onclick="setGlobalAi(false)">IA Global OFF</button>
      <span id="aiBadge" class="pill">IA: ?</span>
    </div>
    <div style="margin-bottom:8px">
      <input id="connLabel" placeholder="Etiqueta (ej. Recepción Prueba)" value="Recepción Prueba" />
      <input id="connPhone" placeholder="Número test E.164 (+549...)" />
      <button onclick="createConn()">+ Crear conexión</button>
    </div>
    <div id="connList"></div>
    <div id="qrBox" style="display:none;margin-top:10px;padding:12px;background:#020617;border-radius:8px;text-align:center"></div>
    <h2 style="margin-top:12px">Links Públicos (WEB-01)</h2>
    <pre id="publicLinks">[]</pre>
  </section>

  <section>
    <h2>2. Conversaciones, Historial y Controles Humanos (MSG-06 / MSG-07)</h2>
    <div id="convList"></div>
    <div id="convActions" style="margin:8px 0"></div>
    <div id="probeResult" style="font-size:0.8rem;color:#93c5fd;margin:4px 0"></div>
    <div style="margin:8px 0">
      <input id="manualText" style="width:68%" placeholder="Responder manualmente desde CRM..." />
      <button class="ok" onclick="sendManual()">Enviar manual</button>
    </div>
    <pre id="msgList">Seleccioná una conversación...</pre>
  </section>

  <section style="grid-column: span 2">
    <h2>3. Captura Automatizada y Sanitizada de Evidencia (Cero PII / Cero Secretos)</h2>
    <div>
      <input id="stepId" placeholder="Paso (ej. Q4, Q9, E2E-Takeover)" value="Q4" />
      <select id="stepVerdict">
        <option value="PASS">PASS</option>
        <option value="FAIL">FAIL</option>
        <option value="BLOCKED">BLOCKED</option>
        <option value="OBSERVED">OBSERVED</option>
      </select>
      <input id="stepNote" style="width:45%" placeholder="Nota breve de lo observado (sin teléfonos ni PII)" />
      <button class="ok" onclick="captureEvidence()">Guardar evidencia sanitizada</button>
    </div>
    <pre id="evidenceLog">Las capturas sanitizadas se guardan en scripts/messaging-validation/.runtime/evidence-sanitized.jsonl</pre>
  </section>
</main>
<script>
let selectedConvId = null;
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  return r.json();
}
async function refreshHealth() {
  const h = await api('/_harness/health');
  document.getElementById('health').innerHTML =
    '<span class="pill ' + (h.api.ok ? 'ok-pill' : 'err-pill') + '">API: ' + (h.api.ok ? 'OK' : 'DOWN') + '</span>' +
    '<span class="pill ' + (h.waha.ok ? 'ok-pill' : 'err-pill') + '">WAHA: ' + (h.waha.ok ? (h.waha.body?.version + '/' + h.waha.body?.engine) : 'DOWN') + '</span>';
}
async function refreshAll() {
  await refreshHealth();
  const ai = await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/settings/ai'));
  document.getElementById('aiBadge').textContent = 'IA Global: ' + (ai.body?.enabled ? 'ON' : 'OFF');
  const conns = await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/channel-connections'));
  document.getElementById('connList').innerHTML = (conns.body?.items ?? []).map(c =>
    '<div style="padding:6px 0;border-bottom:1px solid #334155">' +
    '<strong>' + c.label + '</strong> <span class="pill">' + c.lifecycle + '</span><span class="pill">' + c.status + '</span><span class="pill">AI:' + c.aiEnabled + '</span><span class="pill">Preset:' + c.handoffPresetMinutes + 'm</span><br/>' +
    '<button onclick="pullQr(\\'' + c.id + '\\')">QR</button>' +
    '<button class="sec" onclick="connAction(\\'' + c.id + '\\',\\'pause\\')">Pausar</button>' +
    '<button class="ok" onclick="connAction(\\'' + c.id + '\\',\\'resume\\')">Reanudar</button>' +
    '<button class="warn" onclick="toggleConnAi(\\'' + c.id + '\\',' + (!c.aiEnabled) + ')">Toggle IA</button>' +
    '<button class="danger" onclick="connAction(\\'' + c.id + '\\',\\'retire\\')">Retirar</button>' +
    '</div>'
  ).join('') || '<div style="color:#94a3b8">Sin conexiones aún.</div>';
  const pub = await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/public/businesses/${session.tenantSlug}/whatsapp-links'));
  document.getElementById('publicLinks').textContent = JSON.stringify(pub.body, null, 2);
  const convs = await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/conversations?limit=25'));
  document.getElementById('convList').innerHTML = (convs.body?.items ?? []).map(cv =>
    '<div style="padding:4px 0"><button class="sec" onclick="selectConv(\\'' + cv.id + '\\')">' +
    cv.id.slice(0,8) + ' · ' + cv.control.controlMode + '/' + cv.control.handoffKind + (cv.control.ambiguitySuspended ? ' · AMBIGUO' : '') +
    '</button></div>'
  ).join('') || '<div style="color:#94a3b8">Sin conversaciones aún.</div>';
  if (selectedConvId) await loadMessages(selectedConvId);
}
async function createConn() {
  const label = document.getElementById('connLabel').value.trim();
  const number = document.getElementById('connPhone').value.trim();
  if (!label || !number) return alert('Completá etiqueta y número de prueba E.164.');
  const r = await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/channel-connections'), {
    method: 'POST', body: JSON.stringify({ label, number, scope: { kind: 'GENERAL' }, isPublic: true, aiEnabled: true, handoffPresetMinutes: 30 })
  });
  if (!r.ok) alert(JSON.stringify(r.body));
  await refreshAll();
}
async function pullQr(id) {
  const box = document.getElementById('qrBox');
  box.style.display = 'block';
  box.innerHTML = '<div>Preparando sesión WAHA/GOWS y obteniendo QR...</div>';
  let r = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    r = await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/channel-connections/' + id + '/qr'), { method: 'POST', body: '{}' });
    if (r.ok || r.body?.reason !== 'qr_expired') break;
    box.innerHTML = '<div>WAHA iniciando sesión (intento ' + attempt + '/5)...</div>';
    await new Promise(res => setTimeout(res, 1500));
  }
  if (r.ok) {
    box.innerHTML =
      '<div style="margin-bottom:8px;color:#34d399">QR listo · Escanealo desde WhatsApp -> Dispositivos vinculados</div>' +
      '<img src="/_harness/qr-image?connectionId=' + encodeURIComponent(id) + '&t=' + Date.now() + '" alt="QR WhatsApp" style="background:#fff;padding:12px;border-radius:8px;max-width:260px" />' +
      '<div style="margin-top:6px;font-size:0.75rem;color:#94a3b8">API qrData confirmado (longitud: ' + String(r.body?.qrData ?? '').length + ' caracteres, sin registrar secreto)</div>';
  } else {
    box.innerHTML = '<pre>' + JSON.stringify(r.body, null, 2) + '</pre>';
  }
  await refreshAll();
}
async function connAction(id, action) {
  await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/channel-connections/' + id + '/' + action), { method: 'POST', body: '{}' });
  await refreshAll();
}
async function toggleConnAi(id, enabled) {
  await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/channel-connections/' + id + '/controls'), { method: 'PATCH', body: JSON.stringify({ aiEnabled: enabled }) });
  await refreshAll();
}
async function setGlobalAi(enabled) {
  await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/settings/ai'), { method: 'PUT', body: JSON.stringify({ enabled }) });
  await refreshAll();
}
async function selectConv(id) {
  selectedConvId = id;
  document.getElementById('convActions').innerHTML =
    '<button class="warn" onclick="handoff(\\'takeover\\',{mode:\\'TIMED\\',durationMinutes:15})">Takeover 15m</button>' +
    '<button class="danger" onclick="handoff(\\'takeover\\',{mode:\\'INDEFINITE\\'})">Takeover Indefinido</button>' +
    '<button class="ok" onclick="handoff(\\'handback\\',{clearAmbiguity:true})">Handback a IA</button>' +
    '<button class="sec" onclick="handoff(\\'ambiguity/clear\\',{})">Limpiar Ambigüedad</button>' +
    '<button class="sec" onclick="runPresenceProbe()">Probe Q11 (Presencia)</button>';
  await loadMessages(id);
}
async function runPresenceProbe() {
  if (!selectedConvId) return;
  document.getElementById('probeResult').textContent = 'Ejecutando markRead + startTyping (3s) + stopTyping...';
  const r = await api('/_harness/presence', { method: 'POST', body: JSON.stringify({ conversationId: selectedConvId }) });
  document.getElementById('probeResult').textContent = 'Probe Q11: ' + JSON.stringify(r);
}
async function handoff(action, body) {
  if (!selectedConvId) return;
  await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/conversations/' + selectedConvId + '/' + action), { method: 'POST', body: JSON.stringify(body) });
  await refreshAll();
}
async function loadMessages(id) {
  const r = await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/conversations/' + id + '/messages?limit=50'));
  document.getElementById('msgList').textContent = JSON.stringify(r.body, null, 2);
}
async function sendManual() {
  if (!selectedConvId) return alert('Seleccioná una conversación.');
  const text = document.getElementById('manualText').value.trim();
  if (!text) return;
  const r = await api('/_harness/proxy?path=' + encodeURIComponent('/api/v1/tenants/${session.tenantId}/conversations/' + selectedConvId + '/messages'), {
    method: 'POST', body: JSON.stringify({ text })
  });
  if (!r.ok) alert(JSON.stringify(r.body));
  document.getElementById('manualText').value = '';
  await refreshAll();
}
async function captureEvidence() {
  const r = await api('/_harness/evidence', {
    method: 'POST',
    body: JSON.stringify({
      stepId: document.getElementById('stepId').value.trim() || 'SNAPSHOT',
      verdict: document.getElementById('stepVerdict').value,
      note: document.getElementById('stepNote').value.trim(),
      conversationId: selectedConvId
    })
  });
  document.getElementById('evidenceLog').textContent = JSON.stringify(r, null, 2);
}
refreshAll();
setInterval(() => {
  if (document.getElementById('autoRefresh')?.checked) refreshAll();
}, 3000);
</script>
</body>
</html>`;
}

function startServer() {
  mkdirSync(RUNTIME_DIR, { recursive: true });
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(
        req.url ?? "/",
        `http://${HARNESS_HOST}:${HARNESS_PORT}`,
      );
      const session = loadSession();

      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderHtml(session));
        return;
      }

      if (req.method === "GET" && url.pathname === "/_harness/health") {
        sendJson(res, 200, await checkHealth());
        return;
      }

      if (req.method === "GET" && url.pathname === "/_harness/qr-image") {
        const connectionId = url.searchParams.get("connectionId") ?? "";
        if (!/^[0-9a-f-]{36}$/i.test(connectionId) || !WAHA_API_KEY) {
          sendJson(res, 400, { error: "Invalid connectionId or WAHA key" });
          return;
        }
        const sessionName = `agx-${connectionId.replaceAll("-", "").slice(0, 16)}`;
        const qrRes = await fetch(
          `${WAHA_BASE}/api/${encodeURIComponent(sessionName)}/auth/qr`,
          {
            headers: {
              "X-Api-Key": WAHA_API_KEY,
              Accept: "image/png",
            },
          },
        );
        if (!qrRes.ok) {
          sendJson(res, qrRes.status, { error: "WAHA QR image not ready" });
          return;
        }
        const buf = Buffer.from(await qrRes.arrayBuffer());
        res.writeHead(200, {
          "Content-Type": qrRes.headers.get("content-type") ?? "image/png",
          "Cache-Control": "no-store",
        });
        res.end(buf);
        return;
      }

      if (req.method === "POST" && url.pathname === "/_harness/presence") {
        const input = await readJsonBody(req);
        if (!input.conversationId || !WAHA_API_KEY) {
          sendJson(res, 400, {
            error: "conversationId and WAHA_API_KEY required",
          });
          return;
        }
        const convRes = await callApi(
          session,
          "admin",
          "GET",
          `/api/v1/tenants/${session.tenantId}/conversations/${input.conversationId}`,
        );
        const conv = convRes.body;
        if (!convRes.ok || !conv?.connectionId || !conv?.externalSenderId) {
          sendJson(res, 404, { error: "Conversation not found" });
          return;
        }
        const sessionName = `agx-${conv.connectionId.replaceAll("-", "").slice(0, 16)}`;
        const wahaPost = async (path, payload) => {
          const r = await fetch(`${WAHA_BASE}${path}`, {
            method: "POST",
            headers: {
              "X-Api-Key": WAHA_API_KEY,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
          });
          return { ok: r.ok, status: r.status };
        };
        const seen = await wahaPost("/api/sendSeen", {
          session: sessionName,
          chatId: conv.externalSenderId,
        });
        const startTyping = await wahaPost("/api/startTyping", {
          session: sessionName,
          chatId: conv.externalSenderId,
        });
        await new Promise((r) => setTimeout(r, 3000));
        const stopTyping = await wahaPost("/api/stopTyping", {
          session: sessionName,
          chatId: conv.externalSenderId,
        });
        sendJson(res, 200, { seen, startTyping, stopTyping });
        return;
      }

      if (url.pathname === "/_harness/proxy") {
        const targetPath = url.searchParams.get("path") ?? "";
        if (!targetPath.startsWith("/api/v1/")) {
          sendJson(res, 400, { error: "Only /api/v1/* paths are allowed" });
          return;
        }
        const role =
          url.searchParams.get("role") === "staff" ? "staff" : "admin";
        const body = ["POST", "PUT", "PATCH"].includes(req.method ?? "")
          ? await readJsonBody(req)
          : undefined;
        const extraHeaders =
          req.method === "POST" && targetPath.endsWith("/messages")
            ? { "Idempotency-Key": `val-${randomUUID().replaceAll("-", "")}` }
            : {};
        const result = await callApi(
          session,
          role,
          req.method ?? "GET",
          targetPath,
          body,
          extraHeaders,
        );
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/_harness/evidence") {
        const input = await readJsonBody(req);
        const [aiRes, connRes, pubRes, convRes] = await Promise.all([
          callApi(
            session,
            "admin",
            "GET",
            `/api/v1/tenants/${session.tenantId}/settings/ai`,
          ),
          callApi(
            session,
            "admin",
            "GET",
            `/api/v1/tenants/${session.tenantId}/channel-connections`,
          ),
          callApi(
            session,
            "admin",
            "GET",
            `/api/v1/public/businesses/${session.tenantSlug}/whatsapp-links`,
          ),
          callApi(
            session,
            "admin",
            "GET",
            `/api/v1/tenants/${session.tenantId}/conversations?limit=50`,
          ),
        ]);
        const msgRes = input.conversationId
          ? await callApi(
              session,
              "admin",
              "GET",
              `/api/v1/tenants/${session.tenantId}/conversations/${input.conversationId}/messages?limit=100`,
            )
          : { body: { items: [] } };

        const record = sanitizeSnapshot({
          stepId: input.stepId,
          verdict: input.verdict,
          note: input.note,
          aiSettings: aiRes.body,
          connections: connRes.body,
          publicLinks: pubRes.body,
          conversations: convRes.body,
          messages: msgRes.body,
        });

        appendFileSync(EVIDENCE_JSONL, `${JSON.stringify(record)}\n`, "utf8");
        const reportLine = `| ${record.capturedAt} | ${record.stepId} | **${record.verdict}** | ${record.connections.length} conn / ${record.conversations.length} conv / ${record.messages.length} msg | ${record.note.replaceAll("|", "/")} |\n`;
        if (!existsSync(EVIDENCE_REPORT)) {
          writeFileSync(
            EVIDENCE_REPORT,
            `# Evidencia Sanitizada · Validación Manual de Mensajería\n\n| Timestamp (UTC) | Paso | Resultado | Snapshot | Nota |\n|---|---|---|---|---|\n`,
            "utf8",
          );
        }
        appendFileSync(EVIDENCE_REPORT, reportLine, "utf8");
        sendJson(res, 200, {
          saved: true,
          evidencePath: EVIDENCE_JSONL,
          reportPath: EVIDENCE_REPORT,
          record,
        });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  server.listen(HARNESS_PORT, HARNESS_HOST, () => {
    console.log(
      `[validation-harness] Ready at http://${HARNESS_HOST}:${HARNESS_PORT} (API=${API_BASE}, WAHA=${WAHA_BASE})`,
    );
  });
}

if (process.argv.includes("--check-only")) {
  console.log("[validation-harness] Syntax and module check OK.");
} else {
  startServer();
}
