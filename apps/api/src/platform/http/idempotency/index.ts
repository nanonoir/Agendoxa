import type { FactoryProvider } from '@nestjs/common';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../transactions/transaction-runner.js';
import { HTTP_IDEMPOTENCY, HttpIdempotency } from './http-idempotency.js';

export {
  describeRequest,
  HTTP_IDEMPOTENCY,
  HttpIdempotency,
  type IdempotentCommand,
  type IdempotentResult,
} from './http-idempotency.js';
export { IdempotencyConflictException } from './idempotency-conflict.js';

/**
 * Opt-in replay for HTTP commands (PLT-01). The explicit composition adds it
 * next to the controllers that use it; `TRANSACTION_RUNNER` comes from the
 * imported `TenantsModule`. `AppModule` does not register it.
 */
export const httpIdempotencyProvider: FactoryProvider<HttpIdempotency> = {
  provide: HTTP_IDEMPOTENCY,
  useFactory: (transactions: TransactionRunner) =>
    new HttpIdempotency(transactions),
  inject: [TRANSACTION_RUNNER],
};
