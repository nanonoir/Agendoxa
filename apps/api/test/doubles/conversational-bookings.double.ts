// Agent booking ports over PostgreSQL for conversation evaluations.
//
// Real: hold acquisition, cancellation, rescheduling, claims, policies, the
// operation store, and Messaging admission and confirmations.
// Double, pending in Bookings or Customers: confirming a hold, preparing an
// action, the seams that join those use cases to Messaging, the customer
// restriction and the source of pending notices. A pass here does not accredit
// the commercial integration.

import { createHash, randomUUID } from 'node:crypto';
import {
  bookingEvents,
  bookingOperationResults,
  bookings,
  conversationBatches,
  conversations,
  internalNotices,
  resources,
  services,
  tenants,
} from '@agendoxa/database';
import type { INestApplicationContext } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { CUSTOMER_NAMES_READER } from '../../src/modules/customers/contracts/customer-names-reader.js';
import { CrmBookingViews } from '../../src/composition/crm-booking-views.js';
import { DATABASE_CONNECTION } from '../../src/database/database.module.js';
import { toLocalMoment } from '../../src/modules/agent/runtime/local-time.js';
import type {
  AuthorizedToolContext,
  BookingMutationsPort,
  ConfirmHoldWithoutDepositOutput,
  CustomerActionPreparationPort,
  CustomerToolPorts,
  MutatingToolName,
  OperationAdmissionIdentity,
  OperationRecoveryPort,
  PrepareCustomerActionInput,
  PrepareCustomerActionOutput,
  RefusalCode,
  ToolResult,
} from '../../src/modules/agent/tools/index.js';
import { DrizzleBookingCancellationRepository } from '../../src/modules/bookings/adapters/out/persistence/drizzle-booking-cancellation-repository.js';
import { DrizzleBookingCreationRepository } from '../../src/modules/bookings/adapters/out/persistence/drizzle-booking-creation-repository.js';
import { DrizzleBookingOperationStore } from '../../src/modules/bookings/adapters/out/persistence/drizzle-booking-operation-store.js';
import { DrizzleBookingRescheduleRepository } from '../../src/modules/bookings/adapters/out/persistence/drizzle-booking-reschedule-repository.js';
import type { CancellationTarget } from '../../src/modules/bookings/contracts/booking-cancellation.js';
import { BOOKING_CLAIM_PREPARER } from '../../src/modules/bookings/contracts/booking-claim-preparer.js';
import { BOOKED_PAIR_POLICY_READER } from '../../src/modules/catalog/contracts/effective-booking-policy-reader.js';
import { BOOKING_CATALOG_NAMES_READER } from '../../src/modules/catalog/contracts/booking-catalog-names-reader.js';
import { BOOKING_READS } from '../../src/modules/bookings/contracts/booking-reads.js';
import {
  ConversationAdmissionService,
  ConversationConfirmationService,
  type ConfirmationAction,
  type ConversationAdmission,
  type ConversationAdmissionRefusal,
} from '../../src/modules/messaging/index.js';
import type { InternalOperationNotice } from '../../src/modules/notifications/contracts/internal-operation-notices.js';
import { SCHEDULER_PORT } from '../../src/platform/jobs/index.js';
import { tenantTransactionOf } from '../../src/platform/transactions/drizzle-transaction-runner.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
  type TransactionScope,
} from '../../src/platform/transactions/transaction-runner.js';
import { CancelBooking } from '../../src/workflows/application/use-cases/cancel-booking.js';
import { CreateConversationalHold } from '../../src/workflows/application/use-cases/create-conversational-hold.js';
import { RescheduleBooking } from '../../src/workflows/application/use-cases/reschedule-booking.js';
import type { HoldOperationContext } from '../../src/workflows/contracts/conversational-hold.js';
import type { PendingOperationNotices } from '../../src/workflows/notifications/pending-operation-notices.port.js';

const RETENTION_MS = 30 * 24 * 60 * 60_000;
const CONFIRMATION_MS = 10 * 60_000;

type Refused = Extract<ToolResult<never>, { kind: 'refused' }>;
type Admitted = Extract<ConversationAdmission, { kind: 'admitted' }>;

class AdmissionRefused extends Error {
  constructor(readonly result: Refused) {
    super('admission_refused');
  }
}

const refuse = (
  context: { requestId: string },
  code: RefusalCode,
  reason?: string,
): Refused => ({
  kind: 'refused',
  error: { code, ...(reason ? { reason } : {}), requestId: context.requestId },
});

