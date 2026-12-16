// Local stack for the web's real-API browser tests (functional pilot SPEC-02).
// Started by apps/web/playwright.real.config.ts; never used in production.
//
//   E2E_DATABASE_URL=postgres://.../<name>_test node scripts/e2e-web-stack.mjs
//
// Creates a uniquely named child database on that server, applies the
// versioned migrations, seeds one synthetic business (Admin, evaluator with
// every delegable permission, a role without WhatsApp access, one resource)
// and a second business, writes their ids to E2E_STACK_FILE and runs the
// built API (dist/main.js) with durable jobs in the foreground on
// E2E_API_PORT. It also seeds synthetic conversations (SPEC-07). With
// E2E_WAHA=1 it starts the WAHA image pinned in infra/production on
// loopback, so the QR comes from a real, never linked, WAHA session;
// otherwise a loopback stand-in accepts only `sendText`, records it next to
// the stack file, and answers 503 to everything else.
// Passwords are synthetic and random per run; nothing is printed.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const adminUrl = process.env.E2E_DATABASE_URL ?? '';
if (!adminUrl || !new URL(adminUrl).pathname.endsWith('_test'))
  throw new Error('E2E_DATABASE_URL must point to a database ending in _test.');
const apiPort = Number(process.env.E2E_API_PORT ?? 3401);
const webOrigin = process.env.E2E_WEB_ORIGIN ?? 'http://127.0.0.1:3410';
const stackFile = process.env.E2E_STACK_FILE;
if (!stackFile) throw new Error('E2E_STACK_FILE is required.');
const withWaha = process.env.E2E_WAHA === '1';
const WAHA_IMAGE =
  'devlikeapro/waha@sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76';
const WAHA_CONTAINER = 'agx-e2e-web-waha';
const WAHA_PORT = Number(process.env.E2E_WAHA_PORT ?? 3480);
const sendsFile = path.join(path.dirname(stackFile), '.real-sends.json');

if (process.argv.includes('--drop')) {
  // Teardown: the child database named in the stack file and WAHA.
  spawnSync('docker', ['rm', '-f', WAHA_CONTAINER], { stdio: 'ignore' });
  const { readFileSync, existsSync } = await import('node:fs');
  if (existsSync(stackFile)) {
    const { databaseName } = JSON.parse(readFileSync(stackFile, 'utf8'));
    if (/^agendoxa_e2e_web_[0-9a-f]{32}$/.test(databaseName)) {
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      await client.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
      await client.end();
    }
  }
  process.exit(0);
}

const databaseName = `agendoxa_e2e_web_${randomUUID().replaceAll('-', '')}`;
const childUrl = new URL(adminUrl);
childUrl.pathname = `/${databaseName}`;

const server = new pg.Pool({ connectionString: adminUrl, max: 1 });
await server.query(`CREATE DATABASE "${databaseName}"`);
const pool = new pg.Pool({ connectionString: childUrl.toString(), max: 2 });
await migrate(drizzle(pool), {
  migrationsFolder: fileURLToPath(
    new URL('../../../packages/database/drizzle', import.meta.url),
  ),
});

const q = async (text, values = []) => (await pool.query(text, values)).rows;
const tenantId = randomUUID();
const otherTenantId = randomUUID();
const password = randomBytes(18).toString('base64url');
const hash = await bcrypt.hash(password, 12);

async function business(id, slug) {
  await q(
    "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'America/Argentina/Buenos_Aires', 'ARS')",
    [id, slug],
  );
  const [{ id: adminRole }] = await q(
    "INSERT INTO roles (tenant_id, name, system_key, is_protected) VALUES ($1, 'Admin', 'ADMIN', true) RETURNING id",
    [id],
  );
  return adminRole;
}
async function person(tenant, role, email) {
  const [{ id: userId }] = await q(
    'INSERT INTO users (email, full_name, credential_ref) VALUES ($1, $1, $2) RETURNING id',
    [email, hash],
  );
  await q(
    'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3)',
    [tenant, userId, role],
  );
}

