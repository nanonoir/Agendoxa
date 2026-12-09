// PostgreSQL/Drizzle T-2 customer identity adapter (BR-CLI-01, BR-CLI-05).
// Bridges `messaging` to the real `customers` table until CLI-01 (#96) exposes
// its `CustomersModule` facade.

import { and, eq } from 'drizzle-orm';
import { customers } from '@agendoxa/database';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  CustomerDeletionState,
  CustomerIdentityPort,
  ResolvedCustomerIdentity,
} from '../../../application/ports/customer-identity.port.js';

export class DrizzleCustomerIdentityAdapter implements CustomerIdentityPort {
  async resolveOrCreateForSender(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly verifiedPhoneE164?: string;
      readonly existingCustomerId?: string | null;
      readonly now: Date;
    },
  ): Promise<ResolvedCustomerIdentity> {
    const tx = tenantTransactionOf(scope, input.tenantId);

    // 1. If verified E.164 phone is present, unify strictly within the tenant by phone (T-2).
    if (input.verifiedPhoneE164) {
      const byPhone = await tx
        .select({
          id: customers.id,
          deletionStatus: customers.deletionStatus,
        })
        .from(customers)
        .where(
          and(
            eq(customers.tenantId, input.tenantId),
            eq(customers.phone, input.verifiedPhoneE164),
          ),
        )
        .limit(1);

      if (byPhone[0]) {
        return {
          customerId: byPhone[0].id,
          deletionStatus: byPhone[0].deletionStatus,
        };
      }

      // If this external identity already had a phone-less customer row, attach
      // the newly verified phone only if it does not conflict with another row.
      if (input.existingCustomerId) {
        const existing = await tx
          .select({
            id: customers.id,
            phone: customers.phone,
            deletionStatus: customers.deletionStatus,
          })
          .from(customers)
          .where(
            and(
              eq(customers.tenantId, input.tenantId),
              eq(customers.id, input.existingCustomerId),
            ),
          )
          .limit(1);
        if (existing[0]) {
          if (
            existing[0].phone === null &&
            existing[0].deletionStatus !== 'EXECUTED'
          ) {
            await tx
              .update(customers)
              .set({ phone: input.verifiedPhoneE164, updatedAt: input.now })
              .where(eq(customers.id, existing[0].id));
            return {
              customerId: existing[0].id,
              deletionStatus: existing[0].deletionStatus,
            };
          }
          // T-2 isolation: if the existing customer already belongs to a
          // different verified phone, do NOT merge across differing phones.
          if (existing[0].phone === input.verifiedPhoneE164) {
            return {
              customerId: existing[0].id,
              deletionStatus: existing[0].deletionStatus,
            };
          }
        }
      }

      const inserted = await tx
        .insert(customers)
        .values({
          tenantId: input.tenantId,
          phone: input.verifiedPhoneE164,
          fullName: null,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .onConflictDoNothing()
        .returning({
          id: customers.id,
          deletionStatus: customers.deletionStatus,
        });

      const created = inserted[0];
      if (created) {
        return {
          customerId: created.id,
          deletionStatus: created.deletionStatus,
        };
      }

      // Concurrent first-time insert won the unique constraint on (tenant_id, phone).
      const concurrent = await tx
        .select({
          id: customers.id,
          deletionStatus: customers.deletionStatus,
        })
        .from(customers)
        .where(
          and(
            eq(customers.tenantId, input.tenantId),
            eq(customers.phone, input.verifiedPhoneE164),
          ),
        )
        .limit(1);

      if (concurrent[0]) {
        return {
          customerId: concurrent[0].id,
          deletionStatus: concurrent[0].deletionStatus,
        };
      }
      throw new Error(
        'Concurrent customer phone conflict could not be re-selected',
      );
    }

    // 2. No verified phone (e.g. `@lid`): reuse the sender's existing customer
    //    or create an isolated phone-less customer (never merge by name, BR-CLI-05).
    if (input.existingCustomerId) {
      const existing = await tx
        .select({
          id: customers.id,
          deletionStatus: customers.deletionStatus,
        })
        .from(customers)
        .where(
          and(
            eq(customers.tenantId, input.tenantId),
            eq(customers.id, input.existingCustomerId),
          ),
        )
        .limit(1);
      if (existing[0]) {
        return {
          customerId: existing[0].id,
          deletionStatus: existing[0].deletionStatus,
        };
      }
    }

    const inserted = await tx
      .insert(customers)
      .values({
        tenantId: input.tenantId,
        phone: null,
        fullName: null,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .returning({
        id: customers.id,
        deletionStatus: customers.deletionStatus,
      });

    const created = inserted[0]!;
    return {
      customerId: created.id,
      deletionStatus: created.deletionStatus,
    };
  }

  async readDeletionStatus(
    scope: TransactionScope,
    tenantId: string,
    customerId: string,
  ): Promise<CustomerDeletionState | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select({ deletionStatus: customers.deletionStatus })
      .from(customers)
      .where(
        and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)),
      )
      .limit(1);
    return rows[0]?.deletionStatus ?? null;
  }
}
