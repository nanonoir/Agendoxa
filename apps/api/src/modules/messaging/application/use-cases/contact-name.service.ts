// Saved contact-name lookup and periodic refresh (BR-CLI-01, ND-5A, CON-03 §9).
//
// - `contact.name-lookup.v1`: asks the provider for the name the business
//   phone saved for ONE sender identity of ONE connection of the tenant, outside
//   any database transaction, and stores it as the `ADDRESS_BOOK` name. It runs
//   after a new sender wrote (`generation: initial`) and from the periodic
//   refresh (`generation: refresh-<interval bucket>`).
// - The refresh reconciler only considers senders who wrote on ACTIVE and
//   CONNECTED connections, in bounded batches, at most once per interval.
// - Failures keep the current (push) name and never touch intake. A provider
//   failure is retried by the queue; the last attempt records the lookup time
//   so a permanently failing sender cannot starve the rest of the batch.
// - Jobs may be disabled: the worker is then null and nothing is registered.

import type { OnModuleInit } from '@nestjs/common';
import {
  createScheduledAction,
  SAFE_DB_RETRY_POLICY,
  type JobExecutionContext,
  type ReconciliationRunner,
  type ScheduledAction,
  type SchedulerPort,
} from '../../../../platform/jobs/index.js';
import type { PgBossWorkerService } from '../../../../platform/jobs/pg-boss-worker.service.js';
import type { TransactionRunner } from '../../../../platform/transactions/transaction-runner.js';
import type { ChannelConnectionRepository } from '../ports/channel-connection.repository.js';
import type { MessagingContactDirectoryPort } from '../ports/messaging-contacts.port.js';

/** A sender is looked up again once this long after its last lookup (`saved_name_checked_at`, never moved by push-name writes). */
export const CONTACT_NAME_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;
/** The worker reconciles every minute; the refresh scan runs at most this often. */
export const CONTACT_NAME_SCAN_MIN_GAP_MS = 15 * 60 * 1000;
export const CONTACT_NAME_REFRESH_BATCH = 25;

export class ContactNameService implements OnModuleInit, ReconciliationRunner {
  readonly name = 'contact-name-refresh';
  private lastScanAt = 0;

  constructor(
    private readonly worker: PgBossWorkerService | null,
    private readonly transactions: TransactionRunner,
    private readonly connections: ChannelConnectionRepository,
    private readonly scheduler: SchedulerPort,
    private readonly contacts: MessagingContactDirectoryPort | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  onModuleInit(): void {
    if (!this.worker || !this.contacts) {
      return;
    }
    this.worker.registerHandler(
      'contact.name-lookup.v1',
      (action, context) => this.handleLookup(action, context),
      SAFE_DB_RETRY_POLICY,
    );
    this.worker.registerReconciler(this);
  }

  async handleLookup(
    action: ScheduledAction,
    context?: Pick<JobExecutionContext, 'attempt' | 'maxAttempts'>,
  ): Promise<void> {
    if (!this.contacts) {
      return;
    }
    const { tenantId, targetId: identityId } = action;
    const target = await this.transactions.runInTenant(tenantId, (scope) =>
      this.connections.findExternalIdentityForNameLookup(
        scope,
        tenantId,
        identityId,
      ),
    );
    // Gone, retired connection or erased customer: nothing to look up or show.
    if (!target?.eligible) {
      return;
    }

    const result = await this.contacts.readSavedContactName({
      tenantId: target.tenantId,
      connectionId: target.connectionId,
      providerInstanceKey: target.providerInstanceKey,
      externalSenderId: target.externalSenderId,
    });

    if (
      result.kind === 'unavailable' &&
      result.reason === 'failed' &&
      context !== undefined &&
      context.attempt < context.maxAttempts
    ) {
      // Transient provider failure: let the queue retry; keep the push name.
      throw new Error('contact_name_provider_unavailable');
    }

    await this.transactions.runInTenant(tenantId, (scope) =>
      this.connections.recordSavedNameLookup(scope, {
        tenantId,
        identityId,
        ...(result.kind === 'found' ? { name: result.name } : {}),
        now: this.now(),
      }),
    );
  }

  /** Re-schedules lookups for senders that wrote and were not checked lately. */
  async reconcileDue(): Promise<void> {
    if (!this.contacts) {
      return;
    }
    const now = this.now();
    if (now.getTime() - this.lastScanAt < CONTACT_NAME_SCAN_MIN_GAP_MS) {
      return;
    }
    this.lastScanAt = now.getTime();

    const due = await this.connections.listIdentitiesDueForNameRefresh(
      new Date(now.getTime() - CONTACT_NAME_REFRESH_INTERVAL_MS),
      CONTACT_NAME_REFRESH_BATCH,
    );
    const bucket = Math.floor(now.getTime() / CONTACT_NAME_REFRESH_INTERVAL_MS);
    for (const candidate of due) {
      await this.transactions.runInTenant(candidate.tenantId, (scope) =>
        this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId: candidate.tenantId,
            kind: 'contact.name-lookup.v1',
            targetId: candidate.identityId,
            generation: `refresh-${bucket}`,
            dueAt: now.toISOString(),
          }),
        ),
      );
    }
  }
}
