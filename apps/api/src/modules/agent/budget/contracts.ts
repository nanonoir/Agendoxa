// Tenant AI budget (AGT-04 D7). Provider-neutral: callers supply the versioned
// price and token ceilings of each attempt. Nothing here reads or limits what a
// provider account actually bills.

import { z } from 'zod';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

/** USD 15 per tenant and UTC calendar month, in micro-USD. */
export const AGENT_MONTHLY_LIMIT_MICRO_USD = 15_000_000;
export const AGENT_MONTHLY_ALERT_MICRO_USD =
  (AGENT_MONTHLY_LIMIT_MICRO_USD * 80) / 100;

const tokenCeiling = z.number().int().min(0).max(10_000_000);
// Reported usage can exceed the configured ceilings; fit the persisted integer.
const reportedTokens = z.number().int().min(0).max(2_147_483_647);
const rate = z.number().int().min(0).max(1_000_000_000);

export const attemptRequestSchema = z.strictObject({
  /** Opaque and new for every provider call, including a retry. */
  attemptId: z.uuid().toLowerCase(),
  price: z.strictObject({
    version: z.string().regex(/^[a-z0-9._-]{1,64}$/),
    inputMicroUsdPerMillion: rate,
    outputMicroUsdPerMillion: rate,
  }),
  /** Limits the adapter must enforce on the call it makes. */
  maxInputTokens: tokenCeiling,
  maxOutputTokens: tokenCeiling,
  isRetry: z.boolean(),
});
export type AttemptRequest = z.infer<typeof attemptRequestSchema>;
export type AttemptLimits = Readonly<
  Pick<AttemptRequest, 'maxInputTokens' | 'maxOutputTokens'>
>;

export const usageSchema = z.strictObject({
  inputTokens: reportedTokens,
  outputTokens: reportedTokens,
});
export type AttemptUsage = z.infer<typeof usageSchema>;

export const reportSchema = z.strictObject({
  outcome: z.enum([
    'succeeded',
    'transient_failure',
    'invalid_output',
    'failed',
  ]),
  latencyMs: z.number().int().min(0).max(86_400_000),
});
export type AttemptReport = z.infer<typeof reportSchema>;

/** Rounded up to the next micro-USD, so an estimate never undercounts. */
export function costMicroUsd(
  usage: AttemptUsage,
  price: {
    readonly inputMicroUsdPerMillion: number;
    readonly outputMicroUsdPerMillion: number;
  },
): number {
  const scaled =
    BigInt(usage.inputTokens) * BigInt(price.inputMicroUsdPerMillion) +
    BigInt(usage.outputTokens) * BigInt(price.outputMicroUsdPerMillion);
  return Number((scaled + 999_999n) / 1_000_000n);
}

/** First day of the UTC calendar month, as `YYYY-MM-01`. */
export function budgetMonthOf(instant: Date): string {
  return `${instant.toISOString().slice(0, 7)}-01`;
}

/** Monthly aggregate of one tenant. It identifies no attempt or conversation. */
export interface BudgetMonth {
  tenantId: string;
  month: string;
  /** Held by attempts in flight or with unknown usage. */
  reservedMicroUsd: number;
  /** Estimated from reported usage and the reserved price version. */
  settledMicroUsd: number;
  /** First committed crossing of 80%, retained even when spend later drops. */
  alertedAt: Date | null;
  attempts: number;
  retries: number;
  settledAttempts: number;
  unknownAttempts: number;
  rejectedAttempts: number;
  succeeded: number;
  transientFailures: number;
  invalidOutputs: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  latencyMsTotal: number;
}

/** Durable OPS-03 signal; deduplicate by (tenantId, month), not delivery time. */
export interface MonthlyBudgetAlert {
  tenantId: string;
  month: string;
  alertedAt: Date;
}

export interface BudgetAttempt {
  tenantId: string;
  attemptId: string;
  month: string;
  priceVersion: string;
  inputMicroUsdPerMillion: number;
  outputMicroUsdPerMillion: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  isRetry: boolean;
  reservedMicroUsd: number;
  state: 'reserved' | 'unknown' | 'settled';
  costMicroUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** Callers hold the tenant guard, so read-then-write cannot race. */
export interface AgentBudgetRepository {
  findMonth(
    scope: TransactionScope,
    tenantId: string,
    month: string,
  ): Promise<BudgetMonth | null>;
  saveMonth(scope: TransactionScope, ledger: BudgetMonth): Promise<void>;
  findAttempt(
    scope: TransactionScope,
    tenantId: string,
    attemptId: string,
  ): Promise<BudgetAttempt | null>;
  saveAttempt(scope: TransactionScope, attempt: BudgetAttempt): Promise<void>;
}
