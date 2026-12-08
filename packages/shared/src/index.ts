import { z } from "zod";

// Contrato de la respuesta de GET /health.
export const healthResponseSchema = z.object({
  status: z.literal("ok"),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

// Contratos HTTP de CON-02 (API-DM-14), creados con el primer endpoint que los usa.
export {
  moneySchema,
  slugSchema,
  uuidSchema,
  type Money,
  type Slug,
  type Uuid,
} from "./contracts/common.js";
export {
  confirmedCrmBookingWithoutDepositSchema,
  createCrmBookingWithoutDepositRequestSchema,
  type ConfirmedCrmBookingWithoutDeposit,
  type CreateCrmBookingWithoutDepositRequest,
} from "./contracts/bookings.js";
export {
  createResourceRequestSchema,
  createServiceRequestSchema,
  publicServiceListSchema,
  publicServiceSchema,
  catalogIdempotencyKeySchema,
  catalogIncludeInactiveSchema,
  resourceListSchema,
  resourceSchema,
  serviceListSchema,
  serviceSchema,
  updateResourceRequestSchema,
  updateServiceRequestSchema,
  type CreateResourceRequest,
  type CreateServiceRequest,
  type PublicService,
  type PublicServiceList,
  type Resource,
  type ResourceList,
  type Service,
  type ServiceList,
  type UpdateResourceRequest,
  type UpdateServiceRequest,
} from "./contracts/catalog.js";
export {
  allocationLimitSchema,
  lateChangeNoticeSchema,
  problemCodeSchema,
  problemSchema,
  type AllocationLimit,
  type LateChangeNotice,
  type Problem,
  type ProblemCode,
} from "./contracts/problem.js";
export {
  SESSION_ABSOLUTE_LIFETIME_SECONDS,
  SESSION_COOKIE_PATH,
  SESSION_COOKIE_PROFILES,
  SESSION_FORBIDDEN_REASONS,
  SESSION_UNAUTHORIZED_REASONS,
  SIGN_IN_PASSWORD_MAX_UTF8_BYTES,
  selectSessionCookie,
  membershipSummarySchema,
  sessionClearCookieSchema,
  sessionSetCookieSchema,
  sessionViewSchema,
  revokeOtherSessionsRequestSchema,
  signInPasswordSchema,
  signInRequestSchema,
  tenantContextViewSchema,
  type MembershipSummary,
  type SessionClearCookie,
  type SessionCookieProfile,
  type SessionSetCookie,
  type RevokeOtherSessionsRequest,
  type SessionView,
  type SignInRequest,
  type TenantContextView,
} from "./contracts/session.js";
