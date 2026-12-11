export const HISTORY_TOKEN_BUDGET = 4_000;

export interface ModelHistoryMessage {
  readonly author: 'CUSTOMER' | 'HUMAN' | 'AI';
  readonly text: string | null;
}

export interface HistoryMessage extends ModelHistoryMessage {
  readonly messageId: string;
  readonly currentBatch: boolean;
}

/** Counts the complete model-visible history, including formatting overhead. */
export type CountHistoryTokens = (
  messages: readonly ModelHistoryMessage[],
) => number;

/** Names the connection may use, with the IDs the model never sees. */
export interface AgentDirectory {
  readonly services: readonly { readonly id: string; readonly name: string }[];
  readonly professionals: readonly {
    readonly id: string;
    readonly name: string;
  }[];
}

/** Verified facts about the requester. No restriction labels or contact data. */
export interface AgentCustomerProfile {
  readonly fullName: string | null;
  readonly customerSince: string;
  readonly completedCount: number;
  readonly lastVisitAt: string | null;
  readonly usualService: string | null;
  readonly usualProfessional: string | null;
  readonly upcomingCount: number;
}

export type BudgetedHistory =
  | {
      readonly kind: 'ready';
      readonly messages: readonly ModelHistoryMessage[];
      readonly business?: AgentBusinessContext;
      readonly directory?: AgentDirectory;
      readonly customer?: AgentCustomerProfile;
    }
  | {
      readonly kind: 'unusable';
      readonly reason: 'missing_evidence' | 'required_history_over_budget';
    };

/** Requires complete batch and owner-selected confirmation evidence; no partial text. */
export function budgetHistory(
  ordered: readonly HistoryMessage[],
  confirmationMessageIds: readonly string[],
  countTokens: CountHistoryTokens,
  budget = HISTORY_TOKEN_BUDGET,
): BudgetedHistory {
  if (!Number.isSafeInteger(budget) || budget <= 0) {
    throw new Error('Invalid history token budget');
  }
  const presentIds = new Set(ordered.map(({ messageId }) => messageId));
  if (
    presentIds.size !== ordered.length ||
    !ordered.some(({ currentBatch }) => currentBatch) ||
    confirmationMessageIds.some((id) => !presentIds.has(id))
  ) {
    return { kind: 'unusable', reason: 'missing_evidence' };
  }
  const requiredConfirmations = new Set(confirmationMessageIds);
  const keep = ordered.map(
    ({ messageId, currentBatch }) =>
      currentBatch || requiredConfirmations.has(messageId),
  );
  const projection = () =>
    ordered
      .filter((_, index) => keep[index])
      .map(({ author, text }) => ({ author, text }));
  const fits = (messages: readonly ModelHistoryMessage[]) => {
    const tokens = countTokens(messages);
    if (!Number.isSafeInteger(tokens) || tokens < 0) {
      throw new Error('Invalid history token count');
    }
    return tokens <= budget;
  };
  let best = projection();
  if (!fits(best)) {
    return { kind: 'unusable', reason: 'required_history_over_budget' };
  }
  for (let index = ordered.length - 1; index >= 0; index--) {
    if (keep[index]) continue;
    keep[index] = true;
    const next = projection();
    // Retain a recent suffix plus required evidence, not scattered old turns.
    if (!fits(next)) break;
    best = next;
  }
  return { kind: 'ready', messages: best };
}
import type { AgentBusinessContext } from './business-clock.js';
