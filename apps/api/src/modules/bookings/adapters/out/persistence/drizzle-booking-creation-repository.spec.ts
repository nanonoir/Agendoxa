import { beforeEach, describe, expect, it, vi } from 'vitest';
import { transactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import { DrizzleBookingCreationRepository } from './drizzle-booking-creation-repository.js';

vi.mock('../../../../../platform/transactions/drizzle-transaction-runner.js', () => ({
  transactionOf: vi.fn(),
}));

const scope = {} as TransactionScope;
const claim = {
  tenantId: 'tenant-a',
  bookingId: 'booking-a',
  resourceId: 'resource-a',
  startAt: new Date('2031-06-10T18:00:00Z'),
  endAt: new Date('2031-06-10T18:30:00Z'),
};

describe('DrizzleBookingCreationRepository.insertBookingClaim', () => {
  const repository = new DrizzleBookingCreationRepository();
  const values = vi.fn();

  beforeEach(() => {
    values.mockReset();
    vi.mocked(transactionOf).mockReturnValue({
      insert: () => ({ values }),
    } as unknown as ReturnType<typeof transactionOf>);
  });

  it('maps the active-claim exclusion through multiple causes', async () => {
    const postgresError = {
      code: '23P01',
      constraint: 'slot_claims_no_active_overlap',
    };
    const driverError = new Error('Driver error', { cause: postgresError });
    const queryError = new Error('Claim insert failed', { cause: driverError });
    values.mockRejectedValueOnce(queryError);

    await expect(repository.insertBookingClaim(scope, claim)).rejects.toMatchObject({
      reason: 'slot_unavailable',
      cause: queryError,
    });
  });

  it('preserves errors from a different exclusion constraint', async () => {
    const queryError = new Error('Claim insert failed', {
      cause: { code: '23P01', constraint: 'other_exclusion' },
    });
    values.mockRejectedValueOnce(queryError);

    await expect(repository.insertBookingClaim(scope, claim)).rejects.toBe(queryError);
  });
});
