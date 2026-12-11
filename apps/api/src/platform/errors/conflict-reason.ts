/**
 * A state conflict with a stable, machine-readable reason (`409`, API-DM-09).
 * Only the reason is published; no request value is ever repeated. HTTP
 * idempotency records only explicitly allowlisted reasons.
 */
export class ConflictReasonError extends Error {
  constructor(readonly reason: string) {
    super('The current state prevents the operation');
    this.name = 'ConflictReasonError';
  }
}
