import { NotFoundException } from '@nestjs/common';
import { BookingChangeError } from '../../../../modules/bookings/contracts/booking-change-error.js';
import { BookingSelectionError } from '../../../../modules/bookings/contracts/crm-booking-occupancy.js';
import { BookingCustomerRefused } from '../../../../modules/customers/contracts/crm-booking-customers.js';
import { DomainProblemException } from '../../../../platform/http/domain-problem.js';
import { RequestValidationException } from '../../../../platform/http/request-validation.js';

export function validateBookingAttendeeName(
  name: string | null | undefined,
): void {
  if (name?.includes('\u0000')) {
    throw new RequestValidationException([
      {
        path: '/attendeeName',
        message: 'Name must not contain a null character',
      },
    ]);
  }
}

/** Translate after rollback so the response keeps the business reason. */
export function throwCrmBookingCreationProblem(error: unknown): never {
  if (
    error instanceof BookingChangeError ||
    error instanceof BookingSelectionError
  ) {
    if (error.reason === 'not_found') throw new NotFoundException();
    throw new DomainProblemException(
      error.reason === 'slot_unavailable' ? 409 : 422,
      error.reason,
    );
  }
  if (error instanceof BookingCustomerRefused) {
    if (error.reason === 'not_found') throw new NotFoundException();
    if (error.reason === 'phone_already_registered')
      throw new DomainProblemException(409, error.reason);
    throw new RequestValidationException([
      {
        path: '/customer/newCustomer/fullName',
        message: 'Provide a customer name',
      },
    ]);
  }
  throw error;
}
