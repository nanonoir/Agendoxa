import {
  CentralizedCustomerToolExecutor,
  type CustomerToolExecutor,
} from '../../../src/modules/agent/tools/index.js';
import { FakeCustomerAuthorityResolver } from '../../doubles/agent-authority.double.js';
import { FakeBookingMutationEnvironment } from '../../doubles/agent-mutation-facades.double.js';
import {
  FakeAvailabilityReadPort,
  FakeBusinessInformationReadPort,
  FakeOwnBookingsReadPort,
  FakeServiceCatalogReadPort,
} from '../../doubles/agent-read-facades.double.js';

/** Fictitious data only. Anything marked SENTINEL must never be exposed. */
export const IDS = {
  tenant: '11111111-1111-4111-8111-111111111111',
  foreignTenant: '11111111-1111-4111-8111-111111111112',
  general: '33333333-3333-4333-8333-333333333331',
  restricted: '33333333-3333-4333-8333-333333333332',
  conversation: '44444444-4444-4444-8444-444444444441',
  owner: '55555555-5555-4555-8555-555555555551',
  other: '55555555-5555-4555-8555-555555555552',
  message: '66666666-6666-4666-8666-666666666661',
  resource1: '88888888-8888-4888-8888-888888888881',
  resource2: '88888888-8888-4888-8888-888888888882',
  freeService: '99999999-9999-4999-8999-999999999991',
  depositService: '99999999-9999-4999-8999-999999999992',
  colorService: '99999999-9999-4999-8999-999999999993',
  booking: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  otherBooking: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  foreignBooking: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
} as const;

export const WORLD_NOW = '2026-12-10T10:00:00Z';
export const BOOKING_START = '2026-12-11T14:00:00Z';
export const FREE_START = '2026-12-12T12:00:00Z';

export interface World {
  readonly env: FakeBookingMutationEnvironment;
  readonly authority: FakeCustomerAuthorityResolver;
  readonly tools: CustomerToolExecutor;
}

export function createWorld(): World {
  const { tenant, foreignTenant, owner, other, resource1, resource2 } = IDS;
  const authority = new FakeCustomerAuthorityResolver(
    (
      [
        [IDS.general, { kind: 'GENERAL' }],
        [IDS.restricted, { kind: 'RESTRICTED', resourceIds: [resource1] }],
      ] as const
    ).map(([connectionId, scope]) => ({
      tenantId: tenant,
      connectionId,
      scope,
      activeRequesters: [owner, other],
    })),
  );

  const env = new FakeBookingMutationEnvironment(WORLD_NOW);
  env.setResourceName(resource1, 'Martin');
  env.setResourceName(resource2, 'Sofia');
  const service = {
    tenantId: tenant,
    durationMinutes: 30,
    price: '8000.00',
    requiredDeposit: '0.00',
    compatibleResourceIds: [resource1, resource2],
  };
  env.addService({ ...service, id: IDS.freeService, name: 'Corte' });
  env.addService({
    ...service,
    id: IDS.depositService,
    name: 'Color con sena',
    requiredDeposit: '3000.00',
    compatibleResourceIds: [resource1],
  });

  const booking = {
    tenantId: tenant,
    requesterId: owner,
    serviceId: IDS.freeService,
    serviceName: 'Corte',
    resourceId: resource1,
    resourceName: 'Martin',
    status: 'CONFIRMED' as const,
    requiredDeposit: '0.00',
    price: '8000.00',
    rescheduleCount: 0,
    maxReschedules: 2,
    lateNoticeMs: 10 * 60 * 60_000,
    startAt: BOOKING_START,
    endAt: '2026-12-11T14:30:00Z',
  };
  const bookings = [
    { ...booking, id: IDS.booking },
    {
      ...booking,
      id: IDS.otherBooking,
      requesterId: other,
      serviceName: 'SENTINEL-otro-cliente',
      startAt: '2026-12-11T15:00:00Z',
      endAt: '2026-12-11T15:30:00Z',
    },
    {
      ...booking,
      id: IDS.foreignBooking,
      tenantId: foreignTenant,
      serviceName: 'SENTINEL-otro-tenant',
    },
  ];
  for (const entry of bookings) env.addBooking(entry);

  const catalog = {
    tenantId: tenant,
    durationMinutes: 30,
    price: '8000.00',
    active: true,
    staffOnlyNotes: 'SENTINEL-nota-interna',
  };
  const slot = {
    tenantId: tenant,
    serviceId: IDS.freeService,
    price: '8000.00',
    startAt: FREE_START,
    endAt: '2026-12-12T12:30:00Z',
    internalNote: 'SENTINEL-nota-agenda',
  };
  const tools = new CentralizedCustomerToolExecutor({
    authority,
    ports: {
      businessInformation: new FakeBusinessInformationReadPort([
        {
          tenantId: tenant,
          name: 'Peluqueria Ficticia',
          timezone: 'America/Argentina/Buenos_Aires',
          informationalHours: ['Lun-Vie 9-18'],
          providerSecret: 'SENTINEL-secreto',
        },
      ]),
      serviceCatalog: new FakeServiceCatalogReadPort([
        {
          ...catalog,
          id: IDS.freeService,
          name: 'Corte',
          compatibleResourceIds: [resource1],
        },
        {
          ...catalog,
          id: IDS.colorService,
          name: 'SENTINEL-fuera-de-alcance',
          compatibleResourceIds: [resource2],
        },
        {
          ...catalog,
          id: IDS.depositService,
          tenantId: foreignTenant,
          name: 'SENTINEL-catalogo-ajeno',
          compatibleResourceIds: [resource1],
        },
      ]),
      availability: new FakeAvailabilityReadPort([
        { ...slot, resourceId: resource1 },
        { ...slot, resourceId: resource2 },
        { ...slot, resourceId: resource1, tenantId: foreignTenant },
      ]),
      ownBookings: new FakeOwnBookingsReadPort(bookings),
      ...env.asPorts(),
    },
  });
  return { env, authority, tools };
}
