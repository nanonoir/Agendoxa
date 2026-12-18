import { sql } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  AgentHistoryMessage,
  AgentHistoryQuery,
  AgentHistoryReader,
  AgentSenderDisplayName,
} from '../../../contracts/agent-history.js';

const customerWindowSize = 10;
const confirmedOutbound = sql`
  m.direction = 'OUTBOUND' AND (
    (m.author_kind = 'HUMAN'
      AND m.authorship_evidence = 'provider_confirmed_native_human'
      AND m.provider_message_id IS NOT NULL)
    OR EXISTS (
      SELECT 1 FROM outbound_dispatches d
      WHERE d.tenant_id = m.tenant_id AND d.connection_id = m.connection_id
        AND d.conversation_id = m.conversation_id AND d.message_id = m.id
        AND d.provider_message_id = m.provider_message_id
        AND ((m.author_kind = 'AI' AND d.source_kind = 'AI_REPLY')
          OR (m.author_kind = 'HUMAN' AND d.source_kind = 'CRM_MANUAL'))
        AND NOT d.delivery_contradiction
        AND d.dispatch_status IN ('ACCEPTED', 'DELIVERED', 'READ')
    )
  )
`;

export class DrizzleAgentHistory implements AgentHistoryReader {
  async readSenderDisplayNameInScope(
    scope: TransactionScope,
    input: Pick<
      AgentHistoryQuery,
      'tenantId' | 'connectionId' | 'conversationId' | 'requesterId'
    >,
  ): Promise<AgentSenderDisplayName | null> {
    const { tenantId, connectionId, conversationId, requesterId } = input;
    const result = await tenantTransactionOf(scope, tenantId).execute<{
      name: string;
      source: AgentSenderDisplayName['source'];
    }>(sql`
      SELECT i.display_name AS name, i.display_name_source AS source
      FROM conversations c
      JOIN channel_external_identities i
        ON i.tenant_id = c.tenant_id AND i.id = c.external_identity_id
      JOIN customers cu ON cu.tenant_id = c.tenant_id AND cu.id = c.customer_id
      WHERE c.tenant_id = ${tenantId} AND c.connection_id = ${connectionId}
        AND c.id = ${conversationId} AND c.customer_id = ${requesterId}
        AND i.display_name IS NOT NULL AND cu.deletion_status <> 'EXECUTED'
    `);
    const row = result.rows[0];
    return row ? { name: row.name, source: row.source } : null;
  }

