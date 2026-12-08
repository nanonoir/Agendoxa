// Inbound-adapter construction of `AuthenticatedWebhookIngress` (MSG-02 #111).
// Deliberately outside `application/ports`, so application-facing layers can
// consume the branded type but cannot build it.

import type {
  AuthenticatedWebhookIngress,
  MessagingProviderId,
  TrustedConnectionAssignment,
  UtcInstant,
  WebhookAuthenticationKind,
} from '../../../application/ports/index.js';

/**
 * Constructs an `AuthenticatedWebhookIngress`. Only inbound adapters and test
 * fixtures may import this factory. An adapter calls it from
 * `verifyWebhookIngress`, after the raw body passed the size check and
 * authentication.
 */
export function createAuthenticatedWebhookIngress(input: {
  provider: MessagingProviderId;
  assignment: TrustedConnectionAssignment;
  receivedAt: UtcInstant;
  parsedPayload: unknown;
  authenticationKind: WebhookAuthenticationKind;
}): AuthenticatedWebhookIngress {
  if (!input.provider.trim() || !input.receivedAt.trim()) {
    throw new Error(
      'An authenticated webhook ingress requires a provider and receivedAt instant',
    );
  }
  if (!input.assignment.providerInstanceKey.trim()) {
    throw new Error(
      'An authenticated webhook ingress requires a providerInstanceKey',
    );
  }
  if (
    (input.assignment.status === 'active' ||
      input.assignment.status === 'paused') &&
    (!input.assignment.tenantId.trim() || !input.assignment.connectionId.trim())
  ) {
    throw new Error(
      'An active or paused connection assignment requires tenantId and connectionId',
    );
  }
  if (
    input.assignment.status === 'retired' &&
    !input.assignment.connectionId.trim()
  ) {
    throw new Error('A retired connection assignment requires connectionId');
  }

  return Object.freeze({
    provider: input.provider,
    assignment: Object.freeze({ ...input.assignment }),
    receivedAt: input.receivedAt,
    parsedPayload: input.parsedPayload,
    authenticationKind: input.authenticationKind,
  }) as AuthenticatedWebhookIngress;
}
