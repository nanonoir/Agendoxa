import { z } from "zod";
import {
  idempotencyKeySchema,
  instantSchema,
  phoneE164Schema,
  uuidSchema,
} from "./common.js";

// Messaging HTTP contracts (MSG-04, MSG-06, MSG-07, CFG-06, WEB-01, OPE-05).
// Portable Zod 4 schemas only: zero provider secrets, raw payloads, or DB internals.

export const channelProviderSchema = z.literal("WAHA");
export const channelLifecycleSchema = z.enum(["ACTIVE", "PAUSED", "RETIRED"]);
export const channelConnectionStatusSchema = z.enum([
  "CONNECTED",
  "AWAITING_QR",
  "DISCONNECTED",
  "FAILED",
]);
export const channelConnectionErrorSchema = z
  .enum(["PROVIDER_UNAVAILABLE", "PROVIDER_RESTRICTED"])
  .nullable();
export const channelConnectionWarningSchema = z.enum(["FIRST", "SECOND"]);
export const handoffPresetMinutesSchema = z.union([
  z.literal(15),
  z.literal(30),
  z.literal(60),
]);

export const channelScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("GENERAL") }).strict(),
  z
    .object({
      kind: z.literal("RESOURCES"),
      resourceIds: z
        .array(uuidSchema)
        .min(1)
        .refine((ids) => new Set(ids).size === ids.length, {
          message: "resourceIds must not contain duplicates",
        }),
    })
    .strict(),
]);

export const channelLabelSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1).max(80));

export const channelConnectionSchema = z.object({
  id: uuidSchema,
  label: z.string().min(1).max(80),
  number: phoneE164Schema,
  provider: channelProviderSchema,
  scope: channelScopeSchema,
  lifecycle: channelLifecycleSchema,
  status: channelConnectionStatusSchema,
  error: channelConnectionErrorSchema,
  isPublic: z.boolean(),
  aiEnabled: z.boolean(),
  handoffPresetMinutes: handoffPresetMinutesSchema,
  ambiguitySuspensionEnabled: z.boolean(),
  /**
   * Restriction, cap and recovery state (BR-CH-08–13). Optional so readers that
   * predate delivery A keep parsing the list; the API always sends them.
   */
  restrictedAt: instantSchema.nullable().optional(),
  /** Informational provider end of the restriction; never a recovery promise. */
  restrictedUntil: instantSchema.nullable().optional(),
  /**
   * Reported end of a temporary ban. The QR request is rejected until then;
   * passing it never lifts the restriction.
   */
  bannedUntil: instantSchema.nullable().optional(),
  /** The device was logged out: only a new QR pairing clears the restriction. */
  requiresRelink: z.boolean().optional(),
  /** When the last restriction ended on provider evidence (recovery notice). */
  restrictionEndedAt: instantSchema.nullable().optional(),
  /** Automatic replies are still waiting to be sent. Listing only. */
  hasPendingReplies: z.boolean().optional(),
  /** The provider capped messages to new contacts. */
  newContactsCapped: z.boolean().optional(),
  warning: channelConnectionWarningSchema.nullable().optional(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
});

export const channelConnectionListSchema = z.object({
  items: z.array(channelConnectionSchema),
});

export const createChannelConnectionRequestSchema = z
  .object({
    label: channelLabelSchema,
    number: phoneE164Schema,
    scope: channelScopeSchema,
    isPublic: z.boolean().optional(),
    aiEnabled: z.boolean().optional(),
    handoffPresetMinutes: handoffPresetMinutesSchema.optional(),
  })
  .strict();

export const updateChannelConnectionRequestSchema = z
  .object({
    label: channelLabelSchema.optional(),
    scope: channelScopeSchema.optional(),
    isPublic: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.label !== undefined ||
      value.scope !== undefined ||
      value.isPublic !== undefined,
    { message: "At least one updatable field must be provided" },
  );

export const updateChannelConnectionControlsRequestSchema = z
  .object({
    aiEnabled: z.boolean().optional(),
    handoffPresetMinutes: handoffPresetMinutesSchema.optional(),
    ambiguitySuspensionEnabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.aiEnabled !== undefined ||
      value.handoffPresetMinutes !== undefined ||
      value.ambiguitySuspensionEnabled !== undefined,
    { message: "At least one control field must be provided" },
  );

export const rotateWebhookSecretRequestSchema = z
  .object({
    overlapMinutes: z.number().int().min(1).max(1440).optional(),
  })
  .strict();

export const rotateWebhookSecretResponseSchema = z.object({
  connectionId: uuidSchema,
  credentialRef: z.string().min(1),
  rotatedAt: instantSchema,
  previousKeyExpiresAt: instantSchema,
});

export const channelQrChallengeSchema = z.object({
  qrData: z.string().min(1),
  observedAt: instantSchema,
  expiresAt: instantSchema.nullable(),
});

// Public landing WhatsApp links (WEB-01, BR-CH-02, CON-02 OpenAPI alignment).
export const publicWhatsappUrlSchema = z
  .string()
  .max(40)
  .regex(/^https:\/\/wa\.me\/[0-9]{8,15}$/);

export const publicWhatsappResourceSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1).max(120),
});

