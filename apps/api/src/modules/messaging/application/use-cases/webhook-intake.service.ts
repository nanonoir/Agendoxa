// Durable authenticated webhook intake service (MSG-05 #114, ADR-0002, ADR-0003,
// CON-03 §§4.1–4.3, §5).
//
// Invariants:
// - Resolves TrustedConnectionAssignment + WebhookCredentialRef once from backend.
// - Authenticates raw bytes before JSON parsing; never trusts body fields.
// - Persists messages before acknowledging HTTP 200 (503 if persistence/enqueue fails).
// - Deduplicates strictly by `(connectionId, providerMessageId)`.
// - Correlates outbound `api_echo` against `outbound_dispatches` (never triggers handoff).
// - Handles paused connections (persists history with `eligibleForAi = false`, zero AI runs).
// - Handles retired/stale/ambiguous bindings cleanly (200 ignored, zero routing).
// - Schedules 5-second debounce `conversation.group.v1` atomically inside the intake tx.
// - Handles confirmed native `HUMAN` replies (timed handoff, preset extension, late-event
//   protection after manual handback, never converts indefinite takeover to timed) and
//   `AMBIGUOUS` authorship (independent preventive suspension, never extends human timer).

import type { MessageAuthorKind, MessageContentKind } from '@agendoxa/shared';
import { Logger } from '@nestjs/common';
import type { CustomerIdentity } from '../../../customers/contracts/customer-identity.js';
import {
  createScheduledAction,
  type SchedulerPort,
} from '../../../../platform/jobs/index.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../../platform/transactions/transaction-runner.js';
import type { MessagingAuditWriter } from '../ports/messaging-audit.port.js';
import type { ChannelConnectionRepository } from '../ports/channel-connection.repository.js';
import type { MessagingIntakeRepository } from '../ports/messaging-intake.repository.js';
import type {
  MessagingTransportPort,
  NormalizedMessage,
  WebhookHeaders,
} from '../ports/messaging-transport.port.js';
import {
  observationInput,
  type ConnectionObservationService,
} from './connection-observation.service.js';

import type { SendPacingService } from './send-pacing.service.js';

export const CONVERSATION_DEBOUNCE_WINDOW_MS = 5_000;

export type WebhookHttpResult =
  | {
      readonly httpStatus: 200;
      readonly outcome:
        | { readonly kind: 'stored'; readonly messageId: string }
        | { readonly kind: 'duplicate'; readonly messageId: string }
        | { readonly kind: 'delivery_updated'; readonly matched: boolean }
        | { readonly kind: 'connection_updated' }
        | { readonly kind: 'ignored'; readonly reason: string };
    }
  | {
      readonly httpStatus: 400 | 401 | 413 | 503;
      readonly reason: string;
    };

function mapContentFields(content: NormalizedMessage['content']): {
  readonly contentKind: MessageContentKind;
  readonly body: string | null;
  readonly mediaRef: string | null;
  readonly declaredMimeType: string | null;
  readonly providerContentType: string | null;
} {
  switch (content.kind) {
    case 'text':
      return {
        contentKind: 'TEXT',
        body: content.text,
        mediaRef: null,
        declaredMimeType: null,
        providerContentType: null,
      };
    case 'image':
      return {
        contentKind: 'IMAGE',
        body: content.caption ?? null,
        mediaRef: content.mediaRef,
        declaredMimeType: content.declaredMimeType,
        providerContentType: null,
      };
    case 'pdf':
      return {
        contentKind: 'PDF',
        body: content.caption ?? null,
        mediaRef: content.mediaRef,
        declaredMimeType: content.declaredMimeType,
        providerContentType: null,
      };
    case 'unsupported':
      return {
        contentKind: 'UNSUPPORTED',
        body: null,
        mediaRef: null,
        declaredMimeType: null,
        providerContentType: content.providerContentType,
      };
  }
}

export class WebhookIntakeService {
  private readonly logger = new Logger(WebhookIntakeService.name);

