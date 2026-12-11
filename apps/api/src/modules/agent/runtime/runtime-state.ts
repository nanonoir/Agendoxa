import { createHash } from 'node:crypto';
import { StateSchema } from '@langchain/langgraph';
import { z } from 'zod';
import type { ConversationBatch } from '../contracts/conversation-runtime.js';
import type { DraftToolOutcome, ToolProposal } from '../tools/contracts.js';

export const CONVERSATION_STATE_VERSION = 2 as const;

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

const pendingToolSchema = z
  .custom<ToolProposal>(
    (value) => typeof value === 'object' && value !== null && 'name' in value,
  )
  .nullable()
  .default(null);

const toolOutcomeSchema = z
  .custom<DraftToolOutcome>(
    (value) => typeof value === 'object' && value !== null && 'kind' in value,
  )
  .nullable()
  .default(null);

/**
 * Bounded, minimal checkpoint state (v2, D4A).
 * Never stores CustomerContext authority/scopes, credentials, or raw payloads.
 */
export const ConversationState = new StateSchema({
  version: z
    .literal(CONVERSATION_STATE_VERSION)
    .default(CONVERSATION_STATE_VERSION),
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
  pendingTool: pendingToolSchema,
  toolOutcome: toolOutcomeSchema,
  toolCalls: z.number().int().nonnegative().default(0),
  /** Id confirmed by the artifact owner; never the draft or summary text. */
  artifactId: z.string().default(''),
});

export type ConversationUpdate = typeof ConversationState.Update;
