import { customers } from '@agendoxa/database';
import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { CustomerDeletionRequestRecorder } from '../../../contracts/customer-deletion-request-recorder.js';

/** Regulatory/operational window for staff to process a deletion request. */
const DELETION_WINDOW_MS = 30 * 24 * 60 * 60_000;

@Injectable()
export class DrizzleCustomerDeletionRequestRecorder
  implements CustomerDeletionRequestRecorder
{
  async recordDeletionRequestInScope(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly customerId: string;
      readonly now: Date;
    },
  ): Promise<{ readonly recorded: boolean }> {
    const tx = tenantTransactionOf(scope, input.tenantId);
    const dueAt = new Date(input.now.getTime() + DELETION_WINDOW_MS);
    const updated = await tx
      .update(customers)
      .set({
        deletionStatus: 'REQUESTED',
        deletionRequestedAt: input.now,
        deletionDueAt: dueAt,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(customers.tenantId, input.tenantId),
          eq(customers.id, input.customerId),
          eq(customers.deletionStatus, 'NONE'),
        ),
      )
      .returning({ id: customers.id });
    return { recorded: updated.length > 0 };
  }
}
