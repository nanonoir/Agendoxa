// Local F7 stack of the functional pilot (SPEC-08 groundwork, PRD D11/D17).
// Never used in production: NODE_ENV=development, loopback ports only.
//
//   F7_DATABASE_URL=postgres://<superuser>@127.0.0.1:5432/postgres \
//     node scripts/f7-local-stack.mjs setup|waha|api|waha-stop|drop
//
// setup     creates (once) the database `agendoxa_f7`, applies the versioned
//           migrations and the pg-boss schema, and provisions a local
//           business with slug `onflowlabs` (demo catalog, calendars and
//           policy without deposit) plus an Admin, an evaluator with every
//           delegable permission, a role without WhatsApp access and a
//           second business. Credentials are random and kept only in the
//           private state file outside the repository.
// waha      starts the WAHA image pinned in infra/production (GOWS) on
//           loopback, with a named volume so a linked session survives
//           container restarts.
// api       runs the built API (dist/main.js) in the foreground with jobs,
//           Messaging, WAHA and the agent (Groq + PostgreSQL checkpoints when
//           GROQ_API_KEY is set; the agent is gated to the local business by
//           AGENT_SYNTHETIC_TENANT_IDS). GROQ_API_KEY comes from the caller's
//           environment and is never written anywhere.
// waha-stop stops WAHA keeping its volume; drop removes database, container,
//           volume and state.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const DATABASE = 'agendoxa_f7';
const SLUG = 'onflowlabs';
const API_PORT = Number(process.env.F7_API_PORT ?? 3501);
const WEB_ORIGIN = process.env.F7_WEB_ORIGIN ?? 'http://127.0.0.1:3510';
const WAHA_IMAGE =
  'devlikeapro/waha@sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76';
const WAHA_CONTAINER = 'agx-f7-waha';
const WAHA_VOLUME = 'agx-f7-waha-sessions';
const WAHA_PORT = 3580;
const AGENT_ROLE = 'agx_f7_agent';
const stateDir =
  process.env.F7_STATE_DIR ??
  path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'agendoxa-f7');
const stateFile = path.join(stateDir, 'stack.json');
const apiDir = fileURLToPath(new URL('..', import.meta.url));

const adminUrl = process.env.F7_DATABASE_URL ?? '';
if (!adminUrl) throw new Error('F7_DATABASE_URL is required.');
const dbUrl = new URL(adminUrl);
dbUrl.pathname = `/${DATABASE}`;
const docker = (args) => spawnSync('docker', args, { stdio: 'ignore' }).status;
const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));

async function setup() {
  if (existsSync(stateFile)) {
    console.log('F7 stack already set up; state kept.');
    return;
  }
  const server = new pg.Client({ connectionString: adminUrl });
  await server.connect();
  const exists = await server.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [DATABASE],
  );
  if (exists.rowCount)
    throw new Error(`${DATABASE} exists without state; run drop first.`);
  await server.query(`CREATE DATABASE "${DATABASE}"`);
  // Checkpoints run as a separate unprivileged role, as in production.
  const agentPassword = randomBytes(18).toString('hex');
  await server.query(`DROP ROLE IF EXISTS ${AGENT_ROLE}`);
  await server.query(
    `CREATE ROLE ${AGENT_ROLE} LOGIN PASSWORD '${agentPassword}'`,
  );
  await server.query(
    `GRANT CONNECT ON DATABASE "${DATABASE}" TO ${AGENT_ROLE}`,
  );
  await server.end();

  const pool = new pg.Pool({ connectionString: dbUrl.toString(), max: 2 });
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
  const business = async (id, slug, name) => {
    await q(
      "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $3, 'America/Argentina/Buenos_Aires', 'ARS')",
      [id, name, slug],
    );
    const [{ id: role }] = await q(
      "INSERT INTO roles (tenant_id, name, system_key, is_protected) VALUES ($1, 'Admin', 'ADMIN', true) RETURNING id",
      [id],
    );
    return role;
  };
  const person = async (tenant, role, email) => {
    const [{ id: userId }] = await q(
      'INSERT INTO users (email, full_name, credential_ref) VALUES ($1, $1, $2) RETURNING id',
      [email, hash],
    );
    await q(
      'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3)',
      [tenant, userId, role],
    );
  };
  const adminRole = await business(tenantId, SLUG, 'Onflowlabs');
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
  await person(tenantId, adminRole, 'admin@f7.local.test');
  await person(tenantId, evaluatorRole, 'evaluador@f7.local.test');
  await person(tenantId, plainRole, 'agenda@f7.local.test');
  await person(
    otherTenantId,
    await business(otherTenantId, 'f7-otro', 'Otro negocio'),
    'otro@f7.local.test',
  );

  const { provisionDemoTenant } = await import('@agendoxa/database');
  await provisionDemoTenant(pool, { slug: SLUG });
  await pool.end();

  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    stateFile,
    JSON.stringify({
      tenantId,
      otherTenantId,
      password,
      wahaKey: randomBytes(32).toString('hex'),
      credentialsKey: randomBytes(32).toString('hex'),
      agentPassword,
    }),
    { mode: 0o600 },
  );

  const jobs = spawnSync(
    process.execPath,
    ['dist/platform/jobs/pg-boss-migrate.cli.js'],
    {
      cwd: apiDir,
      stdio: 'inherit',
      env: { ...baseEnv(), PGBOSS_DATABASE_URL: dbUrl.toString() },
    },
  );
  if (jobs.status !== 0) throw new Error('pg-boss migration failed');
  const checkpoints = spawnSync(
    process.execPath,
    ['dist/modules/agent/infrastructure/checkpoints/provision-cli.js'],
    {
      cwd: apiDir,
      stdio: 'inherit',
      env: {
        ...baseEnv(),
        AGENT_CHECKPOINT_PROVISION_URL: dbUrl.toString(),
        AGENT_CHECKPOINT_RUNTIME_ROLE: AGENT_ROLE,
      },
    },
  );
  if (checkpoints.status !== 0)
    throw new Error('Checkpoint provisioning failed');
  console.log(`F7 stack set up. State: ${stateFile}`);
}

