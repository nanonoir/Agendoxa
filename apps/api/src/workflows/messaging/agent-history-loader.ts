import {
  describeOpening,
  regularOpenings,
  toAgentBusinessContext,
} from '../../modules/agent/runtime/business-clock.js';
import type { HistoryLoader } from '../../modules/agent/runtime/conversation-graph.js';
import {
  budgetHistory,
  type AgentCustomerProfile,
  type AgentDirectory,
  type CountHistoryTokens,
} from '../../modules/agent/runtime/history-budget.js';
import type { CustomerBookingProfileReader } from '../../modules/bookings/contracts/customer-booking-profile.js';
import type { ActiveServicesReader } from '../../modules/catalog/contracts/active-services-reader.js';
import type { PublicRegularHoursSource } from '../../modules/catalog/contracts/public-regular-hours.js';
import type { BookingCatalogNamesReader } from '../../modules/catalog/contracts/booking-catalog-names-reader.js';
import type { CustomerProfileReader } from '../../modules/customers/contracts/customer-profile-reader.js';
import type {
  AgentHistoryReader,
  HandoffControlsService,
} from '../../modules/messaging/index.js';
import type { TenantDirectory } from '../../modules/tenants/contracts/tenant-directory.js';
import type { TenantTimezoneReader } from '../../modules/tenants/contracts/tenant-timezone-reader.js';
import type { TransactionRunner } from '../../platform/transactions/transaction-runner.js';

/** Enough to tell the requester's near appointments apart. */
const MAX_UPCOMING_SHOWN = 3;
/** Keeps a long staff description from crowding the model's context. */
const MAX_DESCRIPTION_CHARS = 300;

export interface AgentContextFacades {
  readonly regularHours?: PublicRegularHoursSource;
  readonly transactions: TransactionRunner;
  readonly history: AgentHistoryReader;
  readonly directory: TenantDirectory;
  readonly timezones: TenantTimezoneReader;
  /** Current connection scope: names outside it must not be resolvable. */
  readonly controls: Pick<
    HandoffControlsService,
    'resolveConversationAuthority'
  >;
  readonly services: Pick<ActiveServicesReader, 'execute'>;
  readonly catalogNames: BookingCatalogNamesReader;
  readonly customers: CustomerProfileReader;
  readonly customerBookings: CustomerBookingProfileReader;
}

export function createAgentHistoryLoader(
  facades: AgentContextFacades,
  countTokens: CountHistoryTokens,
  now: () => Date = () => new Date(),
): HistoryLoader {
  return async (batch, signal) => {
    signal.throwIfAborted();
    const { tenantId, connectionId, conversationId, requesterId } =
      batch.context;
    const loaded = await facades.transactions.runInTenant(
      tenantId,
      async (scope) => {
        const messages = await facades.history.readInScope(scope, {
          tenantId,
          connectionId,
          conversationId,
          requesterId,
          batchId: batch.batchId,
        });
        return messages
          ? {
              messages,
              timezone: await facades.timezones.read(scope, tenantId),
              // Courtesy data: a failed read must not cost the customer the answer.
              whatsappName: await facades.history
                .readSenderDisplayNameInScope(scope, {
                  tenantId,
                  connectionId,
                  conversationId,
                  requesterId,
                })
                .catch(() => null),
            }
          : null;
      },
    );
    signal.throwIfAborted();
    const messages = loaded?.messages;
    if (
      !loaded ||
      !messages ||
      batch.messageIds.some(
        (id) =>
          !messages.some(
            (message) => message.currentBatch && message.messageId === id,
          ),
      )
    )
      return { kind: 'unusable', reason: 'missing_evidence' };

    // Pending terms travel as verified dialogue state, not as history text.
    const result = budgetHistory(messages, [], countTokens);
    if (result.kind !== 'ready') return result;

    const authority = await facades.controls.resolveConversationAuthority(
      batch.context,
    );
    if (authority.kind === 'unavailable')
      throw new Error('Conversation scope unavailable');
    // Denied: no names; the graph's own control check ends the run.
    const resourceIds =
      authority.kind === 'denied'
        ? []
        : authority.scope.kind === 'RESTRICTED'
          ? authority.scope.resourceIds
          : undefined;
    const [names, directory, customer, hours] = await Promise.all([
      facades.directory.findNames([tenantId]),
      readDirectory(facades, tenantId, resourceIds),
      // Courtesy data: a failed read must not cost the customer the answer.
      readCustomer(
        facades,
        {
          tenantId,
          customerId: requesterId,
          ...(resourceIds ? { resourceIds } : {}),
        },
        signal,
      ).catch(() => null),
      facades.regularHours?.findRegularHours(tenantId).catch(() => []),
    ]);
    signal.throwIfAborted();
    const business = names.find((entry) => entry.tenantId === tenantId);
    return business
      ? {
          ...result,
          business: {
            ...toAgentBusinessContext(business.name, loaded.timezone, now()),
            ...(hours?.length
              ? (() => {
                  const openings = regularOpenings(hours);
                  return {
                    openings,
                    regularHours: openings.map(describeOpening),
                  };
                })()
              : {}),
          },
          directory,
          ...(customer
            ? {
                customer: loaded.whatsappName
                  ? { ...customer, whatsappName: loaded.whatsappName }
                  : customer,
              }
            : {}),
        }
      : { kind: 'unusable', reason: 'missing_evidence' };
  };
}

