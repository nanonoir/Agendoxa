import type { ActiveSlotClaimsReader } from '../../../modules/bookings/contracts/active-slot-claims-reader.js';
import type {
  CalendarAdminService,
  DeleteAvailabilityException,
} from '../../../modules/catalog/application/use-cases/calendar-admin.service.js';
import { ConflictReasonError } from '../../../platform/errors/conflict-reason.js';

export function deleteAvailabilityException(
  calendars: CalendarAdminService,
  claims: ActiveSlotClaimsReader,
): DeleteAvailabilityException {
  return async (scope, context, exceptionId) => {
    const range = await calendars.openingRemovalRange(
      scope,
      context,
      exceptionId,
    );
    if (range && (await claims.listActiveOverlaps(scope, range)).length > 0)
      throw new ConflictReasonError('opening_in_use');
    await calendars.removeException(scope, context, exceptionId);
  };
}
