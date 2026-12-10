// Nest composition export (MOD-DM-10).
export { IdentityModule, type IdentityConfig } from './identity.module.js';
export {
  OperatorOnboarding,
  type AdminInput,
  type BootstrapOutcome,
  type CreateUserOutcome,
  type OnboardingResult,
} from './application/operator-onboarding.js';
export {
  TENANT_REQUEST_CONTEXT,
  type TenantRequestContext,
} from './adapters/in/http/tenant-request-context.js';
