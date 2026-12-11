import type { WeeklyHours } from '@agendoxa/shared';

/**
 * Public regular weekly hours of a tenant: only the `TENANT` base calendar's
 * weekly rules. Not resource windows, exceptions, occupancy or policy.
 */
export interface PublicRegularHoursSource {
  findRegularHours(tenantId: string): Promise<WeeklyHours[]>;
}

export const PUBLIC_REGULAR_HOURS_SOURCE = Symbol(
  'PUBLIC_REGULAR_HOURS_SOURCE',
);
