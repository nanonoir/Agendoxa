// Adapter bridging `AGT-02` `CustomerAuthorityResolver` to `messaging`'s
// authoritative PostgreSQL control and resource-scope checks (MSG-07 #116,
// ADR-0003). Lives in `workflows/` so `MessagingModule` never imports `AgentModule`.

import type {
  AuthorityOperationKind,
  AuthorityResolution,
  CustomerAuthorityResolver,
} from '../../modules/agent/tools/authority.port.js';
import type {
  CustomerContext,
  EnabledToolName,
} from '../../modules/agent/tools/contracts.js';
import type { HandoffControlsService } from '../../modules/messaging/application/use-cases/handoff-controls.service.js';

export class MessagingAuthorityAdapter implements CustomerAuthorityResolver {
  constructor(private readonly controls: HandoffControlsService) {}

  async resolve(
    customer: CustomerContext,
    _operation: {
      readonly tool: EnabledToolName;
      readonly kind: AuthorityOperationKind;
    },
    signal?: AbortSignal,
  ): Promise<AuthorityResolution> {
    if (signal?.aborted) {
      return { kind: 'unavailable' };
    }
    return this.controls.resolveConversationAuthority({
      tenantId: customer.tenantId,
      connectionId: customer.connectionId,
      conversationId: customer.conversationId,
      requesterId: customer.requesterId,
      controlRevision: customer.controlRevision,
    });
  }
}