const ADMISSION_REFUSALS: Partial<
  Record<ConversationAdmissionRefusal, readonly [RefusalCode, string?]>
> = {
  confirmation_stale: ['conflict', 'state_changed'],
  confirmation_invalid: ['conflict', 'confirmation_invalid'],
  proof_required: ['conflict', 'confirmation_invalid'],
  late_acceptance_required: [
    'rule_violation',
    'late_change_requires_acceptance',
  ],
  takeover_active: ['conflict', 'takeover_active'],
  control_superseded: ['conflict', 'control_superseded'],
  connection_paused: ['conflict', 'connection_paused'],
  connection_retired: ['conflict', 'connection_retired'],
  ai_disabled: ['conflict', 'ai_disabled'],
  requester_not_found: ['unauthorized', 'requester_not_found'],
  operation_id_conflict: ['conflict', 'operation_id_conflict'],
  intent_already_admitted: ['conflict', 'reconciliation_required'],
};

const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Everything the customer was told about the booking, plus the destination. */
function termsFingerprint(
  target: CancellationTarget,
  destination?: {
    readonly resourceId: string;
    readonly startAt: string;
    readonly price: string;
  },
): string {
  const { id, serviceId, agreedPrice, status, requiredDeposit, claim } = target;
  return fingerprint([
    id,
    serviceId,
    agreedPrice,
    status,
    requiredDeposit,
    target.noticeMinutes,
    claim?.id,
    claim?.resourceId,
    claim?.startAt.toISOString(),
    destination
      ? [
          destination.resourceId,
          new Date(destination.startAt).toISOString(),
          destination.price,
        ]
      : null,
  ]);
}

export class ConversationalBookingsDouble implements PendingOperationNotices {
  /** CLI-01 has no persisted restriction yet. */
  readonly blocked = new Set<string>();
  private readonly operations = new DrizzleBookingOperationStore();
  private readonly transactions: TransactionRunner;
  private readonly admissions: ConversationAdmissionService;
  private readonly confirmations: ConversationConfirmationService;
  private readonly targets: DrizzleBookingCancellationRepository;
  private readonly claims;
  private readonly holds: CreateConversationalHold;
  private readonly cancellation: CancelBooking;
  private readonly reschedule: RescheduleBooking;

  constructor(app: INestApplicationContext) {
    this.transactions = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    this.admissions = app.get(ConversationAdmissionService);
    this.confirmations = app.get(ConversationConfirmationService);
    this.targets = new DrizzleBookingCancellationRepository(
      app.get(DATABASE_CONNECTION),
    );
    this.claims = app.get<
      ConstructorParameters<typeof CreateConversationalHold>[1]
    >(BOOKING_CLAIM_PREPARER);
    this.holds = new CreateConversationalHold(
      this.transactions,
      this.claims,
      app.get(DrizzleBookingCreationRepository),
      this.operations,
      app.get(SCHEDULER_PORT),
      {
        verifyAdmission: async (scope, context, _input, identity) => {
          const admitted = await this.admit(
            scope,
            context,
            'createHold',
            identity,
          );
          return {
            kind: 'verified',
            scope: admitted.scope,
            confirmationId: randomUUID(),
            restriction: this.blocked.has(context.customer.requesterId)
              ? 'BLOCKED'
              : 'NONE',
          };
        },
        readTerms: async (scope, { customer }, serviceId, claim) => {
          const tx = tenantTransactionOf(scope, customer.tenantId);
          const [tenant] = await tx
            .select()
            .from(tenants)
            .where(eq(tenants.id, customer.tenantId));
          const [service] = await tx
            .select()
            .from(services)
            .where(eq(services.id, serviceId));
          const [resource] = await tx
            .select()
            .from(resources)
            .where(eq(resources.id, claim.resourceId));
          const notice = `hasta ${claim.terms.noticeSnapshot / 60} horas antes`;
          return {
            serviceName: service.name,
            resourceName: resource.name,
            currency: tenant.currency,
            collectionMode: tenant.collectionMode,
            cancellationPolicy: notice,
            reschedulePolicy: notice,
          };
        },
        bindConfirmation: async (scope, context, _identity, hold) => {
          const { tenantId } = context.customer;
          const target = await this.targets.lock(
            scope,
            tenantId,
            hold.booking.id,
          );
          await this.issue(scope, context, {
            confirmationId: hold.confirmationId,
            action: {
              command: 'confirmHoldWithoutDeposit',
              bookingId: hold.booking.id,
            },
            termsFingerprint: termsFingerprint(target!),
            expiresAt: new Date(hold.holdExpiresAt),
          });
        },
      },
    );
    // Only the staff paths of these use cases consult permissions.
    const noStaff = {
      require: () => Promise.reject(new Error('staff path')),
      requireInScope: () => Promise.reject(new Error('staff path')),
    } as ConstructorParameters<typeof CancelBooking>[0];
    const notAdmin = () => Promise.resolve(false);
    this.cancellation = new CancelBooking(
      noStaff,
      this.transactions,
      this.targets,
      notAdmin,
    );
    this.reschedule = new RescheduleBooking(
      noStaff,
      this.transactions,
      new DrizzleBookingRescheduleRepository(this.targets),
      this.claims,
      app.get(BOOKED_PAIR_POLICY_READER),
      new CrmBookingViews(
        app.get(BOOKING_READS),
        app.get(BOOKING_CATALOG_NAMES_READER),
        app.get(CUSTOMER_NAMES_READER),
      ),
      notAdmin,
    );
  }