export const publicWhatsappLinkSchema = z.discriminatedUnion("scope", [
  z.object({
    url: publicWhatsappUrlSchema,
    scope: z.literal("GENERAL"),
    resources: z.array(publicWhatsappResourceSchema).max(0),
  }),
  z.object({
    url: publicWhatsappUrlSchema,
    scope: z.literal("RESOURCE"),
    resources: z.array(publicWhatsappResourceSchema).min(1),
  }),
]);

export const publicWhatsappLinkListSchema = z.object({
  items: z.array(publicWhatsappLinkSchema),
});

// Conversations, message history & manual CRM send (MSG-06, OPE-05).
export const conversationControlModeSchema = z.enum(["AI", "HUMAN"]);
export const conversationHandoffKindSchema = z.enum([
  "NONE",
  "TIMED",
  "INDEFINITE",
]);
export const messageDirectionSchema = z.enum(["INBOUND", "OUTBOUND"]);
export const messageAuthorKindSchema = z.enum([
  "CUSTOMER",
  "AI",
  "HUMAN",
  "AMBIGUOUS",
  "UNRESOLVED",
  "SYSTEM",
]);
export const messageContentKindSchema = z.enum([
  "TEXT",
  "IMAGE",
  "PDF",
  "UNSUPPORTED",
]);
export const outboundDispatchStatusSchema = z.enum([
  "PENDING_SEND",
  "SUBMITTING",
  "ACCEPTED",
  "DELIVERED",
  "READ",
  "REJECTED",
  "FAILED_DEFINITIVE",
  "FAILED_UNCERTAIN",
  "UNKNOWN",
  "SUPPRESSED",
]);

export const conversationControlStateSchema = z.object({
  controlMode: conversationControlModeSchema,
  handoffKind: conversationHandoffKindSchema,
  handoffExpiresAt: instantSchema.nullable(),
  takenOverByMembershipId: uuidSchema.nullable(),
  ambiguitySuspended: z.boolean(),
  ambiguitySuspendedAt: instantSchema.nullable(),
  escalationReason: z.string().nullable(),
  escalationSummary: z.string().nullable(),
  controlRevision: z.string().min(1),
});

/**
 * Name a WhatsApp sender shows (`PUSH_NAME`, "apodo") or has saved on the
 * business phone (`ADDRESS_BOOK`, "agendado"). Untrusted text for display only:
 * never identity, a customer full name or a link (BR-CLI-01).
 */
export const whatsappContactNameSchema = z.strictObject({
  name: z.string().min(1).max(80),
  source: z.enum(["ADDRESS_BOOK", "PUSH_NAME"]),
});

/** A conversation waiting for its paced reply, computed when it is read. */
export const conversationPacingSchema = z.object({
  waitingSince: instantSchema,
  elapsedMinutes: z.number().int().min(0),
  requiresAttention: z.boolean(),
  /** False when the reply was dropped and none is coming. */
  replyPending: z.boolean().optional(),
});

export const conversationSummarySchema = z.object({
  id: uuidSchema,
  connectionId: uuidSchema,
  connectionLabel: z.string().min(1).max(80),
  connectionLifecycle: channelLifecycleSchema,
  connectionStatus: channelConnectionStatusSchema,
  externalSenderId: z.string().min(1),
  verifiedPhoneE164: phoneE164Schema.nullable(),
  whatsappName: whatsappContactNameSchema.nullable(),
  customerId: uuidSchema.nullable(),
  control: conversationControlStateSchema,
  lastMessageAt: instantSchema.nullable(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
  pacing: conversationPacingSchema.optional(),
});

export const conversationListQuerySchema = z.object({
  connectionId: uuidSchema.optional(),
  controlMode: conversationControlModeSchema.optional(),
  ambiguitySuspended: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(512).optional(),
});

export const conversationPageSchema = z.object({
  items: z.array(conversationSummarySchema),
  nextCursor: z.string().nullable(),
});

export const messageDeliveryProjectionSchema = z.object({
  dispatchId: uuidSchema,
  status: outboundDispatchStatusSchema,
  suppressionReason: z.string().nullable(),
  rejectionCode: z.string().nullable(),
  needsAttention: z.boolean(),
  deliveryContradiction: z.boolean(),
  submittedAt: instantSchema.nullable(),
  lastStatusAt: instantSchema.nullable(),
});

export const messageItemSchema = z.object({
  id: uuidSchema,
  conversationId: uuidSchema,
  connectionId: uuidSchema,
  direction: messageDirectionSchema,
  authorKind: messageAuthorKindSchema,
  authorMembershipId: uuidSchema.nullable(),
  contentKind: messageContentKindSchema,
  body: z.string().nullable(),
  declaredMimeType: z.string().nullable(),
  providerContentType: z.string().nullable(),
  quotedProviderMessageId: z.string().nullable(),
  occurredAt: instantSchema,
  receivedAt: instantSchema,
  delivery: messageDeliveryProjectionSchema.nullable(),
});

export const messageListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(512).optional(),
});

