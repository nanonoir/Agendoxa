import type { BookingCatalogNamesReader } from '../../../catalog/contracts/booking-catalog-names-reader.js';
import type { CustomerBookingProfileReader } from '../../contracts/customer-booking-profile.js';
import type {
  OwnBookingsQuery,
  OwnBookingsReader,
} from '../../contracts/own-bookings.js';
import type {
  BookingReadRepository,
  CompletedVisitGroup,
} from '../ports/booking-read-repository.js';

function mostFrequentId(
  groups: readonly CompletedVisitGroup[],
  key: 'serviceId' | 'resourceId',
) {
  const frequencies = new Map<string, { count: number; lastVisitAt: string }>();
  for (const group of groups) {
    const id = group[key];
    const previous = frequencies.get(id);
    frequencies.set(id, {
      count: (previous?.count ?? 0) + group.count,
      lastVisitAt:
        previous && previous.lastVisitAt > group.lastVisitAt
          ? previous.lastVisitAt
          : group.lastVisitAt,
    });
  }
  const [winner] = [...frequencies].sort(
    ([leftId, left], [rightId, right]) =>
      right.count - left.count ||
      right.lastVisitAt.localeCompare(left.lastVisitAt) ||
      leftId.localeCompare(rightId),
  );
  return winner?.[0];
}

export class ReadCustomerBookingProfile implements CustomerBookingProfileReader {
  constructor(
    private readonly bookings: BookingReadRepository,
    private readonly catalog: BookingCatalogNamesReader,
    private readonly ownBookings: OwnBookingsReader,
  ) {}

  async readCustomerBookingProfile(
    query: OwnBookingsQuery,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const resourceIds =
      query.resourceIds ??
      (await this.catalog.listActiveResourceIds(query.tenantId));
    signal?.throwIfAborted();
    const scoped = { ...query, resourceIds };
    const [groups, upcoming] = await Promise.all([
      resourceIds.length === 0
        ? []
        : this.bookings.findCompletedVisitGroups(scoped),
      this.ownBookings.listOwnBookings(scoped, signal),
    ]);
    signal?.throwIfAborted();

    const [latest] = groups;
    if (!latest) {
      return {
        completedCount: 0,
        lastVisitAt: null,
        mostFrequentService: null,
        mostFrequentResource: null,
        upcomingBookings: upcoming.items,
      };
    }

    const serviceId = mostFrequentId(groups, 'serviceId')!;
    const resourceId = mostFrequentId(groups, 'resourceId')!;
    const names = await this.catalog.read(query.tenantId, {
      serviceIds: [serviceId],
      resourceIds: [resourceId],
    });
    signal?.throwIfAborted();
    const serviceName = names.services.get(serviceId);
    const resource = names.resources.get(resourceId);
    if (serviceName === undefined || resource === undefined) {
      throw new Error('Booking catalog reference is missing');
    }

    return {
      completedCount: groups.reduce((total, group) => total + group.count, 0),
      lastVisitAt: new Date(latest.lastVisitAt).toISOString(),
      mostFrequentService: { id: serviceId, name: serviceName },
      mostFrequentResource: {
        id: resourceId,
        name: resource.name,
        kind: resource.kind,
      },
      upcomingBookings: upcoming.items,
    };
  }
}