  asPorts(): Pick<
    CustomerToolPorts,
    'actionPreparation' | 'bookingMutations' | 'operationRecovery'
  > {
    return {
      actionPreparation: this.actionPreparation,
      bookingMutations: this.bookingMutations,
      operationRecovery: this.operationRecovery,
    };
  }

  private readonly actionPreparation: CustomerActionPreparationPort = {
    prepareCustomerAction: (context, input) => this.prepare(context, input),
  };

  private readonly bookingMutations: BookingMutationsPort = {
    createHold: (context, input, identity, signal) =>
      this.guarded(() =>
        this.holds.createHold(context, input, identity, signal),
      ),
    confirmHoldWithoutDeposit: (context, input, identity) =>
      this.guarded(() => this.confirm(context, input, identity)),
    cancelOwnBooking: (context, input, identity) =>
      this.guarded(async () => {
        const support = this.changeSupport(
          'cancelOwnBooking',
          {
            command: 'cancelOwnBooking',
            bookingId: input.bookingId,
          },
          input,
        );
        const { result } = await this.cancellation.executeOwn(
          context,
          input,
          identity,
          {
            ...support,
            verifyConfirmation: (scope, ctx) =>
              support.proof(scope, ctx.customer.tenantId, input.bookingId),
          },
        );
        return result;
      }),
    rescheduleOwnBooking: (context, input, identity) =>
      this.guarded(async () => {
        const support = this.changeSupport(
          'rescheduleOwnBooking',
          {
            command: 'rescheduleOwnBooking',
            bookingId: input.bookingId,
            slot: input.slot,
          },
          input,
        );
        const { result } = await this.reschedule.executeOwn(
          context,
          input,
          identity,
          {
            ...support,
            verifyConfirmation: (scope, ctx, _input, _identity, terms) =>
              support.proof(
                scope,
                ctx.customer.tenantId,
                input.bookingId,
                terms.destination,
              ),
          },
        );
        return result;
      }),
  };

  private readonly operationRecovery: OperationRecoveryPort = {
    lookup: ({ customer }, tool, operationId) =>
      this.transactions.runInTenant(customer.tenantId, async (scope) => {
        const found = await this.operations.lookup(
          scope,
          { ...this.key(customer, tool), operationId },
          new Date(),
        );
        if (found.kind === 'operation_id_conflict') {
          return {
            kind: 'uncertain' as const,
            inputFingerprint: 'operation_id_conflict',
          };
        }
        if (found.kind !== 'recorded') return found;
        const stored = found.result as
          ToolResult<unknown> | { result: ToolResult<unknown> };
        return {
          ...found,
          result: 'result' in stored ? stored.result : stored,
        };
      }),
    reconcile: () => Promise.resolve({ kind: 'unresolved' }),
  };

