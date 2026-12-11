// Durable reserve/settle protocol. Each operation is one short tenant-guarded
// transaction; the provider call happens between them, never inside one.

import { Logger } from '@nestjs/common';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../platform/transactions/transaction-runner.js';
import {
  AGENT_MONTHLY_ALERT_MICRO_USD,
  AGENT_MONTHLY_LIMIT_MICRO_USD,
  type AgentBudgetRepository,
  type AttemptLimits,
  type AttemptReport,
  type AttemptRequest,
  attemptRequestSchema,
  type AttemptUsage,
  type BudgetAttempt,
  type BudgetMonth,
  budgetMonthOf,
  costMicroUsd,
  type MonthlyBudgetAlert,
  reportSchema,
  usageSchema,
} from './contracts.js';

export type ReserveResult =
  /** The only result that allows one provider call. `alert` is true once. */
  | { kind: 'reserved'; reservedMicroUsd: number; alert: boolean }
  | { kind: 'rejected'; reason: 'budget_exhausted' }
  /** Already reserved earlier: that call may have been sent; do not repeat it. */
  | { kind: 'duplicate'; state: BudgetAttempt['state'] }
  | { kind: 'conflict' };

export type SettleResult =
  | {
      kind: 'settled';
      replayed: boolean;
      costMicroUsd: number;
      alert: boolean;
    }
  | { kind: 'conflict' }
  | { kind: 'not_found' };

export type RetainResult =
  | { kind: 'retained'; replayed: boolean }
  | { kind: 'already_settled' }
  | { kind: 'not_found' };

export type AttemptRunResult<T> =
  | { kind: 'completed'; value: T; alert: boolean }
  | { kind: 'not_called'; reason: 'budget_exhausted' | 'duplicate_attempt' };

const OUTCOME_COUNTER = {
  succeeded: 'succeeded',
  transient_failure: 'transientFailures',
  invalid_output: 'invalidOutputs',
  failed: 'failures',
} as const;

function emptyMonth(tenantId: string, month: string): BudgetMonth {
  return {
    tenantId,
    month,
    reservedMicroUsd: 0,
    settledMicroUsd: 0,
    alertedAt: null,
    attempts: 0,
    retries: 0,
    settledAttempts: 0,
    unknownAttempts: 0,
    rejectedAttempts: 0,
    succeeded: 0,
    transientFailures: 0,
    invalidOutputs: 0,
    failures: 0,
    inputTokens: 0,
    outputTokens: 0,
    latencyMsTotal: 0,
  };
}

function recordReport(ledger: BudgetMonth, report: AttemptReport): void {
  ledger[OUTCOME_COUNTER[report.outcome]] += 1;
  ledger.latencyMsTotal += report.latencyMs;
}

export class AgentBudgetService {
  private readonly logger = new Logger(AgentBudgetService.name);

  constructor(
    private readonly transactions: TransactionRunner,
    private readonly repository: AgentBudgetRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly limits: {
      readonly limitMicroUsd: number;
      readonly alertMicroUsd: number;
    } = {
      limitMicroUsd: AGENT_MONTHLY_LIMIT_MICRO_USD,
      alertMicroUsd: AGENT_MONTHLY_ALERT_MICRO_USD,
    },
  ) {
    if (
      limits.limitMicroUsd > AGENT_MONTHLY_LIMIT_MICRO_USD ||
      limits.alertMicroUsd > limits.limitMicroUsd
    )
      throw new Error('Agent budget above the approved limit');
  }

  async reserve(
    tenantId: string,
    input: AttemptRequest,
  ): Promise<ReserveResult> {
    return this.reserveValidated(tenantId, attemptRequestSchema.parse(input));
  }