  constructor(
    private readonly transactions: TransactionRunner,
    private readonly connections: ChannelConnectionRepository,
    private readonly intake: MessagingIntakeRepository,
    private readonly customerIdentity: CustomerIdentity,
    private readonly scheduler: SchedulerPort,
    private readonly transport: MessagingTransportPort | null,
    private readonly audit: MessagingAuditWriter,
    private readonly observations: ConnectionObservationService,
    private readonly now: () => Date = () => new Date(),
    private readonly sendPacing: SendPacingService | null = null,
  ) {}

  async handleWahaWebhook(input: {
    readonly connectionId: string;
    readonly rawBody: Uint8Array;
    readonly headers: WebhookHeaders;
  }): Promise<WebhookHttpResult> {
    if (!this.transport) {
      return { httpStatus: 503, reason: 'provider_unavailable' };
    }

    const lookup = await this.connections.resolveForWebhookByConnectionId(
      input.connectionId,
    );
    if (lookup.kind === 'not_found') {
      return { httpStatus: 401, reason: 'invalid_credentials' };
    }

    const receivedAtDate = this.now();
    const receivedAtIso = receivedAtDate.toISOString();

    const verified = await this.transport.verifyWebhookIngress({
      rawBody: input.rawBody,
      headers: input.headers,
      credential: lookup.credential,
      assignment: lookup.assignment,
      receivedAt: receivedAtIso,
    });

    if (verified.kind === 'rejected') {
      if (verified.reason === 'payload_too_large') {
        return { httpStatus: 413, reason: 'payload_too_large' };
      }
      if (verified.reason === 'malformed_payload') {
        return { httpStatus: 400, reason: verified.reason };
      }
      return { httpStatus: 401, reason: verified.reason };
    }

    const normalized = this.transport.normalizeEvent(verified.ingress);
    if (normalized.kind === 'ignored') {
      return {
        httpStatus: 200,
        outcome: { kind: 'ignored', reason: normalized.reason },
      };
    }

    const event = normalized.event;
    try {
      if (event.kind === 'connection') {
        const obs = event.observation;
        // The restriction reducer owns every connection write: a webhook can
        // never erase a restriction or accept a stale clear.
        await this.observations.apply(
          { tenantId: obs.tenantId, connectionId: obs.connectionId },
          observationInput(obs, 'webhook'),
        );
        return { httpStatus: 200, outcome: { kind: 'connection_updated' } };
      }

      if (event.kind === 'qr') {
        await this.observations.apply(
          {
            tenantId: event.challenge.tenantId,
            connectionId: event.challenge.connectionId,
          },
          {
            source: 'webhook',
            status: 'AWAITING_QR',
            signals: {},
            observedAt: receivedAtDate,
          },
        );
        return { httpStatus: 200, outcome: { kind: 'connection_updated' } };
      }

      if (event.kind === 'delivery') {
        const upd = event.update;
        const occurredAt = new Date(upd.occurredAt);
        const matched = await this.transactions.runInTenant(
          upd.tenantId,
          async (scope) => {
            const updated = await this.intake.applyDeliveryUpdate(scope, {
              tenantId: upd.tenantId,
              connectionId: upd.connectionId,
              providerMessageId: upd.providerMessageId,
              state: upd.state,
              ...(upd.state === 'FAILED'
                ? { failureEvidence: upd.failureEvidence }
                : {}),
              occurredAt,
              now: receivedAtDate,
            });
            return updated !== null;
          },
        );
        return {
          httpStatus: 200,
          outcome: { kind: 'delivery_updated', matched },
        };
      }

      // `event.kind === 'message'`
      return await this.ingestNormalizedMessage(event.message, receivedAtDate);
    } catch {
      // Persistence or transactional enqueue failed: do NOT ack 200 (CON-03 §4.1).
      return { httpStatus: 503, reason: 'persistence_unavailable' };
    }
  }

