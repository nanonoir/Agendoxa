// PostgreSQL / Drizzle implementation of `AgentBudgetRepository`.

import { agentBudgetAttempts, agentBudgetMonths } from '@agendoxa/database';
import { and, eq } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type {
  AgentBudgetRepository,
  BudgetAttempt,
  BudgetMonth,
} from './contracts.js';

export class DrizzleAgentBudgetRepository implements AgentBudgetRepository {
  async findMonth(
    scope: TransactionScope,
    tenantId: string,
    month: string,
  ): Promise<BudgetMonth | null> {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select()
      .from(agentBudgetMonths)
      .where(
        and(
          eq(agentBudgetMonths.tenantId, tenantId),
          eq(agentBudgetMonths.month, month),
        ),
      );
    return row ?? null;
  }

  async saveMonth(scope: TransactionScope, ledger: BudgetMonth): Promise<void> {
    await tenantTransactionOf(scope, ledger.tenantId)
      .insert(agentBudgetMonths)
      .values(ledger)
      .onConflictDoUpdate({
        target: [agentBudgetMonths.tenantId, agentBudgetMonths.month],
        set: ledger,
      });
  }

  async findAttempt(
    scope: TransactionScope,
    tenantId: string,
    attemptId: string,
  ): Promise<BudgetAttempt | null> {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select()
      .from(agentBudgetAttempts)
      .where(
        and(
          eq(agentBudgetAttempts.tenantId, tenantId),
          eq(agentBudgetAttempts.attemptId, attemptId),
        ),
      );
    return row ?? null;
  }

  async saveAttempt(
    scope: TransactionScope,
    attempt: BudgetAttempt,
  ): Promise<void> {
    await tenantTransactionOf(scope, attempt.tenantId)
      .insert(agentBudgetAttempts)
      .values(attempt)
      .onConflictDoUpdate({
        target: [agentBudgetAttempts.tenantId, agentBudgetAttempts.attemptId],
        set: attempt,
      });
  }
}
