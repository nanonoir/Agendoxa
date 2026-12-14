// Human intervention, independent AI controls, authorized escalation facade,
// and fresh conversation authority resolution (MSG-07 #116, ADR-0003, BR-HND-01..07,
// INV-MSG-04..10, BR-AUD-01).

import { randomUUID } from 'node:crypto';
import type {
  ChannelConnection,
  ClearAmbiguityRequest,
  ConversationControlState,
  HandbackConversationRequest,
  TakeoverConversationRequest,
  TenantAiSettings,
  UpdateChannelConnectionControlsRequest,
  UpdateTenantAiSettingsRequest,
} from '@agendoxa/shared';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
import {
  createScheduledAction,
  type SchedulerPort,
} from '../../../../platform/jobs/index.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../../platform/transactions/transaction-runner.js';
import type { ChannelConnectionRepository } from '../ports/channel-connection.repository.js';
import type { MessagingAuditWriter } from '../ports/messaging-audit.port.js';
import type {
  ConversationRowState,
  MessagingIntakeRepository,
} from '../ports/messaging-intake.repository.js';
import {
  ChannelConnectionNotFoundError,
  ChannelConnectionStateError,
  ConversationNotFoundError,
} from '../../domain/messaging-errors.js';
import {
  MESSAGING_PERMISSIONS,
  toChannelConnectionDto,
} from './channel-connections.service.js';

const MAX_ESCALATION_SUMMARY_LENGTH = 500;

function isJobsDisabledError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('JOBS_ENABLED=false');
}

export type EscalationReason =
  'REQUESTED' | 'UNRESOLVED' | 'TOOL_FAILURE' | 'BOOKING_CHANGES_DISABLED';

export type ConversationAuthorityScope =
  | { readonly kind: 'GENERAL' }
  | { readonly kind: 'RESTRICTED'; readonly resourceIds: readonly string[] };

export type ConversationAuthorityDenialReason =
  | 'unauthorized_connection'
  | 'connection_paused'
  | 'connection_retired'
  | 'ai_disabled'
  | 'control_superseded'
  | 'takeover_active'
  | 'requester_not_found';

export type ConversationAuthorityResolution =
  | {
      readonly kind: 'authorized';
      readonly scope: ConversationAuthorityScope;
      readonly controlState: 'ACTIVE' | 'AMBIGUITY_SUSPENDED';
      readonly canAdmitNewMutations: boolean;
    }
  | {
      readonly kind: 'denied';
      readonly reason: ConversationAuthorityDenialReason;
    }
  | { readonly kind: 'unavailable' };

function toControlStateDto(
  row: ConversationRowState,
): ConversationControlState {
  return {
    controlMode: row.controlMode,
    handoffKind: row.handoffKind,
    handoffExpiresAt: row.handoffExpiresAt
      ? row.handoffExpiresAt.toISOString()
      : null,
    takenOverByMembershipId: row.takenOverByMembershipId,
    ambiguitySuspended: row.ambiguitySuspended,
    ambiguitySuspendedAt: row.ambiguitySuspendedAt
      ? row.ambiguitySuspendedAt.toISOString()
      : null,
    escalationReason: row.escalationReason,
    escalationSummary: row.escalationSummary,
    controlRevision: `rev-${row.controlRevision}`,
  };
}