  /** Recorded results whose notice is not durable yet. */
  async listPending(
    scope: TransactionScope,
    { tenantId, limit }: { readonly tenantId: string; readonly limit: number },
  ): Promise<readonly InternalOperationNotice[]> {
    const rows = await tenantTransactionOf(scope, tenantId)
      .select({ result: bookingOperationResults.result })
      .from(bookingOperationResults)
      .leftJoin(
        internalNotices,
        and(
          eq(internalNotices.tenantId, bookingOperationResults.tenantId),
          eq(internalNotices.operationId, bookingOperationResults.operationId),
        ),
      )
      .where(
        and(
          eq(bookingOperationResults.tenantId, tenantId),
          eq(bookingOperationResults.state, 'RECORDED'),
          isNull(internalNotices.id),
        ),
      );
    return rows
      .flatMap(({ result }) => {
        const notice = (result as { notice?: InternalOperationNotice }).notice;
        return notice && 'confirmedAt' in notice ? [notice] : [];
      })
      .slice(0, limit);
  }

  /** The durable notice itself is the acknowledgement. */
  markProjected(): Promise<void> {
    return Promise.resolve();
  }

  private key(
    customer: HoldOperationContext['customer'],
    command: MutatingToolName,
  ) {
    const { tenantId, requesterId } = customer;
    return { tenantId, requesterId, command };
  }

