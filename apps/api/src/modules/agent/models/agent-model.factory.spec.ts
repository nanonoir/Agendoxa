import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationBatch } from '../contracts/conversation-runtime.js';
import { resolveAgentProfile } from '../runtime/model-profile.js';
import { emptyBookingMemory } from '../runtime/runtime-state.js';
import { readAgentModelConfig } from './agent-model-config.js';
import {
  createModelForRun,
  type ModelCallMetric,
} from './agent-model.factory.js';
import { createGroqProvider, createOpenAiProvider } from './chat-provider.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const REAL_TENANT = '11111111-1111-4111-8111-111111111112';
const config = readAgentModelConfig({
  AGENT_PROVIDER: 'groq',
  AGENT_MODEL: 'openai/gpt-oss-20b',
  GROQ_API_KEY: 'test-key',
  AGENT_SYNTHETIC_TENANT_IDS: TENANT,
});
const profile = resolveAgentProfile({
  provider: 'groq',
  model: 'openai/gpt-oss-20b',
  profile: 'dialogue',
});
const batch = (tenantId = TENANT) =>
  ({ batchId: 'batch', context: { tenantId } }) as ConversationBatch;
const input = {
  toolCalls: 0,
  toolOutcome: null,
  booking: emptyBookingMemory(),
  history: [{ author: 'CUSTOMER' as const, text: 'texto-privado' }],
  business: {
    name: 'Ficticia',
    timezone: 'UTC',
    localDate: '2026-12-11',
    localTime: '10:00',
  },
};

const groqReply = (message: object) =>
  Response.json({
    id: 'x',
    object: 'chat.completion',
    created: 1,
    model: 'openai/gpt-oss-20b',
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', ...message },
      },
    ],
    usage: {
      prompt_tokens: 900,
      completion_tokens: 40,
      total_tokens: 940,
      prompt_tokens_details: { cached_tokens: 700 },
    },
  });
const groqError = (status: number, headers = {}) =>
  Response.json(
    { error: { message: 'prompt: texto-privado' } },
    { status, headers },
  );

const runAttempt = vi.fn();
const transport = vi.fn<typeof fetch>();
let metrics: ModelCallMetric[];

function run(tenantId = TENANT) {
  return createModelForRun({
    config,
    budget: { runAttempt },
    provider: createGroqProvider('test-key', { fetch: transport }),
    onCall: (metric) => metrics.push(metric),
  })(batch(tenantId));
}
const ask = (model = run(), signal = new AbortController().signal) =>
  model.interpret(profile, signal, input);

beforeEach(() => {
  metrics = [];
  transport.mockReset();
  runAttempt.mockReset().mockImplementation(async (_tenant, request, call) => ({
    kind: 'completed',
    alert: false,
    ...(await call({
      maxInputTokens: request.maxInputTokens,
      maxOutputTokens: request.maxOutputTokens,
    })),
  }));
});