async function readDirectory(
  { services, catalogNames }: AgentContextFacades,
  tenantId: string,
  resourceIds: readonly string[] | undefined,
): Promise<AgentDirectory> {
  if (resourceIds?.length === 0) return { services: [], professionals: [] };
  const [offered, active] = await Promise.all([
    services.execute({ tenantId, ...(resourceIds ? { resourceIds } : {}) }),
    catalogNames.listActiveResourceIds(tenantId),
  ]);
  const allowed = resourceIds
    ? active.filter((id) => resourceIds.includes(id))
    : active;
  const { resources } = await catalogNames.read(tenantId, {
    serviceIds: [],
    resourceIds: allowed,
  });
  return {
    // Read live on every run: only what is active and in scope right now.
    services: offered.map(
      ({ id, name, durationMinutes, price, description }) => ({
        id,
        name,
        durationMinutes,
        price,
        description:
          description?.trim().slice(0, MAX_DESCRIPTION_CHARS) || null,
      }),
    ),
    professionals: allowed.flatMap((id) => {
      const name = resources.get(id)?.name;
      return name ? [{ id, name }] : [];
    }),
  };
}

async function readCustomer(
  { customers, customerBookings }: AgentContextFacades,
  query: {
    readonly tenantId: string;
    readonly customerId: string;
    readonly resourceIds?: readonly string[];
  },
  signal: AbortSignal,
): Promise<AgentCustomerProfile | null> {
  const [profile, bookings] = await Promise.all([
    customers.readCustomerProfile(query, signal),
    customerBookings.readCustomerBookingProfile(query, signal),
  ]);
  return profile
    ? {
        fullName: profile.fullName,
        customerSince: profile.createdAt,
        completedCount: bookings.completedCount,
        lastVisitAt: bookings.lastVisitAt,
        usualService: bookings.mostFrequentService?.name ?? null,
        usualProfessional: bookings.mostFrequentResource?.name ?? null,
        upcomingCount: bookings.upcomingBookings.length,
        upcoming: [...bookings.upcomingBookings]
          .sort((a, b) => a.startAt.localeCompare(b.startAt))
          .slice(0, MAX_UPCOMING_SHOWN)
          .map(({ serviceName, resourceName, startAt, status }) => ({
            serviceName,
            resourceName,
            startAt,
            status,
          })),
      }
    : null;
}
