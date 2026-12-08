import { createHash } from 'node:crypto';
import { StateSchema } from '@langchain/langgraph';
import { z } from 'zod';
import type { ConversationBatch } from '../contracts/conversation-runtime.js';

/** Backend-derived thread id. Callers never supply a checkpoint or thread id. */
export function conversationThreadKey(
  tenantId: string,
  conversationId: string,
): string {
  return `v1:${tenantId.toLowerCase()}:${conversationId.toLowerCase()}`;
}

function lower(values: readonly string[]): string[] {
  return values.map((value) => value.toLowerCase());
}

/** Ordered trusted fields only. The checkpoint stores the hash, not the messages. */
export function batchFingerprint(batch: ConversationBatch): string {
  const { context } = batch;
  return createHash('sha256')
    .update(
      JSON.stringify([
        batch.version,
        batch.batchId.toLowerCase(),
        batch.deadlineAt,
        context.tenantId.toLowerCase(),
        context.connectionId.toLowerCase(),
        context.conversationId.toLowerCase(),
        context.requesterId.toLowerCase(),
        context.controlRevision,
        lower(batch.messageIds),
        lower(context.sourceMessageIds),
      ]),
    )
    .digest('hex');
}

export const ConversationState = new StateSchema({
  version: z.literal(1).default(1),
  batchId: z.string().default(''),
  fingerprint: z.string().default(''),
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
