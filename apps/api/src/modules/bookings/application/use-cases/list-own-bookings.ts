import type { BookingCatalogNamesReader } from '../../../catalog/contracts/booking-catalog-names-reader.js';
import type {
  OwnBooking,
  OwnBookingsQuery,
  OwnBookingsReader,
} from '../../contracts/own-bookings.js';
import type { BookingReadRepository } from '../ports/booking-read-repository.js';

export class ListOwnBookings implements OwnBookingsReader {
  constructor(
    private readonly bookings: BookingReadRepository,
    private readonly catalogNames: BookingCatalogNamesReader,
  ) {}

  async listOwnBookings(query: OwnBookingsQuery, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (query.resourceIds?.length === 0) return { items: [] };

    const rows = await this.bookings.findOwnBookings(
      query,
      new Date(Date.now()),
    );
    signal?.throwIfAborted();
    if (rows.length === 0) return { items: [] };

    const names = await this.catalogNames.read(query.tenantId, {
      serviceIds: [...new Set(rows.map(({ serviceId }) => serviceId))],
      resourceIds: [...new Set(rows.map(({ resourceId }) => resourceId))],
    });
    signal?.throwIfAborted();

    return {
      items: rows.map((row): OwnBooking => {
        const serviceName = names.services.get(row.serviceId);
        const resource = names.resources.get(row.resourceId);
        if (serviceName === undefined || resource === undefined) {
          throw new Error('Booking catalog reference is missing');
        }
        return {
          id: row.id,
          serviceName,
          resourceName: resource.name,
          startAt: row.startAt.toISOString(),
          endAt: row.endAt.toISOString(),
          ...(row.attendeeName?.trim()
            ? { attendeeName: row.attendeeName }
            : {}),
          status: row.status,
        };
      }),
    };
  }
}