  private async reserveValidated(
    tenantId: string,
    request: AttemptRequest,
  ): Promise<ReserveResult> {
    const amount = costMicroUsd(
      {
        inputTokens: request.maxInputTokens,
        outputTokens: request.maxOutputTokens,
      },
      request.price,
    );
    return this.transactions.runInTenant(tenantId, async (scope) => {
      const existing = await this.repository.findAttempt(
        scope,
        tenantId,
        request.attemptId,
      );
      if (existing) {
        const same =
          existing.priceVersion === request.price.version &&
          existing.inputMicroUsdPerMillion ===
            request.price.inputMicroUsdPerMillion &&
          existing.outputMicroUsdPerMillion ===
            request.price.outputMicroUsdPerMillion &&
          existing.maxInputTokens === request.maxInputTokens &&
          existing.maxOutputTokens === request.maxOutputTokens &&
          existing.isRetry === request.isRetry;
        return same
          ? { kind: 'duplicate', state: existing.state }
          : { kind: 'conflict' };
      }

      const month = budgetMonthOf(this.now());
      const ledger = await this.ledger(scope, tenantId, month);
      const committed = ledger.reservedMicroUsd + ledger.settledMicroUsd;
      if (
        committed >= this.limits.limitMicroUsd ||
        committed + amount > this.limits.limitMicroUsd
      ) {
        ledger.rejectedAttempts += 1;
        await this.repository.saveMonth(scope, ledger);
        return { kind: 'rejected', reason: 'budget_exhausted' };
      }

      ledger.reservedMicroUsd += amount;
      ledger.attempts += 1;
      if (request.isRetry) ledger.retries += 1;
      const alert = this.raiseAlert(ledger);
      await this.repository.saveMonth(scope, ledger);
      await this.repository.saveAttempt(scope, {
        tenantId,
        attemptId: request.attemptId,
        month,
        priceVersion: request.price.version,
        inputMicroUsdPerMillion: request.price.inputMicroUsdPerMillion,
        outputMicroUsdPerMillion: request.price.outputMicroUsdPerMillion,
        maxInputTokens: request.maxInputTokens,
        maxOutputTokens: request.maxOutputTokens,
        isRetry: request.isRetry,
        reservedMicroUsd: amount,
        state: 'reserved',
        costMicroUsd: null,
        inputTokens: null,
        outputTokens: null,
      });
      return { kind: 'reserved', reservedMicroUsd: amount, alert };
    });
  }

  /**
   * Replaces the reservation with the cost of reported usage, in the month that
   * reserved it. Also reconciles an `unknown` attempt, whose outcome and latency
   * were already counted. The first usage wins.
   */
  async settle(
    tenantId: string,
    attemptId: string,
    reported: AttemptUsage,
    input: AttemptReport,
  ): Promise<SettleResult> {
    const usage = usageSchema.parse(reported);
    const report = reportSchema.parse(input);
    return this.transactions.runInTenant(tenantId, async (scope) => {
      const attempt = await this.repository.findAttempt(
        scope,
        tenantId,
        attemptId,
      );
      if (!attempt) return { kind: 'not_found' };
      if (attempt.state === 'settled') {
        return attempt.inputTokens === usage.inputTokens &&
          attempt.outputTokens === usage.outputTokens
          ? {
              kind: 'settled',
              replayed: true,
              costMicroUsd: attempt.costMicroUsd!,
              alert: false,
            }
          : { kind: 'conflict' };
      }

      const cost = costMicroUsd(usage, attempt);
      if (
        usage.inputTokens > attempt.maxInputTokens ||
        usage.outputTokens > attempt.maxOutputTokens
      ) {
        this.logger.warn({
          event: 'agent_budget_usage_exceeded_limits',
          tenantId,
          month: attempt.month,
          priceVersion: attempt.priceVersion,
          maxInputTokens: attempt.maxInputTokens,
          maxOutputTokens: attempt.maxOutputTokens,
          ...usage,
          reservedMicroUsd: attempt.reservedMicroUsd,
          costMicroUsd: cost,
        });
      }
      const ledger = await this.ledger(scope, tenantId, attempt.month);
      ledger.reservedMicroUsd -= attempt.reservedMicroUsd;
      ledger.settledMicroUsd += cost;
      ledger.settledAttempts += 1;
      ledger.inputTokens += usage.inputTokens;
      ledger.outputTokens += usage.outputTokens;
      if (attempt.state === 'unknown') ledger.unknownAttempts -= 1;
      else recordReport(ledger, report);
      const alert = this.raiseAlert(ledger);
      await this.repository.saveMonth(scope, ledger);
      await this.repository.saveAttempt(scope, {
        ...attempt,
        ...usage,
        state: 'settled',
        costMicroUsd: cost,
      });
      return { kind: 'settled', replayed: false, costMicroUsd: cost, alert };
    });
  }