const adminRole = await business(tenantId, 'e2e-pilot');
const [{ id: evaluatorRole }] = await q(
  "INSERT INTO roles (tenant_id, name) VALUES ($1, 'Evaluador') RETURNING id",
  [tenantId],
);
await q(
  'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE is_delegable',
  [tenantId, evaluatorRole],
);
const [{ id: plainRole }] = await q(
  "INSERT INTO roles (tenant_id, name) VALUES ($1, 'Agenda') RETURNING id",
  [tenantId],
);
await q(
  "INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = 'schedule.view'",
  [tenantId, plainRole],
);
await q(
  "INSERT INTO resources (tenant_id, name, kind) VALUES ($1, 'Silla 1', 'PHYSICAL')",
  [tenantId],
);
await person(tenantId, adminRole, 'admin@e2e.test');
await person(tenantId, evaluatorRole, 'evaluador@e2e.test');
await person(tenantId, plainRole, 'agenda@e2e.test');
await person(
  otherTenantId,
  await business(otherTenantId, 'e2e-otro'),
  'otro@e2e.test',
);

/** One connected line with one conversation and its messages. */
async function conversation({ line, number, sender, phone, control, texts }) {
  const [{ id: connectionId }] = await q(
    `INSERT INTO channel_connections (tenant_id, label, provider, provider_instance_key,
       phone_number, scope_kind, lifecycle, connection_status, webhook_credential_ref)
     VALUES ($1, $2, 'WAHA', $3, $4, 'GENERAL', 'ACTIVE', 'CONNECTED', $3) RETURNING id`,
    [tenantId, line.label, line.session, number],
  );
  const [{ id: identityId }] = await q(
    `INSERT INTO channel_external_identities (tenant_id, connection_id, provider,
       external_sender_id, verified_phone_e164) VALUES ($1, $2, 'WAHA', $3, $4) RETURNING id`,
    [tenantId, connectionId, sender, phone],
  );
  const [{ id: conversationId }] = await q(
    `INSERT INTO conversations (tenant_id, connection_id, external_identity_id,
       external_sender_id, control_mode, handoff_kind, handoff_expires_at, last_message_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING id`,
    [
      tenantId,
      connectionId,
      identityId,
      sender,
      control ? 'HUMAN' : 'AI',
      control ? 'TIMED' : 'NONE',
      control ? new Date(Date.now() + 3_600_000) : null,
    ],
  );
  for (const [index, { author, body }] of texts.entries()) {
    const at = new Date(Date.now() - (texts.length - index) * 60_000);
    const customer = author === 'CUSTOMER';
    await q(
      `INSERT INTO messages (tenant_id, connection_id, conversation_id, direction,
         author_kind, technical_origin, authorship_evidence, provider_message_id,
         content_kind, body, received_at, timeliness_instant, timeliness_basis, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'TEXT', $9, $10, $10, 'RECEIVED_AT', $10)`,
      [
        tenantId,
        connectionId,
        conversationId,
        customer ? 'INBOUND' : 'OUTBOUND',
        author,
        customer ? 'customer_inbound' : 'phone_app',
        customer
          ? 'customer_inbound_signal'
          : 'provider_confirmed_native_human',
        `e2e-${randomUUID()}`,
        body,
        at,
      ],
    );
  }
  return conversationId;
}

const conversations = {
  ai: await conversation({
    line: { label: 'Línea turnos', session: 'e2e-line-turnos' },
    number: '+5491100000011',
    sender: '1111@lid',
    phone: '+5491155550011',
    control: false,
    texts: [{ author: 'CUSTOMER', body: 'Hola, quiero un turno' }],
  }),
  disabled: await conversation({
    line: { label: 'Línea cambios', session: 'e2e-line-cambios' },
    number: '+5491100000013',
    sender: '3333@lid',
    phone: '+5491155550033',
    control: true,
    texts: [{ author: 'CUSTOMER', body: 'Quiero mover mi turno' }],
  }),
  phone: await conversation({
    line: { label: 'Línea local', session: 'e2e-line-local' },
    number: '+5491100000012',
    sender: '2222@lid',
    phone: '+5491155550022',
    control: true,
    texts: [
      { author: 'CUSTOMER', body: 'Llego tarde' },
      { author: 'HUMAN', body: 'Dale, te esperamos' },
    ],
  }),
};
await q(
  'UPDATE conversations SET escalation_reason = $1 WHERE tenant_id = $2 AND id = $3',
  ['BOOKING_CHANGES_DISABLED', tenantId, conversations.disabled],
);
await pool.end();
await server.end();

