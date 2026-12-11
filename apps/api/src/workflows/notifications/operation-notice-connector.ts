// Recoverable link between durable commercial results and internal CRM notices
// (NOT-01, AGT-03b, BR-NOT-12 / INV-NOT-09). No job kind of its own: existing
// handlers call it, and whatever stays pending is retried on the next call.

import { Logger } from '@nestjs/common';
import type {
  InternalNoticeProjector,
  InternalOperationNotice,
} from '../../modules/notifications/contracts/internal-operation-notices.js';
import type { TransactionRunner } from '../../platform/transactions/transaction-runner.js';
import type { PendingOperationNotices } from './pending-operation-notices.port.js';

export const OPERATION_NOTICE_PAGE_SIZE = 50;
export const OPERATION_NOTICE_MAX_PAGES = 4;

export interface OperationNoticePass {
  /** Facts whose notice is durable and acknowledged in the source. */
  readonly projected: number;
  /** Something stayed pending: a rejected fact or a dependency failure. */
  readonly failed: boolean;
}

export class OperationNoticeConnector {
  private readonly logger = new Logger(OperationNoticeConnector.name);

  constructor(
    private readonly source: PendingOperationNotices | null,
    private readonly projector: Pick<InternalNoticeProjector, 'project'>,
    private readonly transactions: TransactionRunner,
  ) {}

  /**
   * Projects the pending facts of one tenant. Never rejects. Call it after the
   * commercial transaction committed, never inside an open one.
   *
   * The notice store writes on its own connection, so a fact is projected
   * first and acknowledged afterwards: at-least-once, made idempotent by the
   * `(tenantId, operationId)` key of the notice.
   */
  async projectPending(tenantId: string): Promise<OperationNoticePass> {
    const source = this.source;
    if (!source) return { projected: 0, failed: false };

    let projected = 0;
    // Left pending by this pass: later pages must look past them.
    const skipped = new Set<string>();
    try {
      for (let page = 0; page < OPERATION_NOTICE_MAX_PAGES; page += 1) {
        const limit = OPERATION_NOTICE_PAGE_SIZE + skipped.size;
        const facts = await this.transactions.runInTenant(tenantId, (scope) =>
          source.listPending(scope, { tenantId, limit }),
        );

        const done: string[] = [];
        let unpublished = 0;
        for (const fact of facts) {
          if (skipped.has(fact.operationId)) continue;
          const outcome = await this.projectOne(tenantId, fact);
          if (outcome === 'projected') {
            done.push(fact.operationId);
            continue;
          }
          skipped.add(fact.operationId);
          if (outcome === 'unpublished') unpublished += 1;
        }

        if (done.length > 0) {
          await this.transactions.runInTenant(tenantId, (scope) =>
            source.markProjected(scope, { tenantId, operationIds: done }),
          );
          projected += done.length;
        }

        if (facts.length < limit) break;
        // Nothing could be published: leave the rest for the next pass.
        if (unpublished > 0 && done.length === 0) break;
      }
    } catch {
      this.logger.warn({
        event: 'operation_notice_pass_failed',
        tenantId,
        projected,
        pending: skipped.size,
      });
      return { projected, failed: true };
    }
    return { projected, failed: skipped.size > 0 };
  }

  /** Logs identifiers only: driver errors carry SQL and parameters. */
  private async projectOne(
    tenantId: string,
    fact: InternalOperationNotice,
  ): Promise<'projected' | 'rejected' | 'unpublished'> {
    let reason: 'rejected' | 'unpublished' = 'rejected';
    try {
      if (fact.tenantId.toLowerCase() === tenantId.toLowerCase()) {
        await this.projector.project(fact);
        return 'projected';
      }
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.name !== 'InvalidInternalNoticeError'
      ) {
        reason = 'unpublished';
      }
    }
    this.logger.warn({
      event: 'operation_notice_projection_failed',
      tenantId,
      operationId: fact.operationId,
      reason,
    });
    return reason;
  }
}