function agentUrl(password) {
  const url = new URL(dbUrl);
  url.username = AGENT_ROLE;
  url.password = password;
  return url.toString();
}

function baseEnv() {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    NODE_ENV: 'development',
    DATABASE_URL: dbUrl.toString(),
  };
}

async function waha() {
  const { wahaKey } = readState();
  docker(['rm', '-f', WAHA_CONTAINER]);
  const status = docker([
    'run',
    '-d',
    '--name',
    WAHA_CONTAINER,
    '-p',
    `127.0.0.1:${WAHA_PORT}:3000`,
    '--add-host',
    'host.docker.internal:host-gateway',
    '-v',
    `${WAHA_VOLUME}:/app/.sessions`,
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
  ]);
  if (status !== 0) throw new Error('Could not start WAHA');
  for (let i = 0; i < 90; i++) {
    const ok = await fetch(`http://127.0.0.1:${WAHA_PORT}/ping`)
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) return console.log('WAHA ready.');
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('WAHA did not become ready');
}

function api() {
  const state = readState();
  const groq = process.env.GROQ_API_KEY?.trim();
  const api = spawn(process.execPath, ['dist/main.js'], {
    cwd: apiDir,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...baseEnv(),
      PORT: String(API_PORT),
      IDENTITY_HTTP_ENABLED: 'true',
      IDENTITY_COOKIE_PROFILE: 'http',
      IDENTITY_PUBLIC_ORIGIN: WEB_ORIGIN,
      CRM_ALLOWED_ORIGIN: WEB_ORIGIN,
      JOBS_ENABLED: 'true',
      // Conversational cancel/reschedule (SPEC-06); off unless the caller opts in.
      AGENT_BOOKING_CHANGES_ENABLED:
        process.env.AGENT_BOOKING_CHANGES_ENABLED === 'true' ? 'true' : 'false',
      MESSAGING_CREDENTIALS_KEY: state.credentialsKey,
      WAHA_BASE_URL: `http://127.0.0.1:${WAHA_PORT}`,
      WAHA_API_KEY: state.wahaKey,
      WAHA_WEBHOOK_CALLBACK_URL: `http://host.docker.internal:${API_PORT}/api/v1/webhooks/waha`,
      ...(groq
        ? {
            AGENT_PROVIDER: 'groq',
            AGENT_MODEL: 'openai/gpt-oss-20b',
            AGENT_PROFILE: 'dialogue',
            AGENT_REASONING_EFFORT: 'low',
            GROQ_API_KEY: groq,
            AGENT_SYNTHETIC_TENANT_IDS: state.tenantId,
            AGENT_CHECKPOINT_DATABASE_URL: agentUrl(state.agentPassword),
          }
        : { AGENT_PROVIDER: 'fake' }),
    },
  });
  const stop = () => api.kill();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  api.on('exit', (code) => process.exit(code ?? 0));
}

async function drop() {
  docker(['rm', '-f', WAHA_CONTAINER]);
  docker(['volume', 'rm', WAHA_VOLUME]);
  const server = new pg.Client({ connectionString: adminUrl });
  await server.connect();
  await server.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
  await server.query(`DROP ROLE IF EXISTS ${AGENT_ROLE}`);
  await server.end();
  rmSync(stateDir, { recursive: true, force: true });
}

const command = process.argv[2];
if (command === 'setup') await setup();
else if (command === 'waha') await waha();
else if (command === 'waha-stop') docker(['stop', WAHA_CONTAINER]);
else if (command === 'api') api();
else if (command === 'drop') await drop();
else throw new Error('Use setup, waha, waha-stop, api or drop.');
