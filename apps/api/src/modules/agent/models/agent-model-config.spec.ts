import { describe, expect, it } from 'vitest';
import { readAgentModelConfig } from './agent-model-config.js';

const GROQ = {
  AGENT_PROVIDER: 'groq',
  AGENT_MODEL: 'openai/gpt-oss-20b',
  GROQ_API_KEY: 'test-key',
};
const OPENAI = {
  AGENT_PROVIDER: 'openai',
  AGENT_MODEL: 'gpt-6-luna',
  OPENAI_API_KEY: 'test-key',
};
const TENANT = '11111111-1111-4111-8111-111111111111';

describe('agent model configuration', () => {
  it('defaults to the scripted model and the approved limits', () => {
    expect(readAgentModelConfig({ AGENT_PROVIDER: ' ' })).toMatchObject({
      provider: { kind: 'scripted' },
      maxToolCalls: 8,
      timeoutMs: 30_000,
      maxRetries: 1,
      budget: { limitMicroUsd: 15_000_000, alertMicroUsd: 12_000_000 },
      evaluationBudgetUsd: 2,
    });
  });

  it('keeps Groq for fictitious tenants outside production', () => {
    expect(
      readAgentModelConfig({
        ...GROQ,
        AGENT_SYNTHETIC_TENANT_IDS: ` ${TENANT.toUpperCase()} ,`,
      }).provider,
    ).toMatchObject({ kind: 'groq', syntheticTenantIds: [TENANT] });
  });

  describe('in production', () => {
    const PRODUCTION_GROQ = {
      ...GROQ,
      NODE_ENV: 'production',
      AGENT_CHECKPOINT_DATABASE_URL: 'postgres://runtime@postgres/agendoxa',
      AGENT_PRODUCTION_TENANT_IDS: TENANT,
    };

    it('serves only the explicitly authorized tenants with Groq', () => {
      expect(readAgentModelConfig(PRODUCTION_GROQ).provider).toEqual({
        kind: 'groq',
        apiKey: 'test-key',
        syntheticTenantIds: [TENANT],
      });
    });

    it('never answers with the scripted model', () => {
      expect(readAgentModelConfig({ NODE_ENV: 'production' }).provider).toEqual(
        {
          kind: 'disabled',
          reason: 'development_provider_in_production',
        },
      );
    });

    it.each([
      'GROQ_API_KEY',
      'AGENT_CHECKPOINT_DATABASE_URL',
      'AGENT_PRODUCTION_TENANT_IDS',
    ])('stops the start without %s', (name) => {
      expect(() =>
        readAgentModelConfig({ ...PRODUCTION_GROQ, [name]: ' ' }),
      ).toThrow(`Invalid agent configuration: ${name}`);
    });

    it('rejects fictitious tenants and keeps the approved model', () => {
      expect(() =>
        readAgentModelConfig({
          ...PRODUCTION_GROQ,
          AGENT_SYNTHETIC_TENANT_IDS: TENANT,
        }),
      ).toThrow('Invalid agent configuration: AGENT_SYNTHETIC_TENANT_IDS');
      expect(() =>
        readAgentModelConfig({ ...PRODUCTION_GROQ, AGENT_MODEL: 'llama-x' }),
      ).toThrow('Unknown agent profile');
    });

    it('does not echo the key in errors', () => {
      expect(() =>
        readAgentModelConfig({
          ...PRODUCTION_GROQ,
          AGENT_PRODUCTION_TENANT_IDS: '',
        }),
      ).toThrow(
        expect.objectContaining({
          message: expect.not.stringContaining('test-key'),
        }),
      );
    });
  });

  it('keeps production authorization out of local runs', () => {
    expect(() =>
      readAgentModelConfig({ ...GROQ, AGENT_PRODUCTION_TENANT_IDS: TENANT }),
    ).toThrow('Invalid agent configuration: AGENT_PRODUCTION_TENANT_IDS');
  });

  it('needs both the key and an explicit switch for the paid provider', () => {
    expect(readAgentModelConfig(OPENAI).provider).toEqual({
      kind: 'disabled',
      reason: 'paid_provider_not_enabled',
    });
    expect(
      readAgentModelConfig({
        ...OPENAI,
        OPENAI_API_KEY: '',
        AGENT_OPENAI_PAID_ENABLED: 'true',
      }).provider,
    ).toEqual({ kind: 'disabled', reason: 'missing_api_key' });
    expect(
      readAgentModelConfig({ ...OPENAI, AGENT_OPENAI_PAID_ENABLED: 'true' })
        .provider.kind,
    ).toBe('openai');
  });

  it.each([
    ['AGENT_MAX_TOOL_CALLS', '9'],
    ['AGENT_TIMEOUT_MS', '30001'],
    ['AGENT_MODEL_MAX_RETRIES', '2'],
    ['AGENT_MONTHLY_BUDGET_USD', '15.01'],
    ['AGENT_EVALUATION_BUDGET_USD', '2.5'],
    ['AGENT_REASONING_EFFORT', 'high'],
    ['AGENT_SYNTHETIC_TENANT_IDS', 'not-a-uuid'],
  ])('stops the start on a looser %s without echoing it', (name, value) => {
    expect(() => readAgentModelConfig({ [name]: value })).toThrow(
      `Invalid agent configuration: ${name}`,
    );
  });

  it('refuses a substitute model', () => {
    expect(() =>
      readAgentModelConfig({ ...OPENAI, AGENT_MODEL: 'gpt-6-sol' }),
    ).toThrow('Unknown agent profile');
  });
});
