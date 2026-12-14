import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { ACCOUNTS, DemoTenantError } from './demo-tenant.js';
import { permissions } from './schema/index.js';

// Last step of the production launcher (docs/references/demo-tenant.md): the
// evaluator signs in through the API and must hold exactly the delegable
// permissions. Errors carry a status or a permission key, never the password,
// the cookie or the CSRF token.

export interface DemoEvaluatorCheck {
  slug: string;
  /** Base URL of the API, without `/api/v1`. */
  apiUrl: string;
  /** The API's IDENTITY_PUBLIC_ORIGIN: sign-in and sign-out require it. */
  origin: string;
  password: string;
  fetch?: typeof fetch;
}

interface SignedIn {
  csrfToken: string;
  memberships: { tenantId: string; tenantSlug: string; roleName: string }[];
}

interface TenantContext {
  role: { name: string; systemKey: string | null };
  permissions: string[];
}

export async function verifyDemoEvaluator(
  pool: pg.Pool,
  {
    slug,
    apiUrl,
    origin,
    password,
    fetch: send = globalThis.fetch,
  }: DemoEvaluatorCheck,
): Promise<{ role: string; permissions: number }> {
  const account = ACCOUNTS[1];
  if (!apiUrl || !origin || !password)
    throw new DemoTenantError(
      'The verification needs the API URL, its public origin and the evaluator password.',
    );
  const request = async (
    path: string,
    init: RequestInit,
  ): Promise<Response> => {
    try {
      return await send(`${apiUrl}/api/v1${path}`, {
        ...init,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new DemoTenantError(`The API did not answer ${path}.`);
    }
  };

  const signIn = await request('/session', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: account.email, password }),
  });
  if (signIn.status !== 200)
    throw new DemoTenantError(
      `The evaluator sign-in returned HTTP ${signIn.status}.`,
    );
  const session = (await signIn.json()) as SignedIn;
  const cookie = signIn.headers.get('set-cookie')?.split(';')[0] ?? '';
  try {
    const membership = session.memberships.find(
      (item) => item.tenantSlug === slug,
    );
    if (!membership)
      throw new DemoTenantError(`The evaluator has no access to "${slug}".`);
    const me = await request(`/tenants/${membership.tenantId}/me`, {
      headers: { cookie },
    });
    if (me.status !== 200)
      throw new DemoTenantError(
        `The evaluator context returned HTTP ${me.status}.`,
      );
    const context = (await me.json()) as TenantContext;
    if (context.role.name !== account.role || context.role.systemKey !== null)
      throw new DemoTenantError(
        `The evaluator does not have the "${account.role}" role.`,
      );
    const delegable = (
      await drizzle(pool)
        .select({ key: permissions.key })
        .from(permissions)
        .where(eq(permissions.isDelegable, true))
        .orderBy(asc(permissions.key))
    ).map(({ key }) => key);
    const granted = new Set(context.permissions);
    const missing = delegable.filter((key) => !granted.has(key));
    const extra = [...granted].filter((key) => !delegable.includes(key));
    if (missing.length > 0 || extra.length > 0)
      throw new DemoTenantError(
        `The evaluator permissions differ: missing ${missing.join(', ') || 'none'}; extra ${extra.join(', ') || 'none'}.`,
      );
    return { role: context.role.name, permissions: delegable.length };
  } finally {
    // Best effort: the check's own result matters more than this cleanup.
    await request('/session', {
      method: 'DELETE',
      headers: { origin, cookie, 'x-csrf-token': session.csrfToken },
    }).catch(() => undefined);
  }
}