  private async guarded<T>(
    run: () => Promise<ToolResult<T>>,
  ): Promise<ToolResult<T>> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AdmissionRefused) return error.result;
      throw error;
    }
  }

  private async runningBatch(
    scope: TransactionScope,
    { tenantId, conversationId }: HoldOperationContext['customer'],
  ): Promise<string> {
    const [batch] = await tenantTransactionOf(scope, tenantId)
      .select({ id: conversationBatches.id })
      .from(conversationBatches)
      .where(
        and(
          eq(conversationBatches.tenantId, tenantId),
          eq(conversationBatches.conversationId, conversationId),
          eq(conversationBatches.status, 'RUNNING'),
        ),
      );
    if (!batch) throw new Error('No running batch');
    return batch.id;
  }

  /** First on the transaction: conversation before operation and booking. */
  private async admit(
    scope: TransactionScope,
    context: HoldOperationContext,
    command: MutatingToolName,
    identity: OperationAdmissionIdentity,
    proof?: {
      readonly confirmationId: string;
      readonly target: ConfirmationAction;
      readonly lateAcceptanceId?: string;
    },
  ): Promise<Admitted> {
    const { customer } = context;
    const admission = await this.admissions.admitInScope(scope, {
      tenantId: customer.tenantId,
      connectionId: customer.connectionId,
      conversationId: customer.conversationId,
      requesterId: customer.requesterId,
      controlRevision: customer.controlRevision,
      batchId: await this.runningBatch(scope, customer),
      sourceMessageIds: customer.sourceMessageIds,
      command,
      ...identity,
      ...(proof
        ? {
            confirmation: { confirmationId: proof.confirmationId },
            target: proof.target,
            ...(proof.lateAcceptanceId
              ? { lateAcceptance: { lateAcceptanceId: proof.lateAcceptanceId } }
              : {}),
          }
        : {}),
    });
    if (admission.kind === 'admitted') return admission;
    const [code, reason] = ADMISSION_REFUSALS[admission.reason] ?? ['internal'];
    throw new AdmissionRefused(refuse(context, code, reason));
  }

  private async issue(
    scope: TransactionScope,
    { customer }: HoldOperationContext,
    confirmation: Pick<
      Parameters<ConversationConfirmationService['issueInScope']>[1],
      | 'confirmationId'
      | 'action'
      | 'termsFingerprint'
      | 'expiresAt'
      | 'lateAcceptance'
    >,
  ): Promise<void> {
    const issued = await this.confirmations.issueInScope(scope, {
      tenantId: customer.tenantId,
      connectionId: customer.connectionId,
      conversationId: customer.conversationId,
      requesterId: customer.requesterId,
      batchId: await this.runningBatch(scope, customer),
      ...confirmation,
    });
    if (issued === 'refused') throw new Error('Confirmation was not issued');
  }

  private changeSupport(
    command: 'cancelOwnBooking' | 'rescheduleOwnBooking',
    target: ConfirmationAction,
    input: {
      readonly confirmationId: string;
      readonly lateAcceptanceId?: string;
    },
  ) {
    let admitted: Admitted | undefined;
    type Context = HoldOperationContext;
    interface Outcome {
      readonly result: { readonly kind: 'ok' | 'refused' };
      readonly notice: unknown;
    }
    return {
      reserve: async (
        scope: TransactionScope,
        context: Context,
        identity: OperationAdmissionIdentity,
      ) => {
        admitted = await this.admit(scope, context, command, identity, {
          ...input,
          target,
        });
        const found = await this.operations.reserve(
          scope,
          {
            ...this.key(context.customer, command),
            operationId: identity.operationId,
          },
          identity.inputFingerprint,
          new Date(),
        );
        // A reused operation id with other input is surfaced as a recorded
        // outcome under a foreign fingerprint, which recovery refuses as
        // operation_id_conflict.
        if (found.kind === 'operation_id_conflict') {
          return {
            kind: 'recorded' as const,
            inputFingerprint: 'operation_id_conflict',
            outcome: undefined as never,
          };
        }
        return found.kind === 'recorded'
          ? {
              kind: 'recorded' as const,
              inputFingerprint: found.inputFingerprint,
              outcome: found.result as never,
            }
          : found;
      },
      lookup: () => Promise.resolve({ kind: 'none' as const }),
      record: (
        scope: TransactionScope,
        context: Context,
        identity: OperationAdmissionIdentity,
        outcome: Outcome,
      ) =>
        this.operations.record(
          scope,
          {
            ...this.key(context.customer, command),
            operationId: identity.operationId,
          },
          identity.inputFingerprint,
          { ...outcome, kind: outcome.result.kind } as {
            kind: 'ok' | 'refused';
          },
          new Date(Date.now() + RETENTION_MS),
        ),
      proof: async (
        scope: TransactionScope,
        tenantId: string,
        bookingId: string,
        destination?: Parameters<typeof termsFingerprint>[1],
      ) => {
        const current = await this.targets.lock(scope, tenantId, bookingId);
        return current &&
          termsFingerprint(current, destination) ===
            admitted?.confirmedTermsFingerprint
          ? {
              kind: 'verified' as const,
              lateAccepted: admitted.lateAccepted === true,
            }
          : { kind: 'stale' as const };
      },
    };
  }

  /** Double of the pending confirm facade, with the same checks and order. */
  private confirm(
    context: AuthorizedToolContext,
    input: { readonly bookingId: string; readonly confirmationId: string },
    identity: OperationAdmissionIdentity,
  ): Promise<ToolResult<ConfirmHoldWithoutDepositOutput>> {
    const { customer } = context;
    const { tenantId } = customer;
    const { bookingId } = input;
    const command = 'confirmHoldWithoutDeposit';
    const key = {
      ...this.key(customer, command),
      operationId: identity.operationId,
    };
    return this.transactions.runInTenant(tenantId, async (scope) => {
      const admitted = await this.admit(scope, context, command, identity, {
        confirmationId: input.confirmationId,
        target: { command, bookingId },
      });
      const found = await this.operations.reserve(
        scope,
        key,
        identity.inputFingerprint,
        new Date(),
      );
      if (found.kind === 'recorded')
        return (
          found.result as {
            result: ToolResult<ConfirmHoldWithoutDepositOutput>;
          }
        ).result;
      if (found.kind !== 'reserved')
        return refuse(context, 'conflict', 'reconciliation_required');

      const now = new Date();
      const target = await this.targets.lock(scope, tenantId, bookingId);
      const usable =
        target &&
        target.customerId === customer.requesterId &&
        target.status === 'HOLD' &&
        target.claim?.status === 'ACTIVE' &&
        target.holdExpiresAt! > now &&
        termsFingerprint(target) === admitted.confirmedTermsFingerprint;
      const needsDeposit = Number(target?.requiredDeposit ?? '0') > 0;
      const result: ToolResult<ConfirmHoldWithoutDepositOutput> = !usable
        ? refuse(context, 'conflict', 'state_changed')
        : needsDeposit
          ? refuse(context, 'rule_violation', 'deposit_required')
          : { kind: 'ok', value: { bookingId, status: 'CONFIRMED' } };
      if (usable && !needsDeposit) {
        const tx = tenantTransactionOf(scope, tenantId);
        await tx
          .update(bookings)
          .set({ status: 'CONFIRMED', updatedAt: now })
          .where(
            and(eq(bookings.tenantId, tenantId), eq(bookings.id, bookingId)),
          );
        await tx.insert(bookingEvents).values({
          tenantId,
          bookingId,
          eventType: 'CONFIRMED',
          fromStatus: 'HOLD',
          toStatus: 'CONFIRMED',
          actorKind: 'CUSTOMER',
          occurredAt: now,
        });
      }
      await this.operations.record(
        scope,
        key,
        identity.inputFingerprint,
        {
          kind: result.kind,
          result,
          notice:
            usable && !needsDeposit
              ? {
                  version: '1.0',
                  tenantId,
                  operationId: identity.operationId,
                  bookingId,
                  operation: 'CREATE',
                  confirmedAt: now.toISOString(),
                }
              : null,
        } as { kind: 'ok' | 'refused' },
        new Date(now.getTime() + RETENTION_MS),
      );
      return result;
    });
  }

  /** Double of the pending `prepareCustomerAction`. */
  private prepare(
    context: AuthorizedToolContext,
    { action }: PrepareCustomerActionInput,
  ): Promise<ToolResult<PrepareCustomerActionOutput>> {
    const { customer, scope: authority } = context;
    const { tenantId } = customer;
    return this.transactions.runInTenant(tenantId, async (scope) => {
      const tx = tenantTransactionOf(scope, tenantId);
      await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, customer.conversationId))
        .for('update');
      const now = new Date();
      const target = await this.targets.lock(scope, tenantId, action.bookingId);
      const claim = target?.claim;
      if (
        !target ||
        !claim ||
        target.customerId !== customer.requesterId ||
        (authority.kind === 'RESTRICTED' &&
          !authority.resourceIds.includes(claim.resourceId))
      )
        return refuse(context, 'not_found');
      const hold = action.kind === 'CONFIRM_HOLD';
      if (
        claim.status !== 'ACTIVE' ||
        claim.startAt <= now ||
        target.status !== (hold ? 'HOLD' : 'CONFIRMED') ||
        (hold && target.holdExpiresAt! <= now)
      )
        return refuse(context, 'conflict', 'state_changed');

      let destination;
      if (action.kind === 'RESCHEDULE') {
        const prepared = await this.claims.prepare(
          scope,
          { kind: 'whatsapp', ...customer, scope: authority },
          customer.requesterId,
          { ...action.slot, startAt: new Date(action.slot.startAt) },
          {
            requireNoDeposit: true,
            replacing: { bookingId: target.id, claimId: claim.id },
          },
        );
        if (prepared.kind === 'refused')
          return prepared.reason === 'slot_unavailable'
            ? refuse(context, 'conflict', 'slot_unavailable')
            : refuse(context, 'rule_violation', prepared.reason);
        destination = {
          resourceId: prepared.resourceId,
          startAt: prepared.startAt.toISOString(),
          price: prepared.terms.basePrice,
        };
      }

      const late =
        !hold &&
        now.getTime() > claim.startAt.getTime() - target.noticeMinutes * 60_000;
      const confirmationId = randomUUID();
      const lateAcceptance = late
        ? {
            acceptanceId: randomUUID(),
            notice: `Ojo: falta menos de ${target.noticeMinutes / 60} horas, así que queda registrado como cambio fuera de término.`,
          }
        : undefined;
      await this.issue(scope, context, {
        confirmationId,
        action:
          action.kind === 'RESCHEDULE'
            ? {
                command: 'rescheduleOwnBooking',
                bookingId: target.id,
                slot: action.slot,
              }
            : {
                command: hold
                  ? 'confirmHoldWithoutDeposit'
                  : 'cancelOwnBooking',
                bookingId: target.id,
              },
        termsFingerprint: termsFingerprint(target, destination),
        expiresAt: hold
          ? target.holdExpiresAt!
          : new Date(now.getTime() + CONFIRMATION_MS),
        ...(lateAcceptance ? { lateAcceptance } : {}),
      });

      const [tenant] = await tx
        .select({ timezone: tenants.timezone })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      const [service] = await tx
        .select({ name: services.name })
        .from(services)
        .where(eq(services.id, target.serviceId));
      const when = (instant: string) => {
        const { day, time } = toLocalMoment(instant, tenant.timezone);
        return `${day} a las ${time}`;
      };
      const current = `${service.name}, ${when(claim.startAt.toISOString())}`;
      const summary =
        action.kind === 'RESCHEDULE'
          ? `Muevo tu turno de ${current}, al ${when(destination!.startAt)}`
          : hold
            ? `Confirmo tu turno de ${current}`
            : `Cancelo tu turno de ${current}`;
      return {
        kind: 'ok',
        value: {
          confirmationId,
          summary,
          ...(lateAcceptance ? { lateConsequence: lateAcceptance } : {}),
        },
      };
    });
  }
}
