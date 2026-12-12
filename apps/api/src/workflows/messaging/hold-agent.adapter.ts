import { randomUUID } from 'node:crypto';
import type { CustomerToolPorts } from '../../modules/agent/tools/ports.js';
import type { BookingClaimPreparer } from '../../modules/bookings/contracts/booking-claim-preparer.js';
import type {
  AdmittedBookingOperationStore,
  BookingOperationStore,
} from '../../modules/bookings/contracts/booking-operation-store.js';
import type { ConversationalHoldWriter } from '../../modules/bookings/contracts/conversational-hold-writer.js';
import type { BookingCatalogNamesReader } from '../../modules/catalog/contracts/booking-catalog-names-reader.js';
import type { CustomerRestrictions } from '../../modules/customers/contracts/customer-restrictions.js';
import type {
  ConversationAdmissionService,
  ConversationConfirmationService,
} from '../../modules/messaging/index.js';
import type { TenantBookingSettings } from '../../modules/tenants/contracts/tenant-booking-settings.js';
import type { SchedulerPort } from '../../platform/jobs/index.js';
import type { TransactionRunner } from '../../platform/transactions/transaction-runner.js';
import { CreateConversationalHold } from '../application/use-cases/create-conversational-hold.js';
import {
  holdAdmissionRefusal,
  holdTermsFingerprint,
  type HoldLifecycle,
} from '../application/use-cases/hold-lifecycle.js';
import type { HoldCommand } from '../contracts/conversational-hold.js';
import { holdOperationRetentionDays } from '../hold-lifecycle.module.js';

export type AgentHoldPorts = Required<
  Pick<CustomerToolPorts, 'bookingMutations' | 'operationRecovery'>
>;
export const AGENT_HOLD_PORTS = Symbol('AGENT_HOLD_PORTS');

function holdCommand(tool: string): tool is HoldCommand {
  return tool === 'createHold' || tool === 'confirmHoldWithoutDeposit';
}

export function createAgentHoldPorts(
  lifecycle: HoldLifecycle,
  transactions: TransactionRunner,
  claims: BookingClaimPreparer,
  bookings: ConversationalHoldWriter,
  operations: BookingOperationStore & AdmittedBookingOperationStore,
  scheduler: SchedulerPort,
  admissions: ConversationAdmissionService,
  confirmations: ConversationConfirmationService,
  restrictions: CustomerRestrictions,
  names: BookingCatalogNamesReader,
  tenantSettings: TenantBookingSettings,
): AgentHoldPorts {
  const acquisition = new CreateConversationalHold(
    transactions,
    claims,
    bookings,
    operations,
    scheduler,
    {
      async verifyAdmission(scope, context, _input, identity) {
        const { batchId, customer, requestId } = context;
        if (!batchId)
          return {
            kind: 'refused',
            error: {
              code: 'validation',
              reason: 'invalid_arguments',
              requestId,
            },
          };
        const admission = await admissions.admitInScope(scope, {
          ...customer,
          ...identity,
          batchId,
          command: 'createHold',
        });
        if (admission.kind === 'refused')
          return {
            kind: 'refused',
            error: holdAdmissionRefusal(requestId, admission.reason),
          };
        return {
          kind: 'verified',
          scope: admission.scope,
          confirmationId: randomUUID(),
          admission,
          restriction: admission.replayed
            ? 'NONE'
            : await restrictions.readActiveKind(
                scope,
                customer.tenantId,
                customer.requesterId,
              ),
        };
      },
      async readTerms(scope, { customer: { tenantId } }, serviceId, claim) {
        const { currency, collectionMode } = await tenantSettings.read(
          scope,
          tenantId,
        );
        const labels = await names.read(
          tenantId,
          { serviceIds: [serviceId], resourceIds: [claim.resourceId] },
          scope,
        );
        const serviceName = labels.services.get(serviceId);
        const resourceName = labels.resources.get(claim.resourceId)?.name;
        if (!serviceName || !resourceName)
          throw new Error('Catalog names for the selected pair are missing');
        const notice = claim.terms.noticeSnapshot;
        const rescheduleLimit = claim.policy.rescheduleLimit;
        const timing =
          notice > 0
            ? 'Anticipación de ' + notice + ' minutos.'
            : 'Antes del comienzo del turno.';
        const reschedulePolicy =
          rescheduleLimit === 0
            ? 'Este servicio no permite reprogramaciones.'
            : rescheduleLimit === null
              ? timing
              : timing +
                ' Se aplicará un límite de ' +
                rescheduleLimit +
                ' por reserva.';
        return {
          currency,
          collectionMode,
          serviceName,
          resourceName,
          cancellationPolicy: timing,
          reschedulePolicy,
        };
      },
      async bindConfirmation(scope, { customer, batchId }, _identity, hold) {
        if (!batchId)
          throw new Error('HOLD confirmation requires a Messaging batch');
        const { booking, holdExpiresAt } = hold;
        const issued = await confirmations.issueInScope(scope, {
          ...customer,
          batchId,
          confirmationId: hold.confirmationId,
          expiresAt: new Date(holdExpiresAt),
          action: {
            command: 'confirmHoldWithoutDeposit',
            bookingId: booking.id,
          },
          termsFingerprint: holdTermsFingerprint(
            booking.id,
            new Date(booking.startAt),
            new Date(booking.endAt),
            hold.terms.totalPrice,
            new Date(holdExpiresAt),
          ),
        });
        if (issued === 'refused')
          throw new Error('Messaging refused to issue the HOLD confirmation');
      },
    },
    {
      expiryMarginSeconds: Number(
        process.env.BOOKING_HOLD_EXPIRY_MARGIN_SECONDS ?? 15,
      ),
      resultRetentionDays: holdOperationRetentionDays(),
      admittedOperations: operations,
    },
  );
  return {
    bookingMutations: {
      createHold: acquisition.createHold.bind(acquisition),
      confirmHoldWithoutDeposit:
        lifecycle.confirmHoldWithoutDeposit.bind(lifecycle),
    },
    operationRecovery: {
      lookup: async (context, tool, id, signal) =>
        holdCommand(tool)
          ? lifecycle.lookup(context, tool, id, signal)
          : { kind: 'none' },
      reconcile: async (context, tool, id, fingerprint, signal) =>
        holdCommand(tool)
          ? lifecycle.reconcile(context, tool, id, fingerprint, signal)
          : { kind: 'unresolved' },
    },
  };
}
