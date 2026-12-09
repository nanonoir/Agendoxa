// Public contract of `tenants` (MOD-DM-10): plain types, no Nest or Drizzle.

export interface TenantName {
  tenantId: string;
  name: string;
  slug: string;
}

/** Display only, authorizes nothing. Unknown IDs are absent. */
export interface TenantDirectory {
  findNames(tenantIds: readonly string[]): Promise<TenantName[]>;
}
