export { MessagingModule } from './messaging.module.js';
export {
  ChannelConnectionsService,
  MESSAGING_PERMISSIONS,
  toChannelConnectionDto,
} from './application/use-cases/channel-connections.service.js';
export { ConversationsService } from './application/use-cases/conversations.service.js';
export {
  HandoffControlsService,
  type ConversationAuthorityDenialReason,
  type ConversationAuthorityResolution,
  type ConversationAuthorityScope,
  type EscalationReason,
} from './application/use-cases/handoff-controls.service.js';
export {
  CONVERSATION_DEBOUNCE_WINDOW_MS,
  WebhookIntakeService,
  type WebhookHttpResult,
} from './application/use-cases/webhook-intake.service.js';
export {
  OutboundDispatchService,
  type DispatchExecutionResult,
} from './application/use-cases/outbound-dispatch.service.js';
export { MessagingWorkerService } from './application/use-cases/messaging-worker.service.js';
export * from './application/ports/index.js';
export * from './application/ports/conversation-artifact.repository.js';
export {
  AGENT_HISTORY_READER,
  type AgentHistoryReader,
} from './contracts/agent-history.js';
export { ConversationAdmissionService } from './application/use-cases/conversation-admission.service.js';
export type {
  ConversationAdmission,
  ConversationAdmissionRefusal,
  ConversationAdmissionRequest,
} from './contracts/conversation-admission.js';
export { ConversationConfirmationService } from './application/use-cases/conversation-confirmation.service.js';
export type {
  BindConfirmationPresentationInput,
  ConfirmationAction,
  ConfirmationCommand,
  ConfirmationReplyRefusal,
  ConfirmationReplyRequest,
  ConfirmationVerification,
  ConfirmationVerificationRefusal,
  ConfirmationVerificationRequest,
  IssueConfirmationInput,
  VerifyOfferShownInput,
} from './contracts/confirmation-reply.js';
export {
  classifyExplicitConsent,
  type ExplicitConsent,
} from './domain/explicit-consent.js';
export * from './application/ports/channel-connection.repository.js';
export * from './application/ports/conversations-query.repository.js';
export * from './application/ports/customer-identity.port.js';
export * from './application/ports/messaging-audit.port.js';
export * from './application/ports/messaging-intake.repository.js';
export * from './domain/delivery-state.js';
export * from './domain/messaging-errors.js';
