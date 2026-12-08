import { z } from "zod";

// Contrato de la respuesta de GET /health.
export const healthResponseSchema = z.object({
  status: z.literal("ok"),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

// Contratos HTTP de CON-02 (API-DM-14), creados con el primer endpoint que los usa.
export {
  idempotencyKeySchema,
  instantSchema,
  moneySchema,
  slugSchema,
  uuidSchema,
  type Money,
  type Slug,
  type Uuid,
} from "./contracts/common.js";
export {
  publicServiceListSchema,
  publicServiceSchema,
  type PublicService,
  type PublicServiceList,
} from "./contracts/catalog.js";
export {
  applyRestrictionRequestSchema,
  createCustomerRequestSchema,
  customerDetailSchema,
  customerIndicatorsSchema,
  customerListQuerySchema,
  customerPageSchema,
  customerSummarySchema,
  removeRestrictionRequestSchema,
  restrictionKindSchema,
  restrictionListSchema,
  restrictionSchema,
  updateCustomerRequestSchema,
  type ApplyRestrictionRequest,
  type CreateCustomerRequest,
  type CustomerDetail,
  type CustomerIndicators,
  type CustomerListQuery,
  type CustomerPage,
  type CustomerSummary,
  type RemoveRestrictionRequest,
  type Restriction,
  type RestrictionKind,
  type RestrictionList,
  type UpdateCustomerRequest,
} from "./contracts/customers.js";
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
