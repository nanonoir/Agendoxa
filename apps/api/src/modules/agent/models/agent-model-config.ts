// One parser for every AGENT_* variable (AGT-04 D6/D7). Unknown or looser values
// than the approved ones stop the start; a provider that may not be used stays
// off and is reported, so a fresh checkout without keys still starts.

import { z } from 'zod';
import {
  AGENT_MONTHLY_ALERT_MICRO_USD,
  AGENT_MONTHLY_LIMIT_MICRO_USD,
} from '../budget/contracts.js';
import {
  resolveAgentProfile,
  type ResolvedProfile,
} from '../runtime/model-profile.js';

const integer = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const limitsSchema = z.object({
  AGENT_MAX_TOOL_CALLS: integer(1, 8, 8),
  AGENT_TIMEOUT_MS: integer(1_000, 30_000, 30_000),
  AGENT_MODEL_MAX_RETRIES: integer(0, 1, 1),
  // Messaging captures exactly this window; any other value would be ignored.
  AGENT_HISTORY_CUSTOMER_MESSAGES: integer(10, 10, 10),
  AGENT_MONTHLY_BUDGET_USD: z.coerce.number().positive().max(15).default(15),
  AGENT_BUDGET_ALERT_PERCENT: integer(80, 80, 80),
  AGENT_EVALUATION_BUDGET_USD: z.coerce.number().min(0).max(2).default(2),
  AGENT_REASONING_EFFORT: z.literal('low').default('low'),
  AGENT_OPENAI_PAID_ENABLED: z.enum(['true', 'false']).default('false'),
  // Conversational cancel and reschedule stay closed until approved (D7A).
  AGENT_BOOKING_CHANGES_ENABLED: z.enum(['true', 'false']).default('false'),
  AGENT_SYNTHETIC_TENANT_IDS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((id) => id.trim().toLowerCase())
        .filter(Boolean),
    )
    .pipe(z.array(z.uuid())),
  // Real tenants explicitly authorized for Groq in production (pilot D9/D16).
  AGENT_PRODUCTION_TENANT_IDS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((id) => id.trim().toLowerCase())
        .filter(Boolean),
    )
    .pipe(z.array(z.uuid())),
});

export type AgentProviderSettings =
  | { readonly kind: 'scripted' }
  | {
      readonly kind: 'disabled';
      readonly reason:
        | 'missing_api_key'
        | 'development_provider_in_production'
        | 'paid_provider_not_enabled';
    }
  | {
      readonly kind: 'groq';
      readonly apiKey: string;
      /**
       * Tenants the model may serve; any other batch is refused before the
       * call. Outside production these are fictitious tenants; in production,
       * the real tenants explicitly authorized by the pilot (D9).
       */
      readonly syntheticTenantIds: readonly string[];
    }
  | { readonly kind: 'openai'; readonly apiKey: string };

export interface AgentModelConfig {
  readonly profile: ResolvedProfile;
  readonly provider: AgentProviderSettings;
  readonly maxToolCalls: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly budget: {
    readonly limitMicroUsd: number;
    readonly alertMicroUsd: number;
  };
  readonly evaluationBudgetUsd: number;
  readonly bookingChanges: boolean;
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Production Groq is an explicit opt-in (pilot D9/D16): an incomplete one
 * stops the start instead of degrading to another provider or to memory.
 * The model/profile are already pinned by `resolveAgentProfile`.
 */
function productionGroq(
  env: Env,
  limits: z.infer<typeof limitsSchema>,
): AgentProviderSettings {
  const missing = [
    ['GROQ_API_KEY', env.GROQ_API_KEY],
    ['AGENT_CHECKPOINT_DATABASE_URL', env.AGENT_CHECKPOINT_DATABASE_URL],
    [
      'AGENT_PRODUCTION_TENANT_IDS',
      limits.AGENT_PRODUCTION_TENANT_IDS.length > 0 ? 'set' : undefined,
    ],
  ]
    .filter(([, value]) => !value?.trim())
    .map(([name]) => name);
  if (missing.length > 0)
    throw new Error(`Invalid agent configuration: ${missing.join(', ')}`);
  return {
    kind: 'groq',
    apiKey: env.GROQ_API_KEY!.trim(),
    syntheticTenantIds: limits.AGENT_PRODUCTION_TENANT_IDS,
  };
}

function providerSettings(
  profile: ResolvedProfile,
  env: Env,
  limits: z.infer<typeof limitsSchema>,
): AgentProviderSettings {
  const production = env.NODE_ENV === 'production';
  if (production && limits.AGENT_SYNTHETIC_TENANT_IDS.length > 0)
    throw new Error('Invalid agent configuration: AGENT_SYNTHETIC_TENANT_IDS');
  if (!production && limits.AGENT_PRODUCTION_TENANT_IDS.length > 0)
    throw new Error('Invalid agent configuration: AGENT_PRODUCTION_TENANT_IDS');
  if (profile.provider === 'fake') {
    // Production never answers a real customer with scripted text.
    return production
      ? { kind: 'disabled', reason: 'development_provider_in_production' }
      : { kind: 'scripted' };
  }
  if (profile.provider === 'groq') {
    if (production) return productionGroq(env, limits);
    const apiKey = env.GROQ_API_KEY?.trim();
    return apiKey
      ? {
          kind: 'groq',
          apiKey,
          syntheticTenantIds: limits.AGENT_SYNTHETIC_TENANT_IDS,
        }
      : { kind: 'disabled', reason: 'missing_api_key' };
  }
  if (limits.AGENT_OPENAI_PAID_ENABLED !== 'true')
    return { kind: 'disabled', reason: 'paid_provider_not_enabled' };
  const apiKey = env.OPENAI_API_KEY?.trim();
  return apiKey
    ? { kind: 'openai', apiKey }
    : { kind: 'disabled', reason: 'missing_api_key' };
}

export function readAgentModelConfig(
  source: Env = process.env,
): AgentModelConfig {
  // An empty value in .env means "not set".
  const env = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value?.trim()),
  );
  const provider = env.AGENT_PROVIDER ?? 'fake';
  const profile = resolveAgentProfile({
    provider,
    model: env.AGENT_MODEL ?? 'scripted-v1',
    profile: env.AGENT_PROFILE ?? (provider === 'fake' ? 'direct' : 'dialogue'),
  });
  const parsed = limitsSchema.safeParse(env);
  if (!parsed.success) {
    // Names only: a misplaced secret must not reach the log.
    const names = parsed.error.issues.map((issue) => String(issue.path[0]));
    throw new Error(
      `Invalid agent configuration: ${[...new Set(names)].join(', ')}`,
    );
  }
  const limits = parsed.data;
  const limitMicroUsd = Math.round(limits.AGENT_MONTHLY_BUDGET_USD * 1_000_000);
  return {
    profile,
    provider: providerSettings(profile, env, limits),
    maxToolCalls: limits.AGENT_MAX_TOOL_CALLS,
    timeoutMs: limits.AGENT_TIMEOUT_MS,
    maxRetries: limits.AGENT_MODEL_MAX_RETRIES,
    budget: {
      limitMicroUsd,
      alertMicroUsd: Math.round(
        (limitMicroUsd * AGENT_MONTHLY_ALERT_MICRO_USD) /
          AGENT_MONTHLY_LIMIT_MICRO_USD,
      ),
    },
    evaluationBudgetUsd: limits.AGENT_EVALUATION_BUDGET_USD,
    bookingChanges: limits.AGENT_BOOKING_CHANGES_ENABLED === 'true',
  };
}
