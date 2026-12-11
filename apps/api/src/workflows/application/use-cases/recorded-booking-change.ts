import type { LateChangeNotice } from '@agendoxa/shared';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type {
  BookingChangeResult,
  BookingChangeIdentity,
  BookingChangeOperationContext,
} from '../../contracts/conversational-booking-changes.js';

export class BookingMutationRefused extends Error {
  constructor(
    readonly code:
      'not_found' | 'conflict' | 'rule_violation' | 'forbidden' | 'validation',
    readonly reason?: string,
    readonly lateChange?: LateChangeNotice,
  ) {
    super(reason ?? code);
  }
}

type Recorded<T> = { kind: 'recorded'; inputFingerprint: string; outcome: T };
type Observation<T> = Recorded<T> | { kind: 'uncertain' | 'retention_expired' };

export interface BookingChangeOperationStore<Context, Outcome> {
  /** Only the transaction that receives reserved may execute. Competing calls wait for settlement. */
  reserve(
    scope: TransactionScope,
    context: Context,
    identity: BookingChangeIdentity,
  ): Promise<Observation<Outcome> | { kind: 'reserved' }>;
  /** Reads the committed outcome without acquiring a reservation. */
  lookup(
    scope: TransactionScope,
    context: Context,
    operationId: string,
  ): Promise<Recorded<Outcome> | { kind: 'none' }>;
  /** Finalizes the current scope's reservation. Rollback discards the reservation and outcome. */
  record(
    scope: TransactionScope,
    context: Context,
    identity: BookingChangeIdentity,
    outcome: Outcome,
  ): Promise<void>;
}

export async function recordBookingChange<
  Context extends BookingChangeOperationContext,
  Outcome extends {
    readonly result: BookingChangeResult<unknown>;
    readonly notice: unknown;
  },
>(
  scope: TransactionScope,
  context: Context,
  identity: BookingChangeIdentity,
  store: BookingChangeOperationStore<Context, Outcome>,
  execute: () => Promise<Outcome>,
  refusal: (
    error: Extract<BookingChangeResult<never>, { kind: 'refused' }>['error'],
  ) => Outcome,
): Promise<Outcome> {
  const recover = (previous: Observation<Outcome>) =>
    previous.kind === 'recorded' &&
    previous.inputFingerprint === identity.inputFingerprint
      ? previous.outcome
      : refusal({
          code: 'conflict',
          reason:
            previous.kind === 'recorded'
              ? 'operation_id_conflict'
              : 'reconciliation_required',
          requestId: context.requestId,
        });
  const previous = await store.reserve(scope, context, identity);
  if (previous.kind !== 'reserved') return recover(previous);

  let outcome: Outcome;
  try {
    outcome = await execute();
  } catch (error) {
    // Transactional write errors must propagate to the runner. Only business refusals from checks enter here.
    if (!(error instanceof BookingMutationRefused)) throw error;
    if (error.reason === 'state_changed') {
      const committed = await store.lookup(
        scope,
        context,
        identity.operationId,
      );
      if (committed.kind !== 'none') return recover(committed);
    }
    outcome = refusal({
      code: error.code,
      ...(error.reason && { reason: error.reason }),
      requestId: context.requestId,
    });
  }
  await store.record(scope, context, identity, outcome);
  return outcome;
}
