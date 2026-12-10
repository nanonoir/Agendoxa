import { HttpException } from '@nestjs/common';

export type IdempotencyConflictReason =
  'idempotency_key_reused' | 'idempotency_request_in_progress';

/** `409` of API-DM-10. The problem filter publishes `reason`. */
export class IdempotencyConflictException extends HttpException {
  constructor(readonly reason: IdempotencyConflictReason) {
    super('Idempotency conflict', 409);
  }
}