describe('governed Groq model', () => {
  it('sends the approved model and reports usage without content', async () => {
    transport.mockResolvedValue(
      groqReply({
        content: null,
        tool_calls: [
          {
            id: 'a',
            type: 'function',
            function: { name: 'ver_servicios', arguments: '{}' },
          },
        ],
      }),
    );
    await expect(ask()).resolves.toMatchObject({
      proposal: { name: 'listServices' },
    });
    const body = JSON.parse(transport.mock.calls[0]![1]!.body as string);
    expect(body).toMatchObject({
      model: 'openai/gpt-oss-20b',
      reasoning_effort: 'low',
      max_completion_tokens: 1_024,
      stream: false,
    });
    expect(metrics).toEqual([
      expect.objectContaining({
        outcome: 'succeeded',
        tool: 'ver_servicios',
        priceVersion: 'groq-gpt-oss-20b-2026-12',
        inputTokens: 900,
        cachedInputTokens: 700,
        outputTokens: 40,
      }),
    ]);
    expect(metrics[0]!.estimatedCostMicroUsd).toBeGreaterThan(0);
    expect(JSON.stringify(metrics)).not.toContain('texto-privado');
    expect(JSON.stringify(metrics)).not.toContain('batch');
    expect(runAttempt.mock.calls[0]![1].maxInputTokens).toBeGreaterThan(900);
  });

  it('retries once per run and accounts for it as a retry', async () => {
    transport
      .mockResolvedValueOnce(groqError(503))
      .mockResolvedValueOnce(groqReply({ content: 'Hola, ¿cómo estás?' }))
      .mockResolvedValueOnce(groqError(503));
    const model = run();
    await expect(ask(model)).resolves.toMatchObject({ kind: 'reply' });
    expect(runAttempt.mock.calls.map(([, { isRetry }]) => isRetry)).toEqual([
      false,
      true,
    ]);
    await expect(ask(model)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it.each([
    [429, { 'retry-after': '60' }, 'rate_limited'],
    [401, {}, 'model_call_rejected_401'],
  ])(
    'does not repeat a %i that cannot recover in time',
    async (status, headers, message) => {
      transport.mockImplementation(() =>
        Promise.resolve(groqError(status, headers)),
      );
      const failure = await ask().catch((error: unknown) => error);
      expect(failure).toMatchObject({ message });
      expect(JSON.stringify(failure)).not.toContain('texto-privado');
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );

  it('makes no call for a real tenant or an exhausted budget', async () => {
    await expect(ask(run(REAL_TENANT))).rejects.toMatchObject({
      code: 'not_eligible',
    });
    expect(runAttempt).not.toHaveBeenCalled();
    runAttempt.mockResolvedValue({
      kind: 'not_called',
      reason: 'budget_exhausted',
    });
    await expect(ask()).rejects.toMatchObject({ code: 'budget_exhausted' });
    expect(transport).not.toHaveBeenCalled();
    expect(metrics).toContainEqual(
      expect.objectContaining({
        outcome: 'budget_exhausted',
        tenantId: TENANT,
      }),
    );
  });

  it('stops with the run', async () => {
    const abort = new AbortController();
    transport.mockImplementation((_url, init) => {
      abort.abort();
      return Promise.reject(
        init?.signal?.aborted
          ? new DOMException('aborted', 'AbortError')
          : new Error('signal not linked'),
      );
    });
    await expect(ask(run(), abort.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('never calls without a configured provider', async () => {
    const model = createModelForRun({
      config: readAgentModelConfig({
        AGENT_PROVIDER: 'openai',
        AGENT_MODEL: 'gpt-6-luna',
        OPENAI_API_KEY: 'test-key',
      }),
      budget: { runAttempt },
    })(batch());
    await expect(ask(model)).rejects.toMatchObject({ code: 'not_configured' });
  });
});

describe('OpenAI transport', () => {
  it('asks for no storage, low reasoning and one sequential tool', async () => {
    transport.mockResolvedValue(
      Response.json({
        id: 'resp_1',
        object: 'response',
        created_at: 1,
        status: 'completed',
        model: 'gpt-6-luna',
        output: [
          {
            type: 'function_call',
            id: 'fc_1',
            call_id: 'call_1',
            name: 'confirmar',
            arguments: '{}',
            status: 'completed',
          },
        ],
        usage: {
          input_tokens: 800,
          output_tokens: 30,
          total_tokens: 830,
          input_tokens_details: { cached_tokens: 640 },
          output_tokens_details: { reasoning_tokens: 10 },
        },
      }),
    );
    const { HumanMessage } = await import('@langchain/core/messages');
    const provider = createOpenAiProvider('test-key', { fetch: transport });
    await expect(
      provider.complete(
        [new HumanMessage('Hola')],
        1_024,
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      completion: { text: '', toolCall: { name: 'confirmar', args: {} } },
      usage: { inputTokens: 800, outputTokens: 30, cachedInputTokens: 640 },
    });
    const [url, init] = transport.mock.calls[0]!;
    expect(url as string).toMatch(/\/responses$/);
    expect(JSON.parse(init!.body as string)).toMatchObject({
      model: 'gpt-6-luna',
      store: false,
      reasoning: { effort: 'low' },
      max_output_tokens: 1_024,
      parallel_tool_calls: false,
    });
  });
});