export class HandoffControlsService {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly permissions: PermissionChecker,
    private readonly connections: ChannelConnectionRepository,
    private readonly intake: MessagingIntakeRepository,
    private readonly scheduler: SchedulerPort,
    private readonly audit: MessagingAuditWriter,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async getTenantAiSettings(context: TenantContext): Promise<TenantAiSettings> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_READ,
    );
    const state = await this.transactions.runInTenant(
      context.tenantId,
      (scope) => this.intake.readTenantAiState(scope, context.tenantId),
    );
    return {
      enabled: state.aiEnabled,
      disabledUntil: state.aiDisabledUntil
        ? state.aiDisabledUntil.toISOString()
        : null,
    };
  }

  /**
   * Admin-only global tenant AI switch (`BR-HND-04`, `INV-MSG-05`).
   * Restoring global AI ON never lifts active conversation takeovers,
   * connection AI flags, connection pause, or ambiguity suspension.
   */
  async updateTenantAiSettings(
    context: TenantContext,
    input: UpdateTenantAiSettingsRequest,
  ): Promise<TenantAiSettings> {
    await this.permissions.require(context, MESSAGING_PERMISSIONS.AI_MANAGE);
    const now = this.now();

    const updated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const next = await this.intake.updateTenantAiEnabled(
          scope,
          context.tenantId,
          input.enabled,
          now,
        );
        if (!input.enabled) {
          await this.intake.suppressUnbatchedEligibleMessages(scope, {
            tenantId: context.tenantId,
          });
        }
        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'tenant.ai_settings_updated',
          targetType: 'tenant',
          targetId: context.tenantId,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          metadata: { enabled: next.aiEnabled },
          occurredAt: now,
        });
        return next;
      },
    );

    return {
      enabled: updated.aiEnabled,
      disabledUntil: updated.aiDisabledUntil
        ? updated.aiDisabledUntil.toISOString()
        : null,
    };
  }

  /**
   * Per-connection AI, handoff preset (15/30/60m), and ambiguity policy controls.
   * Changing `handoffPresetMinutes` takes effect on the NEXT confirmed human
   * reply and NEVER alters an already-running handoff deadline (ADR-0003).
   */
  async updateConnectionControls(
    context: TenantContext,
    connectionId: string,
    input: UpdateChannelConnectionControlsRequest,
  ): Promise<ChannelConnection> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_MANAGE,
    );
    const now = this.now();

    const updated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const existing = await this.connections.findByIdForUpdate(
          scope,
          context.tenantId,
          connectionId,
        );
        if (!existing) {
          throw new ChannelConnectionNotFoundError();
        }
        if (existing.lifecycle === 'RETIRED') {
          throw new ChannelConnectionStateError('connection_state_changed');
        }

        const record = await this.connections.updateControls(
          scope,
          context.tenantId,
          connectionId,
          {
            ...(input.aiEnabled !== undefined
              ? { aiEnabled: input.aiEnabled }
              : {}),
            ...(input.handoffPresetMinutes !== undefined
              ? { handoffPresetMinutes: input.handoffPresetMinutes }
              : {}),
            ...(input.ambiguitySuspensionEnabled !== undefined
              ? { ambiguitySuspensionEnabled: input.ambiguitySuspensionEnabled }
              : {}),
            now,
          },
        );

        if (input.aiEnabled === false) {
          await this.intake.suppressUnbatchedEligibleMessages(scope, {
            tenantId: context.tenantId,
            connectionId,
          });
        }

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'channel_connection.controls_updated',
          targetType: 'channel_connection',
          targetId: record.id,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          metadata: {
            aiEnabled: record.aiEnabled,
            handoffPresetMinutes: record.handoffPresetMinutes,
            ambiguitySuspensionEnabled: record.ambiguitySuspensionEnabled,
          },
          occurredAt: now,
        });

        return record;
      },
    );

    return toChannelConnectionDto(updated);
  }

  /**
   * CRM takeover (indefinite by default, or timed using 15/30/60m preset).
   * Bumps `controlRevision` so unsubmitted automatic replies are permanently
   * suppressed and live graphs cannot admit new mutations (ADR-0003).
   */
  async takeoverConversation(
    context: TenantContext,
    conversationId: string,
    input: TakeoverConversationRequest,
  ): Promise<ConversationControlState> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONVERSATIONS_HANDOFF,
    );
    const now = this.now();

    const updated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const conversation = await this.intake.findConversationForUpdate(
          scope,
          context.tenantId,
          conversationId,
        );
        if (!conversation) {
          throw new ConversationNotFoundError();
        }

        const conn = await this.intake.readConnectionRuntimeControl(
          scope,
          context.tenantId,
          conversation.connectionId,
        );
        if (!conn) {
          throw new ConversationNotFoundError();
        }

        const nextHandoffGen = conversation.handoffGeneration + 1;
        const nextControlRev = conversation.controlRevision + 1;
        let aiReturnJobId: string | null = null;
        let handoffExpiresAt: Date | null = null;

        await this.intake.suppressUnbatchedEligibleMessages(scope, {
          tenantId: context.tenantId,
          conversationId: conversation.id,
        });

        try {
          if (conversation.aiReturnJobId) {
            await this.scheduler.cancel(scope, {
              tenantId: context.tenantId,
              kind: 'conversation.ai-return.v1',
              jobId: conversation.aiReturnJobId,
            });
          }
        } catch (error) {
          if (!isJobsDisabledError(error)) {
            throw error;
          }
        }

        if (input.mode === 'TIMED') {
          const minutes = input.durationMinutes ?? conn.handoffPresetMinutes;
          handoffExpiresAt = new Date(now.getTime() + minutes * 60_000);
          try {
            const scheduled = await this.scheduler.enqueue(
              scope,
              createScheduledAction({
                tenantId: context.tenantId,
                kind: 'conversation.ai-return.v1',
                targetId: conversation.id,
                generation: String(nextHandoffGen),
                dueAt: handoffExpiresAt.toISOString(),
              }),
            );
            aiReturnJobId =
              scheduled.kind === 'scheduled' ? scheduled.jobId : null;
          } catch (error) {
            if (!isJobsDisabledError(error)) {
              throw error;
            }
          }
        }

        const next = await this.intake.updateConversationState(
          scope,
          context.tenantId,
          conversation.id,
          {
            controlMode: 'HUMAN',
            handoffKind: input.mode,
            handoffExpiresAt,
            handoffGeneration: nextHandoffGen,
            takenOverByMembershipId: context.actor.membershipId,
            controlRevision: nextControlRev,
            aiReturnJobId,
            now,
          },
        );

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'conversation.takeover',
          targetType: 'conversation',
          targetId: conversation.id,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          metadata: {
            mode: input.mode,
            handoffExpiresAt: handoffExpiresAt
              ? handoffExpiresAt.toISOString()
              : null,
          },
          occurredAt: now,
        });

        return next;
      },
    );

    return toControlStateDto(updated);
  }

  /**
   * Manual handback from CRM (`ADR-0003`). Records `lastHandbackAt` so late
   * pre-handback human events cannot overwrite it, never revives suppressed
   * replies, and never queues messages received during handoff.
   */
  async handbackConversation(
    context: TenantContext,
    conversationId: string,
    input: HandbackConversationRequest,
  ): Promise<ConversationControlState> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONVERSATIONS_HANDOFF,
    );
    const now = this.now();

    const updated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const conversation = await this.intake.findConversationForUpdate(
          scope,
          context.tenantId,
          conversationId,
        );
        if (!conversation) {
          throw new ConversationNotFoundError();
        }

        try {
          if (conversation.aiReturnJobId) {
            await this.scheduler.cancel(scope, {
              tenantId: context.tenantId,
              kind: 'conversation.ai-return.v1',
              jobId: conversation.aiReturnJobId,
            });
          }
        } catch (error) {
          if (!isJobsDisabledError(error)) {
            throw error;
          }
        }

        const clearAmbiguity = input.clearAmbiguity;
        const next = await this.intake.updateConversationState(
          scope,
          context.tenantId,
          conversation.id,
          {
            controlMode: 'AI',
            handoffKind: 'NONE',
            handoffExpiresAt: null,
            handoffGeneration: conversation.handoffGeneration + 1,
            takenOverByMembershipId: null,
            lastHandbackAt: now,
            escalationReason: null,
            escalationSummary: null,
            ...(clearAmbiguity
              ? {
                  ambiguitySuspended: false,
                  ambiguitySuspendedAt: null,
                  ambiguityReason: null,
                }
              : {}),
            controlRevision: conversation.controlRevision + 1,
            aiReturnJobId: null,
            now,
          },
        );

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'conversation.handback',
          targetType: 'conversation',
          targetId: conversation.id,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          metadata: { clearAmbiguity },
          occurredAt: now,
        });

        return next;
      },
    );

    return toControlStateDto(updated);
  }

  /**
   * Authorized review clearing ambiguity-only suspension (ADR-0003, INV-MSG-09).
   * Strictly leaves confirmed human handoff, global/connection AI, and
   * suppressed replies untouched.
   */
  async clearAmbiguitySuspension(
    context: TenantContext,
    conversationId: string,
    input: ClearAmbiguityRequest,
  ): Promise<ConversationControlState> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONVERSATIONS_HANDOFF,
    );
    const now = this.now();

    const updated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const conversation = await this.intake.findConversationForUpdate(
          scope,
          context.tenantId,
          conversationId,
        );
        if (!conversation) {
          throw new ConversationNotFoundError();
        }

        const next = await this.intake.updateConversationState(
          scope,
          context.tenantId,
          conversation.id,
          {
            ambiguitySuspended: false,
            ambiguitySuspendedAt: null,
            ambiguityReason: null,
            controlRevision: conversation.controlRevision + 1,
            now,
          },
        );

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'conversation.ambiguity_cleared',
          targetType: 'conversation',
          targetId: conversation.id,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          metadata: {
            hasNote: input.note !== undefined,
            handoffPreserved: next.controlMode === 'HUMAN',
          },
          occurredAt: now,
        });

        return next;
      },
    );

    return toControlStateDto(updated);
  }

  /**
   * Executes escalation inside a caller-owned tenant transaction so workflow
   * TX2 commits batch completion + indefinite handoff + audit atomically.
   */
  async escalateToHumanInScope(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly conversationId: string;
      readonly reason: EscalationReason;
      readonly summary: string;
      readonly now?: Date;
    },
  ): Promise<{ readonly handoffId: string }> {
    const boundedSummary = input.summary
      .trim()
      .slice(0, MAX_ESCALATION_SUMMARY_LENGTH);
    const summaryText =
      boundedSummary.length > 0 ? boundedSummary : 'Escalado a atención humana';
    const now = input.now ?? this.now();
    const handoffId = randomUUID();

    const conversation = await this.intake.findConversationForUpdate(
      scope,
      input.tenantId,
      input.conversationId,
    );
    if (!conversation || conversation.connectionId !== input.connectionId) {
      throw new ConversationNotFoundError();
    }

    await this.intake.suppressUnbatchedEligibleMessages(scope, {
      tenantId: input.tenantId,
      conversationId: conversation.id,
    });

    try {
      if (conversation.aiReturnJobId) {
        await this.scheduler.cancel(scope, {
          tenantId: input.tenantId,
          kind: 'conversation.ai-return.v1',
          jobId: conversation.aiReturnJobId,
        });
      }
    } catch (error) {
      if (!isJobsDisabledError(error)) {
        throw error;
      }
    }

    await this.intake.updateConversationState(
      scope,
      input.tenantId,
      conversation.id,
      {
        controlMode: 'HUMAN',
        handoffKind: 'INDEFINITE',
        handoffExpiresAt: null,
        handoffGeneration: conversation.handoffGeneration + 1,
        escalationReason: input.reason,
        escalationSummary: summaryText,
        controlRevision: conversation.controlRevision + 1,
        aiReturnJobId: null,
        now,
      },
    );

    await this.audit.record(scope, {
      tenantId: input.tenantId,
      action: 'conversation.human_escalated',
      targetType: 'conversation',
      targetId: conversation.id,
      actorKind: 'AI',
      metadata: {
        handoffId,
        reason: input.reason,
      },
      occurredAt: now,
    });

    return { handoffId };
  }

  /**
   * Authorized internal escalation facade for LangGraph (`escalateToHuman`,
   * CON-03 §6, BR-HND-01). Validates tenant/connection/conversation ownership,
   * enforces bounded summary, transitions conversation to INDEFINITE handoff,
   * and writes a transactional audit record.
   */
  async escalateToHuman(input: {
    readonly tenantId: string;
    readonly connectionId: string;
    readonly conversationId: string;
    readonly reason: EscalationReason;
    readonly summary: string;
  }): Promise<{ readonly handoffId: string }> {
    return this.transactions.runInTenant(input.tenantId, (scope) =>
      this.escalateToHumanInScope(scope, input),
    );
  }

  /**
   * Fresh per-tool conversation authority & connection resource-scope check
   * backing `AGT-02`'s `CustomerAuthorityResolver` (never cached, ADR-0003).
   */
  async resolveConversationAuthority(input: {
    readonly tenantId: string;
    readonly connectionId: string;
    readonly conversationId: string;
    readonly requesterId: string;
    readonly controlRevision: string;
  }): Promise<ConversationAuthorityResolution> {
    try {
      return await this.transactions.runInTenant(input.tenantId, (scope) =>
        this.resolveConversationAuthorityInScope(scope, input),
      );
    } catch {
      return { kind: 'unavailable' };
    }
  }

  /**
   * Same check on a caller-owned tenant transaction, so admission shares the
   * decision and the conversation lock. Errors propagate to the caller.
   */
  async resolveConversationAuthorityInScope(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly conversationId: string;
      readonly requesterId: string;
      readonly controlRevision: string;
    },
  ): Promise<ConversationAuthorityResolution> {
    const now = this.now();
    const conn = await this.connections.findById(
      scope,
      input.tenantId,
      input.connectionId,
    );
    if (!conn) {
      return { kind: 'denied', reason: 'unauthorized_connection' };
    }
    if (conn.lifecycle === 'RETIRED') {
      return { kind: 'denied', reason: 'connection_retired' };
    }
    if (conn.lifecycle === 'PAUSED') {
      return { kind: 'denied', reason: 'connection_paused' };
    }

    const conversation = await this.intake.findConversationForUpdate(
      scope,
      input.tenantId,
      input.conversationId,
    );
    if (
      !conversation ||
      conversation.connectionId !== conn.id ||
      conversation.customerId !== input.requesterId
    ) {
      return { kind: 'denied', reason: 'requester_not_found' };
    }

    const tenantAi = await this.intake.readTenantAiState(scope, input.tenantId);
    const tenantAiOn =
      tenantAi.aiEnabled &&
      (!tenantAi.aiDisabledUntil ||
        tenantAi.aiDisabledUntil.getTime() <= now.getTime());
    if (!tenantAiOn || !conn.aiEnabled) {
      return { kind: 'denied', reason: 'ai_disabled' };
    }

    if (conversation.controlMode === 'HUMAN') {
      return { kind: 'denied', reason: 'takeover_active' };
    }

    if (`rev-${conversation.controlRevision}` !== input.controlRevision) {
      return { kind: 'denied', reason: 'control_superseded' };
    }

    const resourceScope: ConversationAuthorityScope =
      conn.scope.kind === 'RESOURCES'
        ? { kind: 'RESTRICTED', resourceIds: conn.scope.resourceIds }
        : { kind: 'GENERAL' };

    // Per ADR-0003: ambiguity-only suspension blocks automatic WhatsApp
    // communication at dispatch, NOT business authority or admission.
    return {
      kind: 'authorized',
      scope: resourceScope,
      controlState: conversation.ambiguitySuspended
        ? 'AMBIGUITY_SUSPENDED'
        : 'ACTIVE',
      canAdmitNewMutations: true,
    };
  }
}