  /** The call may have been billed: keep the whole reservation counted. */
  async retainUnknown(
    tenantId: string,
    attemptId: string,
    input: AttemptReport,
  ): Promise<RetainResult> {
    const report = reportSchema.parse(input);
    return this.transactions.runInTenant(tenantId, async (scope) => {
      const attempt = await this.repository.findAttempt(
        scope,
        tenantId,
        attemptId,
      );
      if (!attempt) return { kind: 'not_found' };
      if (attempt.state === 'settled') return { kind: 'already_settled' };
      if (attempt.state === 'unknown') {
        return { kind: 'retained', replayed: true };
      }
      const ledger = await this.ledger(scope, tenantId, attempt.month);
      ledger.unknownAttempts += 1;
      recordReport(ledger, report);
      await this.repository.saveMonth(scope, ledger);
      await this.repository.saveAttempt(scope, {
        ...attempt,
        state: 'unknown',
      });
      return { kind: 'retained', replayed: false };
    });
  }

  /**
   * Reserve, call once, then settle or retain. `call` returns `usage: null` when
   * the provider reported none; a thrown error also retains and is rethrown. A
   * storage failure after the call leaves the reservation held. The callback is
   * responsible for applying the supplied ceilings to the actual provider call.
   * For durable alert consumption use `monthlyAlert`, not the result edge flag.
   */
  async runAttempt<T>(
    tenantId: string,
    input: AttemptRequest,
    call: (limits: AttemptLimits) => Promise<{
      value: T;
      usage: AttemptUsage | null;
    }>,
  ): Promise<AttemptRunResult<T>> {
    const request = attemptRequestSchema.parse(input);
    const reservation = await this.reserveValidated(tenantId, request);
    if (reservation.kind !== 'reserved') {
      return {
        kind: 'not_called',
        reason:
          reservation.kind === 'rejected'
            ? reservation.reason
            : 'duplicate_attempt',
      };
    }

    const startedAt = this.now().getTime();
    const report = (outcome: AttemptReport['outcome']): AttemptReport => ({
      outcome,
      latencyMs: Math.max(0, this.now().getTime() - startedAt),
    });
    let result: { value: T; usage: AttemptUsage | null };
    try {
      result = await call({
        maxInputTokens: request.maxInputTokens,
        maxOutputTokens: request.maxOutputTokens,
      });
    } catch (error) {
      // A failed write also leaves the reservation held; keep the call's error.
      await this.retainUnknown(
        tenantId,
        request.attemptId,
        report('failed'),
      ).catch(() => undefined);
      throw error;
    }

    const usage = usageSchema.safeParse(result.usage);
    let alert = reservation.alert;
    if (usage.success) {
      const settled = await this.settle(
        tenantId,
        request.attemptId,
        usage.data,
        report('succeeded'),
      );
      alert ||= settled.kind === 'settled' && settled.alert;
    } else {
      await this.retainUnknown(
        tenantId,
        request.attemptId,
        report('succeeded'),
      );
    }
    return { kind: 'completed', value: result.value, alert };
  }

  /**
   * Read-only signal for OPS-03, independent of model or settlement success.
   * Poll known tenants/months and deduplicate by (tenantId, month). Read does
   * not acknowledge delivery. Access control is the caller's.
   */
  async monthlyAlert(
    tenantId: string,
    month: string = budgetMonthOf(this.now()),
  ): Promise<MonthlyBudgetAlert | null> {
    const ledger = await this.monthlyMetrics(tenantId, month);
    return ledger.alertedAt
      ? {
          tenantId: ledger.tenantId,
          month: ledger.month,
          alertedAt: ledger.alertedAt,
        }
      : null;
  }

  /** Aggregates for one month (default: current). Access control is the caller's. */
  async monthlyMetrics(
    tenantId: string,
    month: string = budgetMonthOf(this.now()),
  ): Promise<BudgetMonth> {
    return this.transactions.runInTenant(tenantId, (scope) =>
      this.ledger(scope, tenantId, month),
    );
  }

  private async ledger(
    scope: TransactionScope,
    tenantId: string,
    month: string,
  ): Promise<BudgetMonth> {
    return (
      (await this.repository.findMonth(scope, tenantId, month)) ??
      emptyMonth(tenantId, month)
    );
  }

  /** Marks the 80% crossing once per tenant and month. */
  private raiseAlert(ledger: BudgetMonth): boolean {
    if (
      ledger.alertedAt ||
      ledger.reservedMicroUsd + ledger.settledMicroUsd <
        this.limits.alertMicroUsd
    ) {
      return false;
    }
    ledger.alertedAt = this.now();
    return true;
  }
}
