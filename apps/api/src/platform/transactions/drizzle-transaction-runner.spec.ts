import { describe, expect, it } from 'vitest';
import {
  type DatabaseTransaction,
  lockTenants,
  tenantTransactionOf,
  transactionOf,
} from './drizzle-transaction-runner.js';
import type { TransactionScope } from './transaction-runner.js';

describe('lockTenants', () => {
  const transaction = {} as DatabaseTransaction;

  it('hands the guard a scope that never authorizes tenant work, then expires it', async () => {
    for (const outcome of ['locked', 'missing', 'failed'] as const) {
      let leaked!: TransactionScope;
      const locking = lockTenants(
        transaction,
        {
          lock: (scope, tenantId) => {
            leaked = scope;
            expect(transactionOf(scope)).toBe(transaction);
            expect(() => tenantTransactionOf(scope, tenantId)).toThrow(
              'does not protect',
            );
            return outcome === 'failed'
              ? Promise.reject(new Error(outcome))
              : Promise.resolve(outcome === 'locked');
          },
        },
        ['tenant-a'],
      );

      if (outcome === 'failed') await expect(locking).rejects.toThrow(outcome);
      else await expect(locking).resolves.toBe(outcome === 'locked');
      expect(() => transactionOf(leaked)).toThrow('not open');
    }
  });
});
