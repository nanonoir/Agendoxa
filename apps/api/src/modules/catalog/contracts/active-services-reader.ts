export const ACTIVE_SERVICES_READER = Symbol('ACTIVE_SERVICES_READER');

export interface ActiveService {
  id: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  /** Exact decimal with two places. */
  price: string;
}

export interface ActiveServicesReader {
  execute(query: {
    readonly tenantId: string;
    readonly resourceIds?: readonly string[];
  }): Promise<ActiveService[]>;
}
