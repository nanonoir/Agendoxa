// Idempotent local validation fixture seeder for Messaging Lane (MSG-03..MSG-07).
// Strictly non-commercial test data only — refuses to execute in production.
// Writes local runtime session credentials ONLY into gitignored `.runtime/session.json`.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const requireFromDatabase = createRequire(
  new URL("../../packages/database/package.json", import.meta.url),
);
const pg = requireFromDatabase("pg");

if (process.env.NODE_ENV === "production") {
  console.error("REFUSED: seed-validation-data.mjs never runs in production.");
  process.exit(1);
}

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://agendoxa:agendoxa_local@127.0.0.1:5432/agendoxa";

const TENANT_SLUG = "agendoxa-validacion-piloto";
const TENANT_B_SLUG = "agendoxa-validacion-aislado-b";
const ADMIN_EMAIL = "admin-validacion@agendoxa.local";
const STAFF_EMAIL = "operador-validacion@agendoxa.local";

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function ensureTenant(client, { name, slug, aiEnabled }) {
  const existing = await client.query(
    "SELECT id FROM tenants WHERE slug = $1 LIMIT 1",
    [slug],
  );
  if (existing.rows[0]) {
    await client.query(
      "UPDATE tenants SET ai_enabled = $2, updated_at = now() WHERE id = $1",
      [existing.rows[0].id, aiEnabled],
    );
    return existing.rows[0].id;
  }
  const id = randomUUID();
  await client.query(
    `INSERT INTO tenants (id, name, slug, timezone, currency, ai_enabled)
     VALUES ($1, $2, $3, 'America/Argentina/Buenos_Aires', 'ARS', $4)`,
    [id, name, slug, aiEnabled],
  );
  return id;
}

async function ensureResource(client, { tenantId, name }) {
  const existing = await client.query(
    "SELECT id FROM resources WHERE tenant_id = $1 AND name = $2 LIMIT 1",
    [tenantId, name],
  );
  if (existing.rows[0]) return existing.rows[0].id;
  const id = randomUUID();
  await client.query(
    `INSERT INTO resources (id, tenant_id, name, kind, is_active)
     VALUES ($1, $2, $3, 'PHYSICAL', true)`,
    [id, tenantId, name],
  );
  return id;
}

async function ensureAdminRole(client, tenantId) {
  const existing = await client.query(
    "SELECT id FROM roles WHERE tenant_id = $1 AND system_key = 'ADMIN' LIMIT 1",
    [tenantId],
  );
  if (existing.rows[0]) return existing.rows[0].id;
  const id = randomUUID();
  await client.query(
    `INSERT INTO roles (id, tenant_id, name, system_key, is_protected, is_active)
     VALUES ($1, $2, 'Administrador Validación', 'ADMIN', true, true)`,
    [id, tenantId],
  );
  return id;
}

async function ensureStaffRole(client, tenantId) {
  const existing = await client.query(
    "SELECT id FROM roles WHERE tenant_id = $1 AND name = 'Operador Conversaciones' LIMIT 1",
    [tenantId],
  );
  let roleId = existing.rows[0]?.id;
  if (!roleId) {
    roleId = randomUUID();
    await client.query(
      `INSERT INTO roles (id, tenant_id, name, is_protected, is_active)
       VALUES ($1, $2, 'Operador Conversaciones', false, true)`,
      [roleId, tenantId],
    );
  }
  const permKeys = [
    "messaging.connections.read",
    "messaging.conversations.read",
    "messaging.conversations.reply",
    "messaging.conversations.handoff",
  ];
  for (const key of permKeys) {
    await client.query(
      `INSERT INTO permissions (id, key, description, is_delegable)
       VALUES ($1, $2, $3, true)
       ON CONFLICT (key) DO NOTHING`,
      [randomUUID(), key, `Validation permission ${key}`],
    );
    const permRow = await client.query(
      "SELECT id FROM permissions WHERE key = $1 LIMIT 1",
      [key],
    );
    await client.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
       VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [tenantId, roleId, permRow.rows[0].id],
    );
  }
  return roleId;
}

