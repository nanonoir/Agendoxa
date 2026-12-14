// Recovery of an admitted conversational command (AGT-02 Q3/Q4). Reading needs
// the same identity, never AI control, fresh proof or a working provider, so a
// committed result survives takeover, a paused connection and a lost reply.

import type {
  AdmittedBookingOperationStore,
  BookingOperationCommand,
  BookingOperationKey,
} from '../../../modules/bookings/contracts/booking-operation-store.js';
import type { ConversationAdmissionService } from '../../../modules/messaging/index.js';
import type { TransactionRunner } from '../../../platform/transactions/transaction-runner.js';
import type { HoldOperationContext } from '../../contracts/conversational-hold.js';

export interface RecoveryParticipants {
  readonly transactions: TransactionRunner;
  readonly admissions: Pick<
    ConversationAdmissionService,
    'findAdmissionInScope'
  >;
  readonly operations: AdmittedBookingOperationStore;
  readonly now: () => Date;
}

export function lookupAdmittedOperation(
  { transactions, admissions, operations, now }: RecoveryParticipants,
  context: HoldOperationContext,
  command: BookingOperationCommand,
  operationId: string,
  signal?: AbortSignal,
  inputFingerprint?: string,
) {
  const { customer } = context;
  const key: BookingOperationKey = {
    tenantId: customer.tenantId,
    requesterId: customer.requesterId,
    command,
    operationId,
  };
  return transactions.runInTenant(key.tenantId, async (scope) => {
    signal?.throwIfAborted();
    const admission = await admissions.findAdmissionInScope(scope, {
      ...customer,
      ...key,
      inputFingerprint,
    });
    if (admission.kind !== 'admitted') return admission;
    const result = await operations.lookupAdmitted(
      scope,
      key,
      admission,
      now(),
    );
    if (result.kind === 'none')
      return {
        kind: 'uncertain' as const,
        inputFingerprint: admission.inputFingerprint,
      };
    return result;
  });
}
