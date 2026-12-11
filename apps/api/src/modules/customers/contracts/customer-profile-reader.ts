export const CUSTOMER_PROFILE_READER = Symbol('CUSTOMER_PROFILE_READER');

export interface CustomerProfileReader {
  /** Reads only the profile of a customer verified within the tenant. */
  readCustomerProfile(
    query: { readonly tenantId: string; readonly customerId: string },
    signal?: AbortSignal,
  ): Promise<{
    readonly fullName: string | null;
    readonly createdAt: string;
  } | null>;
}
