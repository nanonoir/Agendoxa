// AGT-02 ports for conversational booking changes, over the hold ports. Changes
// stay closed unless explicitly enabled (PRD D7A); recovery of an already
// admitted command is always available.

import type { CustomerToolPorts } from '../../modules/agent/tools/ports.js';
import type {
  AuthorizedToolContext,
  MutatingToolName,
  ToolResult,
} from '../../modules/agent/tools/contracts.js';
import type { ConversationalBookingChanges } from '../application/use-cases/conversational-booking-changes.js';
import type { AgentHoldPorts } from './hold-agent.adapter.js';

export type AgentBookingPorts = Required<
  Pick<
    CustomerToolPorts,
    'actionPreparation' | 'bookingMutations' | 'operationRecovery'
  >
>;
export const AGENT_BOOKING_PORTS = Symbol('AGENT_BOOKING_PORTS');

function changeCommand(
  tool: MutatingToolName,
): tool is 'cancelOwnBooking' | 'rescheduleOwnBooking' {
  return tool === 'cancelOwnBooking' || tool === 'rescheduleOwnBooking';
}

function changesDisabled(
  context: AuthorizedToolContext,
): Promise<ToolResult<never>> {
  return Promise.resolve({
    kind: 'refused',
    error: {
      code: 'rule_violation',
      reason: 'booking_changes_disabled',
      requestId: context.requestId,
    },
  });
}

export function createAgentBookingPorts(
  holds: AgentHoldPorts,
  changes: ConversationalBookingChanges,
  changesEnabled: boolean,
): AgentBookingPorts {
  return {
    actionPreparation: {
      prepareCustomerAction: async (context, input, signal) => {
        // Re-asking about a HOLD is part of the already enabled booking flow.
        if (input.action.kind !== 'CONFIRM_HOLD' && !changesEnabled)
          return changesDisabled(context);
        return changes.prepareCustomerAction(context, input, signal);
      },
    },
    bookingMutations: {
      ...holds.bookingMutations,
      cancelOwnBooking: changesEnabled
        ? changes.cancelOwnBooking.bind(changes)
        : changesDisabled,
      rescheduleOwnBooking: changesEnabled
        ? changes.rescheduleOwnBooking.bind(changes)
        : changesDisabled,
    },
    operationRecovery: {
      lookup: (context, tool, id, signal) =>
        changeCommand(tool)
          ? changes.lookup(context, tool, id, signal)
          : holds.operationRecovery.lookup(context, tool, id, signal),
      reconcile: (context, tool, id, fingerprint, signal) =>
        changeCommand(tool)
          ? changes.reconcile(context, tool, id, fingerprint, signal)
          : holds.operationRecovery.reconcile(
              context,
              tool,
              id,
              fingerprint,
              signal,
            ),
    },
  };
}
