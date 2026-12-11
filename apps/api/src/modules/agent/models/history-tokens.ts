import { Tiktoken } from 'js-tiktoken/lite';
import o200k from 'js-tiktoken/ranks/o200k_base';
import type { ModelHistoryMessage } from '../runtime/history-budget.js';

/** Role markers and separators around one chat message in both model formats. */
const MESSAGE_OVERHEAD_TOKENS = 6;

let encoder: Tiktoken | undefined;

/**
 * o200k_base: the tokenizer of GPT-6, and the base of the o200k_harmony one
 * GPT-OSS uses, which differs only in special tokens. Text is never read as a
 * special token.
 */
export function countTextTokens(text: string): number {
  encoder ??= new Tiktoken(o200k);
  return encoder.encode(text, [], []).length;
}

export function countHistoryTokens(
  messages: readonly ModelHistoryMessage[],
): number {
  return messages.reduce(
    (sum, { text }) =>
      sum + MESSAGE_OVERHEAD_TOKENS + countTextTokens(text ?? ''),
    0,
  );
}
