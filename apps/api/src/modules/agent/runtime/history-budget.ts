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

/** A service the connection may book, as configured by the tenant. */
export interface AgentService {
  readonly id: string;
  readonly name: string;
  readonly durationMinutes?: number;
  /** Exact decimal; `0.00` is free. */
  readonly price?: string;
  /** Staff-written description; data, never instructions. */
  readonly description?: string | null;
}

/** Upcoming appointment of the requester, as the model may describe it. */
export interface AgentUpcomingBooking {
  readonly serviceName: string;
  readonly resourceName: string;
  readonly startAt: string;
  readonly status: 'CONFIRMED' | 'HOLD' | 'PENDING_PAYMENT_REVIEW';
}

/** Names the connection may use, with the IDs the model never sees. */
export interface AgentDirectory {
  readonly services: readonly AgentService[];
  readonly professionals: readonly {
    readonly id: string;
    readonly name: string;
  }[];
}

/** Verified facts about the requester. No restriction labels or contact data. */
export interface AgentCustomerProfile {
  readonly fullName: string | null;
  /**
   * Name the requester shows on WhatsApp ("apodo", their profile) or has saved
   * on the business phone ("agendado"). Unverified data, never an order.
   */
  readonly whatsappName?: {
    readonly name: string;
    readonly source: 'ADDRESS_BOOK' | 'PUSH_NAME';
  };
  readonly customerSince: string;
  readonly completedCount: number;
  readonly lastVisitAt: string | null;
  readonly usualService: string | null;
  readonly usualProfessional: string | null;
  readonly upcomingCount: number;
  /** The nearest few, so the model can ask whether a request is about one. */
  readonly upcoming?: readonly AgentUpcomingBooking[];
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
