import { StateSchema } from '@langchain/langgraph';
import { z } from 'zod';

/** Backend-derived thread id. Callers never supply a checkpoint or thread id. */
export function conversationThreadKey(
  tenantId: string,
  conversationId: string,
): string {
  return `v1:${tenantId.toLowerCase()}:${conversationId.toLowerCase()}`;
}

export const ConversationState = new StateSchema({
  version: z.literal(1).default(1),
  batchId: z.string().default(''),
  controlRevision: z.string().default(''),
  deadlineMs: z.number().default(0),
  route: z
    .enum(['run', 'reply', 'tool', 'handoff', 'superseded', 'failed'])
    .default('run'),
  failureCode: z
    .enum(['', 'timeout', 'invalid_response', 'unavailable'])
    .default(''),
  operands: z.tuple([z.number(), z.number()]).nullable().default(null),
  toolSum: z.number().nullable().default(null),
  toolCalls: z.number().int().nonnegative().default(0),
});

export type ConversationUpdate = typeof ConversationState.Update;
