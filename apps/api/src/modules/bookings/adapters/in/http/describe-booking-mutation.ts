import type { Request } from 'express';
import { describeRequest } from '../../../../../platform/http/idempotency/index.js';

export function describeBookingMutation(request: Request, bookingId: string) {
  const { key, target } = describeRequest(request);
  // The route template is shared by all bookings.
  return { key, target: JSON.stringify([target, bookingId]) };
}