  private async ingestNormalizedMessage(
    msg: NormalizedMessage,
    receivedAtDate: Date,
  ): Promise<WebhookHttpResult> {
    const providerSentAtDate = msg.providerSentAt
      ? new Date(msg.providerSentAt)
      : null;
    const timelinessInstant = providerSentAtDate ?? receivedAtDate;
    const timelinessBasis = providerSentAtDate
      ? ('PROVIDER_SENT_AT' as const)
      : ('RECEIVED_AT' as const);
    const content = mapContentFields(msg.content);

    const outcome = await this.transactions.runInTenant(
      msg.tenantId,
      async (scope) => {
        const conn = await this.intake.readConnectionRuntimeControl(
          scope,
          msg.tenantId,
          msg.connectionId,
        );
        if (!conn || conn.lifecycle === 'RETIRED') {
          return { kind: 'ignored' as const, reason: 'retired_connection' };
        }

        // Self-echo correlation (`api_echo`) FIRST: never confuse an echo of our
        // own AI/CRM send with human intervention (ADR-0002, ADR-0003).
        if (msg.technicalOrigin === 'api_echo') {
          const matchedDispatch =
            await this.intake.findOutboundDispatchByProviderMessageId(
              scope,
              msg.tenantId,
              msg.connectionId,
              msg.providerMessageId,
            );
          if (matchedDispatch?.messageId) {
            return {
              kind: 'duplicate' as const,
              messageId: matchedDispatch.messageId,
            };
          }
        }

        const existingMessageId =
          await this.intake.findMessageIdByProviderMessageId(
            scope,
            msg.tenantId,
            msg.connectionId,
            msg.providerMessageId,
          );
        if (existingMessageId) {
          return { kind: 'duplicate' as const, messageId: existingMessageId };
        }

        const {
          conversation,
          deletionStatus,
          identityEvidenceConflict,
          newIdentityId,
        } = await this.linkSender(scope, msg, receivedAtDate);

        const tenantAi = await this.intake.readTenantAiState(
          scope,
          msg.tenantId,
        );
        const tenantAiOn =
          tenantAi.aiEnabled &&
          (!tenantAi.aiDisabledUntil ||
            tenantAi.aiDisabledUntil.getTime() <= receivedAtDate.getTime());

        const isCustomerInbound =
          msg.direction === 'INBOUND' && msg.author === 'CUSTOMER';
        const eligibleForAi =
          isCustomerInbound &&
          conn.lifecycle === 'ACTIVE' &&
          conn.aiEnabled &&
          tenantAiOn &&
          conversation.controlMode === 'AI' &&
          deletionStatus === 'NONE';

        const authorKind: MessageAuthorKind = msg.author;
        const inserted = await this.intake.insertMessage(scope, {
          tenantId: msg.tenantId,
          connectionId: msg.connectionId,
          conversationId: conversation.id,
          direction: msg.direction,
          authorKind,
          technicalOrigin: msg.technicalOrigin,
          authorshipEvidence: msg.authorshipEvidence,
          providerMessageId: msg.providerMessageId,
          quotedProviderMessageId: msg.quotedProviderMessageId ?? null,
          contentKind: content.contentKind,
          body: content.body,
          mediaRef: content.mediaRef,
          declaredMimeType: content.declaredMimeType,
          providerContentType: content.providerContentType,
          providerSentAt: providerSentAtDate,
          receivedAt: receivedAtDate,
          timelinessInstant,
          timelinessBasis,
          occurredAt: timelinessInstant,
          eligibleForAi,
        });

        // Strict deduplication: duplicate webhook never extends timers or reschedules batches.
        if (inserted.kind === 'duplicate') {
          return {
            kind: 'duplicate' as const,
            messageId: inserted.messageId,
          };
        }

        const stored = {
          kind: 'stored' as const,
          messageId: inserted.message.id,
          identityEvidenceConflict,
          newIdentityId,
        };
        const nextLastMessageAt =
          !conversation.lastMessageAt ||
          timelinessInstant.getTime() >= conversation.lastMessageAt.getTime()
            ? timelinessInstant
            : conversation.lastMessageAt;

        // A confirmed native reply makes the contact "known" for the provider
        // cap (BR-CH-12), whatever the handoff outcome below.
        let nativeKnown: boolean | null = null;
        if (
          msg.direction === 'OUTBOUND' &&
          msg.author === 'HUMAN' &&
          msg.authorshipEvidence === 'provider_confirmed_native_human'
        ) {
          nativeKnown = await this.intake.isReplyContactKnown(
            scope,
            msg.tenantId,
            msg.connectionId,
            conversation.externalIdentityId,
          );
          await this.intake.recordKnownReplyContact(scope, {
            tenantId: msg.tenantId,
            connectionId: msg.connectionId,
            externalIdentityId: conversation.externalIdentityId,
            at: timelinessInstant,
            source: 'NATIVE_REPLY',
          });
        }

        // Branch 1: Confirmed native human reply -> timed handoff (ADR-0003).
        if (
          msg.author === 'HUMAN' &&
          msg.authorshipEvidence === 'provider_confirmed_native_human'
        ) {
          const isLateBeforeHandback =
            conversation.lastHandbackAt !== null &&
            timelinessInstant.getTime() <=
              conversation.lastHandbackAt.getTime();
          const isOutOfOrderBeforeLastHumanReply =
            conversation.lastHumanReplyAt !== null &&
            timelinessInstant.getTime() <=
              conversation.lastHumanReplyAt.getTime();

          if (isLateBeforeHandback || isOutOfOrderBeforeLastHumanReply) {
            // Late/out-of-order human event from before manual handback or an already-processed
            // newer human reply: keep in history, never overwrite handback or roll back deadline.
            await this.intake.updateConversationState(
              scope,
              msg.tenantId,
              conversation.id,
              {
                lastMessageAt: nextLastMessageAt,
                now: receivedAtDate,
              },
            );
          } else if (conversation.handoffKind === 'INDEFINITE') {
            // Indefinite CRM takeover is never converted to timed by a native human reply.
            await this.intake.updateConversationState(
              scope,
              msg.tenantId,
              conversation.id,
              {
                lastHumanReplyAt: timelinessInstant,
                lastMessageAt: nextLastMessageAt,
                now: receivedAtDate,
              },
            );
          } else {
            // Activate or extend timed handoff using connection's current preset (15/30/60m),
            // never shortening an existing active timed handoff deadline (ADR-0002 / ADR-0003).
            const candidateExpiresAt = new Date(
              timelinessInstant.getTime() + conn.handoffPresetMinutes * 60_000,
            );
            const expiresAt =
              conversation.handoffKind === 'TIMED' &&
              conversation.handoffExpiresAt !== null &&
              conversation.handoffExpiresAt.getTime() >
                candidateExpiresAt.getTime()
                ? conversation.handoffExpiresAt
                : candidateExpiresAt;
            // Delayed historical `fromMe` events whose handoff window already expired
            // stay in history without falsely entering HUMAN mode.
            if (expiresAt.getTime() <= receivedAtDate.getTime()) {
              await this.intake.updateConversationState(
                scope,
                msg.tenantId,
                conversation.id,
                {
                  lastMessageAt: nextLastMessageAt,
                  now: receivedAtDate,
                },
              );
            } else {
              const nextHandoffGen = conversation.handoffGeneration + 1;
              const nextControlRev = conversation.controlRevision + 1;

              await this.intake.suppressUnbatchedEligibleMessages(scope, {
                tenantId: msg.tenantId,
                conversationId: conversation.id,
              });

              if (conversation.aiReturnJobId) {
                await this.scheduler.cancel(scope, {
                  tenantId: msg.tenantId,
                  kind: 'conversation.ai-return.v1',
                  jobId: conversation.aiReturnJobId,
                });
              }

              const scheduled = await this.scheduler.enqueue(
                scope,
                createScheduledAction({
                  tenantId: msg.tenantId,
                  kind: 'conversation.ai-return.v1',
                  targetId: conversation.id,
                  generation: String(nextHandoffGen),
                  dueAt: expiresAt.toISOString(),
                }),
              );

              await this.intake.updateConversationState(
                scope,
                msg.tenantId,
                conversation.id,
                {
                  controlMode: 'HUMAN',
                  handoffKind: 'TIMED',
                  handoffExpiresAt: expiresAt,
                  handoffGeneration: nextHandoffGen,
                  lastHumanReplyAt: timelinessInstant,
                  controlRevision: nextControlRev,
                  aiReturnJobId:
                    scheduled.kind === 'scheduled' ? scheduled.jobId : null,
                  lastMessageAt: nextLastMessageAt,
                  now: receivedAtDate,
                },
              );

              // The phone took the conversation over; extending a handoff
              // that was already human is not a new takeover (BR-AUD-01).
              if (conversation.controlMode !== 'HUMAN') {
                await this.audit.record(scope, {
                  tenantId: msg.tenantId,
                  action: 'conversation.native_intervention',
                  targetType: 'conversation',
                  targetId: conversation.id,
                  actorKind: 'SYSTEM',
                  occurredAt: receivedAtDate,
                });
              }
            }
          }

          // Spacing counts it at its real instant. Last: the pacing lock.
          if (nativeKnown !== null) {
            await this.sendPacing?.recordNativeInScope(scope, {
              tenantId: msg.tenantId,
              connectionId: msg.connectionId,
              externalIdentityId: conversation.externalIdentityId,
              providerMessageId: msg.providerMessageId,
              occurredAt: timelinessInstant,
              known: nativeKnown,
            });
          }
          return stored;
        }

        // Branch 2: Ambiguous outbound authorship -> preventive ambiguity suspension ONLY
        // (never starts or extends human handoff timer, ADR-0003 / INV-MSG-09).
        if (msg.author === 'AMBIGUOUS') {
          if (conn.ambiguitySuspensionEnabled) {
            await this.intake.updateConversationState(
              scope,
              msg.tenantId,
              conversation.id,
              {
                ambiguitySuspended: true,
                ambiguitySuspendedAt: receivedAtDate,
                ambiguityReason: 'provider_ambiguous_outbound',
                controlRevision: conversation.controlRevision + 1,
                lastMessageAt: nextLastMessageAt,
                now: receivedAtDate,
              },
            );
          } else {
            await this.intake.updateConversationState(
              scope,
              msg.tenantId,
              conversation.id,
              {
                lastMessageAt: nextLastMessageAt,
                now: receivedAtDate,
              },
            );
          }
          return stored;
        }

        // Branch 3: Eligible customer inbound -> bump generation & schedule 5s debounce job.
        if (eligibleForAi) {
          const nextInboundGen = conversation.inboundGeneration + 1;
          const dueAt = new Date(
            receivedAtDate.getTime() + CONVERSATION_DEBOUNCE_WINDOW_MS,
          );

          if (conversation.groupJobId) {
            await this.scheduler.cancel(scope, {
              tenantId: msg.tenantId,
              kind: 'conversation.group.v1',
              jobId: conversation.groupJobId,
            });
          }

          const scheduled = await this.scheduler.enqueue(
            scope,
            createScheduledAction({
              tenantId: msg.tenantId,
              kind: 'conversation.group.v1',
              targetId: conversation.id,
              generation: String(nextInboundGen),
              dueAt: dueAt.toISOString(),
            }),
          );

          await this.intake.updateConversationState(
            scope,
            msg.tenantId,
            conversation.id,
            {
              inboundGeneration: nextInboundGen,
              groupJobId:
                scheduled.kind === 'scheduled' ? scheduled.jobId : null,
              lastMessageAt: nextLastMessageAt,
              now: receivedAtDate,
            },
          );
        } else {
          // Stored as context (paused / human handoff / AI off / unresolved echo): no AI run.
          await this.intake.updateConversationState(
            scope,
            msg.tenantId,
            conversation.id,
            {
              lastMessageAt: nextLastMessageAt,
              now: receivedAtDate,
            },
          );
        }

        return stored;
      },
    );

    if (outcome.kind === 'stored') {
      const { identityEvidenceConflict, newIdentityId, ...response } = outcome;
      if (identityEvidenceConflict) {
        this.logger.warn({ event: 'customer_identity_evidence_conflict' });
      }
      if (
        newIdentityId !== null &&
        msg.direction === 'INBOUND' &&
        msg.author === 'CUSTOMER'
      ) {
        await this.scheduleSavedNameLookup(
          msg.tenantId,
          newIdentityId,
          receivedAtDate,
        );
      }
      return { httpStatus: 200, outcome: response };
    }
    return { httpStatus: 200, outcome };
  }