mkdirSync(path.dirname(stackFile), { recursive: true });
writeFileSync(
  stackFile,
  JSON.stringify({
    databaseName,
    tenantId,
    otherTenantId,
    password,
    conversations,
  }),
  { mode: 0o600 },
);
writeFileSync(sendsFile, '[]');

const apiRoot = fileURLToPath(new URL('..', import.meta.url));
const jobs = spawnSync(
  process.execPath,
  ['dist/platform/jobs/pg-boss-migrate.cli.js'],
  {
    cwd: apiRoot,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      NODE_ENV: 'test',
      PGBOSS_DATABASE_URL: childUrl.toString(),
    },
  },
);
if (jobs.status !== 0) throw new Error('pg-boss migration failed');

const wahaKey = randomBytes(32).toString('hex');
if (withWaha) {
  spawnSync('docker', ['rm', '-f', WAHA_CONTAINER], { stdio: 'ignore' });
  const started = spawnSync(
    'docker',
    [
      'run',
      '-d',
      '--name',
      WAHA_CONTAINER,
      '-p',
      `127.0.0.1:${WAHA_PORT}:3000`,
      '--add-host',
      'host.docker.internal:host-gateway',
      '-e',
      `WAHA_API_KEY=sha512:${createHash('sha512').update(wahaKey).digest('hex')}`,
      '-e',
      'WHATSAPP_DEFAULT_ENGINE=GOWS',
      '-e',
      'WAHA_DASHBOARD_ENABLED=false',
      '-e',
      'WHATSAPP_SWAGGER_ENABLED=false',
      '-e',
      'WAHA_APPS_ENABLED=false',
      WAHA_IMAGE,
    ],
    { stdio: 'ignore' },
  );
  if (started.status !== 0) throw new Error('Could not start WAHA');
  for (let i = 0; i < 90; i++) {
    const ok = await fetch(`http://127.0.0.1:${WAHA_PORT}/ping`)
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
} else {
  const sends = [];
  createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => (raw += chunk));
    request.on('end', () => {
      if (request.url !== '/api/sendText') {
        response.writeHead(503).end();
        return;
      }
      const { session, chatId, text } = JSON.parse(raw);
      sends.push({ session, chatId, text });
      writeFileSync(sendsFile, JSON.stringify(sends));
      // A server error after submission leaves the outcome unknown.
      if (text.includes('incierto')) {
        response.writeHead(500).end();
        return;
      }
      response
        .writeHead(201, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ id: `true_${chatId}_${sends.length}` }));
    });
  }).listen(WAHA_PORT, '127.0.0.1');
}

const api = spawn(process.execPath, ['dist/main.js'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    NODE_ENV: 'test',
    PORT: String(apiPort),
    DATABASE_URL: childUrl.toString(),
    IDENTITY_HTTP_ENABLED: 'true',
    IDENTITY_COOKIE_PROFILE: 'http',
    IDENTITY_PUBLIC_ORIGIN: webOrigin,
    CRM_ALLOWED_ORIGIN: webOrigin,
    MESSAGING_CREDENTIALS_KEY: randomBytes(32).toString('hex'),
    JOBS_ENABLED: 'true',
    WAHA_BASE_URL: `http://127.0.0.1:${WAHA_PORT}`,
    WAHA_API_KEY: wahaKey,
    WAHA_WEBHOOK_CALLBACK_URL: `http://host.docker.internal:${apiPort}/api/v1/webhooks/waha`,
  },
});
const stop = () => api.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
api.on('exit', (code) => process.exit(code ?? 0));