async function ensureUserAndSession(
  client,
  { email, fullName, tenantId, roleId },
) {
  const existingUser = await client.query(
    "SELECT id FROM users WHERE email = $1 LIMIT 1",
    [email],
  );
  let userId = existingUser.rows[0]?.id;
  if (!userId) {
    userId = randomUUID();
    await client.query(
      `INSERT INTO users (id, email, full_name, status)
       VALUES ($1, $2, $3, 'ACTIVE')`,
      [userId, email, fullName],
    );
  }
  await client.query(
    `INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, status)
     VALUES ($1, $2, $3, $4, 'ACTIVE')
     ON CONFLICT (tenant_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id, status = 'ACTIVE'`,
    [randomUUID(), tenantId, userId, roleId],
  );

  const sessionToken = randomBytes(32).toString("base64url");
  const csrfToken = randomBytes(32).toString("base64url");
  const issuedAt = new Date();
  const expiresAt = new Date(issuedAt.getTime() + 24 * 60 * 60 * 1000);

  await client.query(
    `INSERT INTO user_sessions (token_digest, user_id, csrf_token, issued_at, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [sha256Hex(sessionToken), userId, csrfToken, issuedAt, expiresAt],
  );

  return {
    userId,
    sessionToken,
    csrfToken,
    expiresAt: expiresAt.toISOString(),
  };
}

async function main() {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const tenantId = await ensureTenant(client, {
      name: "Agendoxa Validación Piloto",
      slug: TENANT_SLUG,
      aiEnabled: true,
    });
    const tenantBId = await ensureTenant(client, {
      name: "Tenant Aislado B",
      slug: TENANT_B_SLUG,
      aiEnabled: true,
    });
    const resource1Id = await ensureResource(client, {
      tenantId,
      name: "Sillón 1 (Prueba)",
    });
    const resource2Id = await ensureResource(client, {
      tenantId,
      name: "Sillón 2 (Prueba)",
    });

    const adminRoleId = await ensureAdminRole(client, tenantId);
    const staffRoleId = await ensureStaffRole(client, tenantId);
    const adminSession = await ensureUserAndSession(client, {
      email: ADMIN_EMAIL,
      fullName: "Admin Validación",
      tenantId,
      roleId: adminRoleId,
    });
    const staffSession = await ensureUserAndSession(client, {
      email: STAFF_EMAIL,
      fullName: "Operador Validación",
      tenantId,
      roleId: staffRoleId,
    });

    const runtimeDir = resolve(
      dirname(fileURLToPath(import.meta.url)),
      ".runtime",
    );
    mkdirSync(runtimeDir, { recursive: true });
    const statePath = resolve(runtimeDir, "session.json");
    const state = {
      generatedAt: new Date().toISOString(),
      tenantId,
      tenantSlug: TENANT_SLUG,
      isolatedTenantId: tenantBId,
      resources: [
        { id: resource1Id, name: "Sillón 1 (Prueba)" },
        { id: resource2Id, name: "Sillón 2 (Prueba)" },
      ],
      cookieName: process.env.SESSION_COOKIE_NAME ?? "agendoxa_session",
      allowedOrigin: process.env.CRM_ALLOWED_ORIGIN ?? "http://127.0.0.1:3200",
      admin: {
        email: ADMIN_EMAIL,
        sessionToken: adminSession.sessionToken,
        csrfToken: adminSession.csrfToken,
        expiresAt: adminSession.expiresAt,
      },
      staff: {
        email: STAFF_EMAIL,
        sessionToken: staffSession.sessionToken,
        csrfToken: staffSession.csrfToken,
        expiresAt: staffSession.expiresAt,
      },
    };
    writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
    console.log(
      JSON.stringify({
        ok: true,
        tenantId,
        tenantSlug: TENANT_SLUG,
        isolatedTenantId: tenantBId,
        resourcesCount: state.resources.length,
        statePath,
      }),
    );
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Failed to seed validation fixtures:", err.message);
  process.exit(1);
});