  async readInScope(
    scope: TransactionScope,
    input: AgentHistoryQuery,
  ): Promise<readonly AgentHistoryMessage[] | null> {
    const { tenantId, connectionId, conversationId, requesterId, batchId } =
      input;
    const tx = tenantTransactionOf(scope, tenantId);
    // The tenant guard serializes initial capture and replays. Recheck current
    // ownership even when a projection exists. Capture only the model-facing
    // fields: reconciliation can rewrite/remove the source message, so selected
    // IDs alone cannot reproduce the authorized projection.
    const result = await tx.execute<{ projection: AgentHistoryMessage[] }>(sql`
      WITH batch AS (
        SELECT b.id, b.tenant_id, b.message_ids, b.created_at, c.customer_id
        FROM conversation_batches b
        JOIN conversations c ON c.tenant_id = b.tenant_id
          AND c.id = b.conversation_id AND c.connection_id = b.connection_id
        WHERE b.tenant_id = ${tenantId} AND b.connection_id = ${connectionId}
          AND b.conversation_id = ${conversationId} AND b.id = ${batchId}
          AND c.customer_id = ${requesterId}
      ), frozen AS (
        SELECT h.requester_id, h.projection
        FROM agent_batch_histories h JOIN batch b
          ON h.tenant_id = b.tenant_id AND h.batch_id = b.id
      ), pending AS (
        SELECT * FROM batch WHERE NOT EXISTS (SELECT 1 FROM frozen)
      ), batch_members AS (
        SELECT m.id, m.occurred_at
        FROM messages m CROSS JOIN pending b
        WHERE m.tenant_id = ${tenantId} AND m.connection_id = ${connectionId}
          AND m.conversation_id = ${conversationId} AND m.batch_id = b.id
          AND m.direction = 'INBOUND' AND m.author_kind = 'CUSTOMER'
          AND b.message_ids ? m.id::text
      ), cutoff AS (
        SELECT id, occurred_at FROM batch_members
        WHERE (SELECT count(*) FROM batch_members) =
          (SELECT jsonb_array_length(message_ids) FROM pending)
        ORDER BY occurred_at DESC, id DESC LIMIT 1
      ), recent_customers AS (
        SELECT m.id, m.occurred_at
        FROM messages m CROSS JOIN cutoff CROSS JOIN pending b
        WHERE m.tenant_id = ${tenantId} AND m.connection_id = ${connectionId}
          AND m.conversation_id = ${conversationId}
          AND m.direction = 'INBOUND' AND m.author_kind = 'CUSTOMER'
          AND m.received_at <= b.created_at
          AND (m.occurred_at, m.id) <= (cutoff.occurred_at, cutoff.id)
        ORDER BY m.occurred_at DESC, m.id DESC LIMIT ${customerWindowSize}
      ), window_start AS (
        SELECT id, occurred_at FROM recent_customers ORDER BY occurred_at, id LIMIT 1
      ), selected AS (
        SELECT m.id AS "messageId", m.author_kind AS author,
          CASE WHEN m.content_kind = 'TEXT' THEN m.body ELSE NULL END AS text,
          bm.id IS NOT NULL AS "currentBatch", m.occurred_at
        FROM messages m
        CROSS JOIN cutoff CROSS JOIN window_start w CROSS JOIN pending b
        LEFT JOIN batch_members bm ON bm.id = m.id
        LEFT JOIN recent_customers rc ON rc.id = m.id
        WHERE m.tenant_id = ${tenantId} AND m.connection_id = ${connectionId}
          AND m.conversation_id = ${conversationId}
          AND (
            bm.id IS NOT NULL OR rc.id IS NOT NULL OR (
              (${confirmedOutbound})
              AND m.received_at <= b.created_at
              AND (m.occurred_at, m.id) BETWEEN (w.occurred_at, w.id)
                AND (cutoff.occurred_at, cutoff.id)
            )
          )
      ), captured AS (
        INSERT INTO agent_batch_histories (tenant_id, batch_id, requester_id, projection)
        SELECT b.tenant_id, b.id, b.customer_id,
          jsonb_agg(jsonb_build_object(
            'messageId', s."messageId", 'author', s.author,
            'text', s.text, 'currentBatch', s."currentBatch"
          ) ORDER BY s.occurred_at, s."messageId")
        FROM pending b CROSS JOIN selected s
        GROUP BY b.tenant_id, b.id, b.customer_id
        RETURNING projection
      )
      SELECT projection FROM captured
      UNION ALL
      SELECT projection FROM frozen f WHERE f.requester_id = ${requesterId}
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_to_recordset(f.projection) p("messageId" uuid, author text, text text)
          WHERE NOT EXISTS (
            SELECT 1 FROM messages m
            WHERE m.tenant_id = ${tenantId} AND m.connection_id = ${connectionId}
              AND m.conversation_id = ${conversationId} AND m.id = p."messageId"
              AND m.author_kind::text = p.author
              AND (CASE WHEN m.content_kind = 'TEXT' THEN m.body ELSE NULL END)
                IS NOT DISTINCT FROM p.text
              AND ((p.author = 'CUSTOMER' AND m.direction = 'INBOUND')
                OR (${confirmedOutbound}))
          )
        )
    `);
    return result.rows[0]?.projection ?? null;
  }
}
