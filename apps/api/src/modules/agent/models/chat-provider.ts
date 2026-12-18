// LangChain transports for the two approved models (AGT-04 D6). Errors leave
// here normalized: no provider payload, prompt or key travels with them.

import type { BaseMessage } from '@langchain/core/messages';
import { ChatGroq } from '@langchain/groq';
import { ChatOpenAI } from '@langchain/openai';
import type { AttemptRequest, AttemptUsage } from '../budget/contracts.js';
import { ModelTransientFailure } from '../runtime/model-port.js';
import type { ChatCompletion } from './dialogue-model.js';
import { DIALOGUE_PROMPT_VERSION } from './dialogue-prompt.js';
import { DIALOGUE_TOOLS } from './dialogue-tools.js';

/** Reasoning tokens included. */
export const MAX_OUTPUT_TOKENS = 1_024;
/** Leaves room for the single retry inside the 30-second run. */
const CALL_TIMEOUT_MS = 12_000;

export interface ProviderUsage extends AttemptUsage {
  readonly cachedInputTokens: number;
}

export interface ChatProvider {
  readonly id: string;
  readonly model: string;
  readonly price: AttemptRequest['price'];
  complete(
    messages: readonly BaseMessage[],
    maxOutputTokens: number,
    signal: AbortSignal,
    textOnly?: boolean,
  ): Promise<{ completion: ChatCompletion; usage: ProviderUsage | null }>;
}

interface RawMessage {
  readonly text: string;
  readonly tool_calls?: readonly { name: string; args: unknown }[];
  readonly invalid_tool_calls?: readonly unknown[];
  readonly usage_metadata?: {
    input_tokens: number;
    output_tokens: number;
    input_token_details?: { cache_read?: number };
  };
  readonly response_metadata?: Record<string, unknown>;
}

function cachedTokens(message: RawMessage): number {
  const raw = message.response_metadata?.usage as
    { prompt_tokens_details?: { cached_tokens?: number } } | undefined;
  return (
    message.usage_metadata?.input_token_details?.cache_read ??
    raw?.prompt_tokens_details?.cached_tokens ??
    0
  );
}

function toResult(message: RawMessage) {
  const { usage_metadata: usage, tool_calls: calls = [] } = message;
  const [call] = calls;
  // Unparseable arguments: nothing usable, but the tokens were spent.
  const malformed = !call && (message.invalid_tool_calls?.length ?? 0) > 0;
  return {
    completion: {
      text: message.text,
      toolCall: malformed
        ? { name: '', args: null }
        : call
          ? { name: call.name, args: call.args }
          : null,
    },
    usage: usage
      ? {
          inputTokens: usage.input_tokens,
          outputTokens: usage.output_tokens,
          cachedInputTokens: cachedTokens(message),
        }
      : null,
  };
}

function header(error: object, name: string): string | undefined {
  const headers = (error as { headers?: unknown }).headers;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const value = (headers as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value : undefined;
}

/** Never rethrows the original: it may quote the request. */
function normalized(error: unknown, signal: AbortSignal): Error {
  if (signal.aborted) return new DOMException('aborted', 'AbortError');
  if (!(error instanceof Error)) return new Error('model_call_failed');
  const { status, name, message } = error as Error & { status?: unknown };
  if (status === 429) {
    const seconds = Number(header(error, 'retry-after'));
    return new ModelTransientFailure('rate_limited', {
      retryAfterMs: seconds > 0 ? Math.ceil(seconds * 1_000) : 0,
    });
  }
  if (
    status === 400 &&
    /tool_use_failed|Failed to call a function|Tool call validation failed/i.test(
      message,
    )
  )
    return new ModelTransientFailure('malformed_output');
  if (
    (typeof status === 'number' && status >= 500) ||
    status === 408 ||
    (status === undefined &&
      /Timeout|Connection/i.test(`${name} ${error.constructor.name}`))
  )
    return new ModelTransientFailure('unavailable');
  return new Error(
    `model_call_rejected_${typeof status === 'number' ? status : 'unknown'}`,
  );
}

export interface ProviderTransport {
  /** Test seam, and where a caller may read rate-limit headers. */
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export function createGroqProvider(
  apiKey: string,
  transport: ProviderTransport = {},
): ChatProvider {
  const model = new ChatGroq({
    apiKey,
    model: 'openai/gpt-oss-20b',
    reasoningEffort: 'low',
    temperature: 0.2,
    streaming: false,
    maxRetries: 0,
    timeout: transport.timeoutMs ?? CALL_TIMEOUT_MS,
    ...(transport.fetch ? { fetch: transport.fetch } : {}),
  });
  return {
    id: 'groq',
    model: 'openai/gpt-oss-20b',
    // Paid on-demand rates; the Free Tier is accounted as if it were billed.
    price: {
      version: 'groq-gpt-oss-20b-2026-12',
      inputMicroUsdPerMillion: 170_000,
      outputMicroUsdPerMillion: 360_000,
    },
    async complete(messages, maxOutputTokens, signal, textOnly = false) {
      try {
        const runner = textOnly
          ? model
          : model.bindTools(DIALOGUE_TOOLS, {
              max_completion_tokens: maxOutputTokens,
            });
        const reply = await runner.invoke([...messages], { signal });
        return toResult(reply as unknown as RawMessage);
      } catch (error) {
        throw normalized(error, signal);
      }
    },
  };
}

export function createOpenAiProvider(
  apiKey: string,
  transport: ProviderTransport = {},
): ChatProvider {
  return {
    id: 'openai',
    model: 'gpt-6-luna',
    // Cache writes cost more than plain input; reserve at that rate.
    price: {
      version: 'openai-gpt-6-luna-2026-12',
      inputMicroUsdPerMillion: 125_000,
      outputMicroUsdPerMillion: 500_000,
    },
    async complete(messages, maxOutputTokens, signal, textOnly = false) {
      const model = new ChatOpenAI({
        apiKey,
        model: 'gpt-6-luna',
        useResponsesApi: true,
        zdrEnabled: true,
        reasoning: { effort: 'low' },
        maxTokens: maxOutputTokens,
        maxRetries: 0,
        timeout: transport.timeoutMs ?? CALL_TIMEOUT_MS,
        promptCacheKey: DIALOGUE_PROMPT_VERSION,
        ...(transport.fetch
          ? { configuration: { fetch: transport.fetch } }
          : {}),
      });
      try {
        const runner = textOnly
          ? model
          : model.bindTools(DIALOGUE_TOOLS, { parallel_tool_calls: false });
        const reply = await runner.invoke([...messages], { signal });
        return toResult(reply as unknown as RawMessage);
      } catch (error) {
        throw normalized(error, signal);
      }
    },
  };
}