export const messagePageSchema = z.object({
  items: z.array(messageItemSchema),
  nextCursor: z.string().nullable(),
});

export const sendManualMessageRequestSchema = z
  .object({
    text: z
      .string()
      .transform((value) => value.trim())
      .pipe(z.string().min(1).max(4096)),
  })
  .strict();

export const sendManualMessageResponseSchema = z.object({
  message: messageItemSchema,
  dispatch: messageDeliveryProjectionSchema,
});

// Tenant AI & Conversation Handoff controls (MSG-07, CFG-06, OPE-05).
export const tenantAiSettingsSchema = z.object({
  enabled: z.boolean(),
  disabledUntil: instantSchema.nullable(),
});

export const updateTenantAiSettingsRequestSchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();

export const takeoverConversationRequestSchema = z
  .object({
    mode: z.enum(["INDEFINITE", "TIMED"]).default("INDEFINITE"),
    durationMinutes: handoffPresetMinutesSchema.optional(),
  })
  .strict();

export const handbackConversationRequestSchema = z
  .object({
    clearAmbiguity: z.boolean().default(true),
  })
  .strict();

export const clearAmbiguityRequestSchema = z
  .object({
    note: z.string().trim().min(1).max(240).optional(),
  })
  .strict();

export const messagingIdempotencyKeySchema = idempotencyKeySchema;

export type ChannelProvider = z.infer<typeof channelProviderSchema>;
export type ChannelLifecycle = z.infer<typeof channelLifecycleSchema>;
export type ChannelConnectionStatus = z.infer<
  typeof channelConnectionStatusSchema
>;
export type HandoffPresetMinutes = z.infer<typeof handoffPresetMinutesSchema>;
export type ChannelScope = z.infer<typeof channelScopeSchema>;
export type ChannelConnection = z.infer<typeof channelConnectionSchema>;
export type ChannelConnectionList = z.infer<typeof channelConnectionListSchema>;
export type CreateChannelConnectionRequest = z.infer<
  typeof createChannelConnectionRequestSchema
>;
export type UpdateChannelConnectionRequest = z.infer<
  typeof updateChannelConnectionRequestSchema
>;
export type UpdateChannelConnectionControlsRequest = z.infer<
  typeof updateChannelConnectionControlsRequestSchema
>;
export type RotateWebhookSecretRequest = z.infer<
  typeof rotateWebhookSecretRequestSchema
>;
export type RotateWebhookSecretResponse = z.infer<
  typeof rotateWebhookSecretResponseSchema
>;
export type ChannelQrChallenge = z.infer<typeof channelQrChallengeSchema>;
export type PublicWhatsappResource = z.infer<
  typeof publicWhatsappResourceSchema
>;
export type PublicWhatsappLink = z.infer<typeof publicWhatsappLinkSchema>;
export type PublicWhatsappLinkList = z.infer<
  typeof publicWhatsappLinkListSchema
>;
export type ConversationControlMode = z.infer<
  typeof conversationControlModeSchema
>;
export type ConversationHandoffKind = z.infer<
  typeof conversationHandoffKindSchema
>;
export type ConversationControlState = z.infer<
  typeof conversationControlStateSchema
>;
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;
export type WhatsappContactName = z.infer<typeof whatsappContactNameSchema>;
export type ConversationListQuery = z.infer<typeof conversationListQuerySchema>;
export type ConversationPage = z.infer<typeof conversationPageSchema>;
export type MessageDirection = z.infer<typeof messageDirectionSchema>;
export type MessageAuthorKind = z.infer<typeof messageAuthorKindSchema>;
export type MessageContentKind = z.infer<typeof messageContentKindSchema>;
export type OutboundDispatchStatus = z.infer<
  typeof outboundDispatchStatusSchema
>;
export type MessageDeliveryProjection = z.infer<
  typeof messageDeliveryProjectionSchema
>;
export type MessageItem = z.infer<typeof messageItemSchema>;
export type MessageListQuery = z.infer<typeof messageListQuerySchema>;
export type MessagePage = z.infer<typeof messagePageSchema>;
export type SendManualMessageRequest = z.infer<
  typeof sendManualMessageRequestSchema
>;
export type SendManualMessageResponse = z.infer<
  typeof sendManualMessageResponseSchema
>;
export type TenantAiSettings = z.infer<typeof tenantAiSettingsSchema>;
export type UpdateTenantAiSettingsRequest = z.infer<
  typeof updateTenantAiSettingsRequestSchema
>;
export type TakeoverConversationRequest = z.infer<
  typeof takeoverConversationRequestSchema
>;
export type HandbackConversationRequest = z.infer<
  typeof handbackConversationRequestSchema
>;
export type ClearAmbiguityRequest = z.infer<typeof clearAmbiguityRequestSchema>;
