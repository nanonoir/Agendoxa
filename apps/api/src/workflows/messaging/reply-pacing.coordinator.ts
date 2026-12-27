// Handles `conversation.pacing-wake.v1`: asks Booking which waiting customers
// hold a slot and passes that urgency into Messaging, which owns the queue
// (design msg-waha "Ports and ownership"). Messaging never reads Booking tables.

import type { OnModuleInit } from '@nestjs/common';
import type { ActiveHoldReader } from '../../modules/bookings/contracts/active-hold-reader.js';
import type { ReplyValidityVerifier } from '../../modules/messaging/application/ports/reply-validity.port.js';
import type { SendPacingService } from '../../modules/messaging/application/use-cases/send-pacing.service.js';
import type { ReplyPacingService } from '../../modules/messaging/application/use-cases/reply-pacing.service.js';
import {
  SAFE_DB_RETRY_POLICY,
  type ScheduledAction,
} from '../../platform/jobs/index.js';
import type { PgBossWorkerService } from '../../platform/jobs/pg-boss-worker.service.js';

export class ReplyPacingCoordinator implements OnModuleInit {
  constructor(
    private readonly worker: PgBossWorkerService | null,
    private readonly pacing: ReplyPacingService | null,
    private readonly holds: ActiveHoldReader,
    private readonly now: () => Date = () => new Date(),
    private readonly sendPacing: SendPacingService | null = null,
    private readonly validity: ReplyValidityVerifier | null = null,
  ) {}

  onModuleInit(): void {
    if (this.validity) this.sendPacing?.useValidityVerifier(this.validity);
    if (!this.worker || !this.pacing) return;
    this.worker.registerHandler(
      'conversation.pacing-wake.v1',
      (action) => this.handleWake(action),
      SAFE_DB_RETRY_POLICY,
    );
  }

  async handleWake(action: ScheduledAction): Promise<void> {
    const generation = Number(action.generation);
    if (!this.pacing || !Number.isInteger(generation)) return;
    const ref = {
      tenantId: action.tenantId,
      connectionId: action.targetId,
    };
    const targets = await this.pacing.listUrgencyTargets(ref);
    const customerIds = targets.flatMap(({ customerId }) =>
      customerId ? [customerId] : [],
    );
    const expiries = await this.holds.listActiveHoldExpiries(
      ref.tenantId,
      customerIds,
      this.now(),
    );
    await this.pacing.runWake(ref, generation, expiries);
  }
}
