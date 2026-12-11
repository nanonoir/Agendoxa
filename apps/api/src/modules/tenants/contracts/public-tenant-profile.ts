// Public contract of `tenants` (MOD-DM-10): plain types and a DI token, with
// no Nest or Drizzle imports.

/**
 * The allowlisted base of the public landing profile that `tenants` owns
 * (CON-02 §7.2). It never carries currency, settings, AI state or any other
 * tenant column. Location is not stored yet (API-Q-01), so it is not here.
 */
export interface PublicTenantBase {
  tenantId: string;
  name: string;
  slug: string;
  timezone: string;
  branding: string | null;
}

export interface PublicTenantProfileReader {
  /** Display only, authorizes nothing. Null when no tenant has that slug. */
  findBaseBySlug(slug: string): Promise<PublicTenantBase | null>;
}

export const PUBLIC_TENANT_PROFILE_READER = Symbol(
  'PUBLIC_TENANT_PROFILE_READER',
);