  /**
   * Asks for the sender's saved name after the intake transaction committed.
   * Best-effort and isolated: jobs may be disabled or the queue unavailable,
   * and the push name already stored keeps working. Never blocks or fails
   * intake; the periodic refresh picks the identity up later.
   */
  private async scheduleSavedNameLookup(
    tenantId: string,
    identityId: string,
    now: Date,
  ): Promise<void> {
    try {
      await this.transactions.runInTenant(tenantId, (scope) =>
        this.scheduler.enqueue(
          scope,
          createScheduledAction({
            tenantId,
            kind: 'contact.name-lookup.v1',
            targetId: identityId,
            generation: 'initial',
            dueAt: now.toISOString(),
          }),
        ),
      );
    } catch {
      this.logger.warn({ event: 'contact_name_lookup_not_scheduled' });
    }
  }

  private async linkSender(
    scope: TransactionScope,
    msg: NormalizedMessage,
    now: Date,
  ) {
    const { tenantId, connectionId } = msg;
    const { externalSenderId, verifiedPhoneE164 } = msg.sender;
    const previousIdentity =
      await this.connections.findExternalIdentityForUpdate(
        scope,
        tenantId,
        connectionId,
        externalSenderId,
      );
    const previousConversation =
      await this.intake.findConversationBySenderForUpdate(
        scope,
        tenantId,
        connectionId,
        externalSenderId,
      );

    const conversationCustomerId = previousConversation?.customerId;
    const identityCustomerId = previousIdentity?.customerId;
    const existingCustomerId =
      conversationCustomerId ?? identityCustomerId ?? null;
    const previousPhone = previousIdentity?.verifiedPhoneE164;
    const channelPhoneConflict =
      previousPhone != null &&
      verifiedPhoneE164 !== undefined &&
      previousPhone !== verifiedPhoneE164;
    const acceptedEvidence = existingCustomerId
      ? channelPhoneConflict
        ? undefined
        : verifiedPhoneE164
      : (previousPhone ?? verifiedPhoneE164);
    const customer = await this.customerIdentity.resolveOrCreateForSender(
      scope,
      {
        tenantId,
        existingCustomerId,
        ...(acceptedEvidence !== undefined
          ? { verifiedPhoneE164: acceptedEvidence }
          : {}),
        now,
      },
    );

    const identityPhone =
      channelPhoneConflict ||
      customer.phoneConflict ||
      customer.deletionStatus === 'EXECUTED'
        ? undefined
        : acceptedEvidence;
    // A name is stored only for customers whose data was not erased, and only
    // as the push name: a saved (`ADDRESS_BOOK`) name always wins (BR-CLI-01).
    const pushName =
      customer.deletionStatus === 'EXECUTED'
        ? undefined
        : msg.sender.displayName;
    const pushNameChanges =
      pushName !== undefined &&
      previousIdentity?.displayNameSource !== 'ADDRESS_BOOK' &&
      previousIdentity?.displayName !== pushName;
    const identity =
      previousIdentity &&
      previousIdentity.customerId === customer.customerId &&
      (identityPhone === undefined || previousPhone === identityPhone) &&
      !pushNameChanges
        ? previousIdentity
        : await this.connections.upsertExternalIdentity(scope, {
            tenantId,
            connectionId,
            provider: 'WAHA',
            externalSenderId,
            customerId: customer.customerId,
            ...(identityPhone !== undefined
              ? { verifiedPhoneE164: identityPhone }
              : {}),
            ...(pushName !== undefined ? { pushName } : {}),
            now,
          });

    const conversation =
      previousConversation ??
      (await this.intake.findOrCreateConversationForUpdate(scope, {
        tenantId,
        connectionId,
        externalIdentityId: identity.id,
        externalSenderId,
        customerId: customer.customerId,
        now,
      }));
    if (conversation.customerId === null) {
      await this.intake.updateConversationState(
        scope,
        tenantId,
        conversation.id,
        {
          customerId: customer.customerId,
          now,
        },
      );
    }

    return {
      conversation,
      deletionStatus: customer.deletionStatus,
      // Only a sender first seen here needs its saved-name lookup scheduled.
      newIdentityId:
        previousIdentity === null && customer.deletionStatus !== 'EXECUTED'
          ? identity.id
          : null,
      identityEvidenceConflict:
        customer.phoneConflict ||
        channelPhoneConflict ||
        (conversationCustomerId != null &&
          identityCustomerId != null &&
          conversationCustomerId !== identityCustomerId),
    };
  }
}
