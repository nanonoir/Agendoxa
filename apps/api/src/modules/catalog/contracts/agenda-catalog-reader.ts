import type { AgendaException, Calendar, Resource } from '@agendoxa/shared';

export const AGENDA_CATALOG_READER = Symbol('AGENDA_CATALOG_READER');

export interface AgendaCatalogReader {
  listResources(
    tenantId: string,
    includeInactive: boolean,
    resourceIds?: readonly string[],
  ): Promise<Resource[]>;
  listCalendars(tenantId: string): Promise<Calendar[]>;
  listAgendaExceptions(
    tenantId: string,
    selection: { from: Date; to: Date; resourceIds: readonly string[] },
  ): Promise<AgendaException[]>;
}
