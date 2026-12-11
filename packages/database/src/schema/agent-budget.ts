import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { tenants } from './identity.js';

const total = (name: string) =>
  bigint(name, { mode: 'number' }).notNull().default(0);
const count = (name: string) => integer(name).notNull().default(0);

/**
 * AI spend of one tenant in one UTC calendar month (AGT-04 D7). Money is integer
 * micro-USD. Aggregates only: no conversation, customer or content data.
 */
export const agentBudgetMonths = pgTable(
  'agent_budget_months',
  {
    tenantId: uuid('tenant_id').notNull(),
    month: date('month', { mode: 'string' }).notNull(),
    reservedMicroUsd: total('reserved_micro_usd'),
    settledMicroUsd: total('settled_micro_usd'),
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    attempts: count('attempts'),
    retries: count('retries'),
    settledAttempts: count('settled_attempts'),
    unknownAttempts: count('unknown_attempts'),
    rejectedAttempts: count('rejected_attempts'),
    succeeded: count('succeeded'),
    transientFailures: count('transient_failures'),
    invalidOutputs: count('invalid_outputs'),
    failures: count('failures'),
    inputTokens: total('input_tokens'),
    outputTokens: total('output_tokens'),
    latencyMsTotal: total('latency_ms_total'),
  },
  (t) => [
    primaryKey({
      name: 'agent_budget_months_pk',
      columns: [t.tenantId, t.month],
    }),
    foreignKey({
      name: 'agent_budget_months_tenant_fk',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete('restrict'),
    check(
      'agent_budget_months_first_day',
      sql`EXTRACT(DAY FROM ${t.month}) = 1`,
    ),
    // No upper bound: reported usage may exceed what was reserved.
    check(
      'agent_budget_months_amounts_nonnegative',
      sql`${t.reservedMicroUsd} >= 0 AND ${t.settledMicroUsd} >= 0`,
    ),
  ],
);

/**
 * One provider attempt. `reserved` and `unknown` keep the reservation counted;
 * only reported usage turns an attempt into `settled`.
 */
export const agentBudgetAttempts = pgTable(
  'agent_budget_attempts',
  {
    tenantId: uuid('tenant_id').notNull(),
    attemptId: uuid('attempt_id').notNull(),
    month: date('month', { mode: 'string' }).notNull(),
    priceVersion: text('price_version').notNull(),
    inputMicroUsdPerMillion: bigint('input_micro_usd_per_million', {
      mode: 'number',
    }).notNull(),
    outputMicroUsdPerMillion: bigint('output_micro_usd_per_million', {
      mode: 'number',
    }).notNull(),
    maxInputTokens: integer('max_input_tokens').notNull(),
    maxOutputTokens: integer('max_output_tokens').notNull(),
    isRetry: boolean('is_retry').notNull(),
    reservedMicroUsd: bigint('reserved_micro_usd', {
      mode: 'number',
    }).notNull(),
    state: text('state', {
      enum: ['reserved', 'unknown', 'settled'],
    }).notNull(),
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
  },
  (t) => [
    primaryKey({
      name: 'agent_budget_attempts_pk',
      columns: [t.tenantId, t.attemptId],
    }),
    foreignKey({
      name: 'agent_budget_attempts_month_fk',
      columns: [t.tenantId, t.month],
      foreignColumns: [agentBudgetMonths.tenantId, agentBudgetMonths.month],
    }).onDelete('restrict'),
    check(
      'agent_budget_attempts_state_valid',
      sql`${t.state} IN ('reserved', 'unknown', 'settled')`,
    ),
    check(
      'agent_budget_attempts_usage_matches_state',
      sql`num_nonnulls(${t.costMicroUsd}, ${t.inputTokens}, ${t.outputTokens}) = CASE WHEN ${t.state} = 'settled' THEN 3 ELSE 0 END`,
    ),
  ],
);
