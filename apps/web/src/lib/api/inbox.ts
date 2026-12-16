import "server-only";

import {
  conversationPageSchema,
  conversationSummarySchema,
  messagePageSchema,
  messagingIdempotencyKeySchema,
  sendManualMessageResponseSchema,
  sessionViewSchema,
  tenantProfileSchema,
  uuidSchema,
  type ConversationPage,
  type ConversationSummary,
  type MessagePage,
  type SendManualMessageResponse,
} from "@agendoxa/shared";
import { headers as incomingHeaders } from "next/headers";
import { ApiHttpError, requestAuthenticatedJson } from "./http-client";
import {
  getTenantAccess,
  isLegacyUnauthenticatedDemo,
  readSingleSessionCookie,
} from "./session";

// Conversations inbox against the real Messaging API (functional pilot
// SPEC-07). It has no mock: without a session the section does not exist.
// Hiding an action is usability only: the API checks the permission again.

export function inboxEnabled() {
  return !isLegacyUnauthenticatedDemo();
}

export type InboxAccess = {
  membershipId: string;
  canReply: boolean;
  canHandoff: boolean;
  canSeeCustomers: boolean;
};

const READ_TIMEOUT_MS = 10_000;
/** The API submits to WhatsApp inside the request. */
const SEND_TIMEOUT_MS = 30_000;

function tenantPath(tenantId: string, endpoint: string): `/${string}` {
  if (!inboxEnabled() || !uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

async function sessionToken() {
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  return token;
}

async function read(tenantId: string, endpoint: string) {
  return requestAuthenticatedJson(
    tenantPath(tenantId, endpoint),
    await sessionToken(),
    { signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
  );
}

/** Reading needs `messaging.conversations.read`; 403 otherwise. */
export async function getInboxAccess(tenantId: string): Promise<InboxAccess> {
  const access = await getTenantAccess(tenantId);
  if (access.kind === "unavailable") throw new Error("Access unavailable");
  if (access.kind !== "ok") throw new ApiHttpError(403, undefined);
  const granted = new Set(access.context.permissions);
  if (
    access.context.tenantId !== tenantId ||
    !granted.has("messaging.conversations.read")
  )
    throw new ApiHttpError(403, undefined);
  return {
    membershipId: access.context.membershipId,
    canReply: granted.has("messaging.conversations.reply"),
    canHandoff: granted.has("messaging.conversations.handoff"),
    canSeeCustomers: granted.has("schedule.view"),
  };
}

/** Message times are shown in the business time zone. */
export async function getInboxTimeZone(tenantId: string): Promise<string> {
  try {
    return tenantProfileSchema.parse(await read(tenantId, "")).timezone;
  } catch {
    return "America/Argentina/Buenos_Aires";
  }
}

const cursorQuery = (cursor: string | undefined) =>
  cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";

/** Filters the list query supports (MSG-06): who holds it, or a review. */
export type ConversationFilter = "all" | "ai" | "human" | "review";

const filterQuery: Record<ConversationFilter, string> = {
  all: "",
  ai: "&controlMode=AI",
  human: "&controlMode=HUMAN",
  review: "&ambiguitySuspended=true",
};

export async function listConversations(
  tenantId: string,
  cursor?: string,
  filter: ConversationFilter = "all",
): Promise<ConversationPage> {
  return conversationPageSchema.parse(
    await read(
      tenantId,
      `/conversations?limit=25${filterQuery[filter]}${cursorQuery(cursor)}`,
    ),
  );
}

function conversationPath(conversationId: string, endpoint = "") {
  if (!uuidSchema.safeParse(conversationId).success)
    throw new ApiHttpError(404, undefined);
  return `/conversations/${conversationId}${endpoint}`;
}

export async function getConversation(
  tenantId: string,
  conversationId: string,
): Promise<ConversationSummary> {
  return conversationSummarySchema.parse(
    await read(tenantId, conversationPath(conversationId)),
  );
}

/** Newest first; `cursor` walks into older messages. */
export async function listMessages(
  tenantId: string,
  conversationId: string,
  cursor?: string,
): Promise<MessagePage> {
  return messagePageSchema.parse(
    await read(
      tenantId,
      conversationPath(
        conversationId,
        `/messages?limit=50${cursorQuery(cursor)}`,
      ),
    ),
  );
}

/**
 * Same-origin write with the session's CSRF token (IAM-03). The request's
 * Origin is forwarded as received; the API compares it with the CRM origin.
 */
async function write(
  tenantId: string,
  endpoint: string,
  body: object,
  extraHeaders: Record<string, string> = {},
  timeout = READ_TIMEOUT_MS,
) {
  const token = await sessionToken();
  const origin = (await incomingHeaders()).get("origin");
  if (!origin) throw new ApiHttpError(403, undefined);
  const session = sessionViewSchema.parse(
    await requestAuthenticatedJson("/api/v1/session", token, {
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    }),
  );
  return requestAuthenticatedJson(tenantPath(tenantId, endpoint), token, {
    method: "POST",
    headers: {
      ...extraHeaders,
      Origin: origin,
      "X-CSRF-Token": session.csrfToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
}

/** The same key and text never produce a second message (ADR-0003). */
export async function sendMessage(
  tenantId: string,
  conversationId: string,
  text: string,
  idempotencyKey: string,
): Promise<SendManualMessageResponse> {
  return sendManualMessageResponseSchema.parse(
    await write(
      tenantId,
      conversationPath(conversationId, "/messages"),
      { text },
      {
        "Idempotency-Key": messagingIdempotencyKeySchema.parse(idempotencyKey),
      },
      SEND_TIMEOUT_MS,
    ),
  );
}

export async function changeControl(
  tenantId: string,
  conversationId: string,
  command: "takeover" | "handback" | "ambiguity/clear",
  body: object,
) {
  await write(tenantId, conversationPath(conversationId, `/${command}`), body);
}
