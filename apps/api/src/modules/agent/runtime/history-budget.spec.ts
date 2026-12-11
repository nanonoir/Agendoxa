import { describe, expect, it } from 'vitest';
import {
  budgetHistory,
  type CountHistoryTokens,
  type HistoryMessage,
} from './history-budget.js';

const rows: HistoryMessage[] = [
  {
    messageId: 'extra',
    author: 'CUSTOMER',
    text: 'older',
    currentBatch: false,
  },
  { messageId: 'proof', author: 'AI', text: 'terms', currentBatch: false },
  {
    messageId: 'large',
    author: 'HUMAN',
    text: 'a long optional history turn',
    currentBatch: false,
  },
  { messageId: 'new', author: 'HUMAN', text: 'latest', currentBatch: false },
  { messageId: 'batch', author: 'CUSTOMER', text: 'yes', currentBatch: true },
];
// This tokenizer double charges one unit of framing per message.
const count: CountHistoryTokens = (messages) =>
  messages.reduce((total, { text }) => total + (text?.length ?? 0) + 1, 0);

describe('budgetHistory', () => {
  it('keeps confirmation and batch intact and does not reveal internal IDs', () => {
    expect(budgetHistory(rows, ['proof'], count, 17)).toEqual({
      kind: 'ready',
      messages: [
        { author: 'AI', text: 'terms' },
        { author: 'HUMAN', text: 'latest' },
        { author: 'CUSTOMER', text: 'yes' },
      ],
    });
  });

  it('rejects missing evidence rather than asking the model on a partial batch', () => {
    expect(budgetHistory(rows, ['not-loaded'], count)).toEqual({
      kind: 'unusable',
      reason: 'missing_evidence',
    });
    expect(budgetHistory(rows.slice(0, -1), [], count)).toEqual({
      kind: 'unusable',
      reason: 'missing_evidence',
    });
  });

  it('rejects required overflow without truncating terms or the batch', () => {
    expect(budgetHistory(rows, ['proof'], count, 9)).toEqual({
      kind: 'unusable',
      reason: 'required_history_over_budget',
    });
  });
});
